// 직원별 휴가 기록: 그 해의 부여·기존 잔여량·휴가원 사용을 날짜순으로, 종류마다 잔여 누계 (잔여 계산과 같은 규칙)
import {
  expirePeriod,
  grantExpiryDate,
  isCumulativeMode,
  yearOf,
  type Employee,
  type EmployeeLedger,
  type LeaveType,
  type LedgerEntry,
  type LedgerType,
  type OpeningBalance,
} from "@leave-flow/shared";
import { parseJson, queryAll, toNum, type Db } from "../db/index.ts";
import { balancesFromRecords, loadBalanceRecords } from "./balances.ts";
import { parseByDate } from "./leaveUsage.ts";
import { GRANT_COLUMNS, grantFromRow, openingFromRow } from "./queries.ts";

/** 같은 날이면 부여 → 휴가 → 기존 잔여 (기존 잔여는 기준일자 그날까지를 담으므로 맨 뒤) */
const KIND_ORDER: Record<LedgerEntry["kind"], number> = { grant: 0, leave: 1, opening: 2 };

const blank = {
  excluded: null,
  balanceAfter: null,
  requestId: null,
  startAt: null,
  endAt: null,
  note: "",
  source: null,
  overtimeRequestId: null,
  overtimeKind: null,
  expiresOn: null,
} satisfies Partial<LedgerEntry>;

/** 기록 범위: 정한 날짜 소멸은 그 해에 시작하는 기간, 나머지는 그 해 */
function rangeOf(t: LeaveType, year: number): { from: string; to: string } {
  if (t.balanceMode === "expire_date" && t.expireMonth && t.expireDay) {
    const p = expirePeriod(year, t.expireMonth, t.expireDay);
    return { from: p.start, to: p.end };
  }
  return { from: `${year}-01-01`, to: `${year}-12-31` };
}

/**
 * 부여 후 기간 소멸의 기록 범위: 잔여 계산(grantPeriodTotals)처럼 그 해에 쓸 수 있었던 부여(기존 잔여)의 첫날부터,
 * 그 해 말과 기준일(올해 = 오늘, 지난해 = 12/31, 다음 해 = 1/1)에 살아 있는 부여의 마지막 소멸일 중 늦은 날까지.
 * 카드의 부여·사용에는 지난해에 받은 부여와 그 부여에서 다음 해에 쓴 양도 들기 때문
 */
function grantPeriodRange(
  year: number,
  validMonths: number,
  lots: readonly { date: string; openingYear?: number }[],
  today: string,
): { from: string; to: string } {
  const start = `${year}-01-01`;
  const end = `${year}-12-31`;
  const thisYear = yearOf(today);
  const asOf = year === thisYear ? today : year < thisYear ? end : start;
  let from = start;
  let to = end;
  for (const l of lots) {
    const expiry = grantExpiryDate(l.date, validMonths);
    if (l.date <= end && expiry >= start && l.date < from) from = l.date;
    if ((l.date <= asOf || l.openingYear === yearOf(asOf)) && expiry >= asOf && expiry > to) to = expiry;
  }
  return { from, to };
}

/** 그 해 잔여 현황에 나오는 종류(활성 종류 중 적용되거나 기록이 있는 것)의 기록 */
export function getEmployeeLedger(db: Db, employee: Employee, year: number, today: string): EmployeeLedger {
  const rec = loadBalanceRecords(db, employee.id);
  const balances = balancesFromRecords(rec, year, { today });
  // 누적·소진의 누계 시작값 = 지난해까지의 잔여
  const lastYear = new Map(balancesFromRecords(rec, year - 1, { today }).map((b) => [b.leaveTypeId, b]));
  const typeById = new Map(rec.types.map((t) => [t.id, t]));

  const grants = queryAll(db, `SELECT ${GRANT_COLUMNS} FROM leave_grants g WHERE g.employee_id = ? ORDER BY g.id`, [
    employee.id,
  ]).map(grantFromRow);
  const openings = queryAll(db, "SELECT * FROM opening_balances WHERE employee_id = ? ORDER BY id", [employee.id]).map(
    openingFromRow,
  );
  const items = queryAll(
    db,
    `SELECT i.request_id, i.leave_type_id, i.start_at, i.end_at, i.minutes_by_year, i.minutes_by_date, r.reason, r.no_deduct
       FROM leave_request_items i JOIN leave_requests r ON r.id = i.request_id
      WHERE r.employee_id = ? AND r.status = 'active'
      ORDER BY i.start_at, i.id`,
    [employee.id],
  ).map((r) => ({
    requestId: toNum(r.request_id),
    leaveTypeId: toNum(r.leave_type_id),
    startAt: String(r.start_at),
    endAt: String(r.end_at),
    minutesByYear: parseJson<Record<string, number>>(r.minutes_by_year, {}),
    byDate: parseByDate(r.minutes_by_date),
    reason: String(r.reason),
    noDeduct: toNum(r.no_deduct) === 1,
  }));

  const types: LedgerType[] = [];
  const entries: LedgerEntry[] = [];
  for (const b of balances) {
    const t = typeById.get(b.leaveTypeId);
    if (!t) continue;
    const byPeriod = t.balanceMode === "expire_date" && !!t.expireMonth && !!t.expireDay;
    const validMonths = t.balanceMode === "grant_period" ? t.validMonths : null;
    const allOpenings = openings.filter((o) => o.leaveTypeId === t.id);
    const { from, to } = validMonths
      ? grantPeriodRange(
          year,
          validMonths,
          [
            ...grants.filter((g) => g.leaveTypeId === t.id).map((g) => ({ date: g.grantDate })),
            ...allOpenings.map((o) => ({ date: o.baseDate, openingYear: o.year })),
          ],
          today,
        )
      : rangeOf(t, year);
    const inRange = (d: string) => d >= from && d <= to;
    /** 연도가 아닌 날짜 범위로 기록을 고르는 종류 (정한 날짜 소멸·부여 후 기간 소멸) */
    const byDateRange = byPeriod || !!validMonths;
    // 부여 후 기간 소멸은 부여분마다 소멸일이 달라 한 줄 누계로 나타낼 수 없음 → 소멸일만 보임
    const running = t.deducts && !validMonths;
    const carry = !running ? null : isCumulativeMode(t.balanceMode) ? (lastYear.get(t.id)?.remainingMinutes ?? 0) : 0;
    types.push({ leaveTypeId: t.id, from, to, carryMinutes: carry });

    // 기존 잔여: 연도별 계산은 그 해 입력, 날짜 범위 종류는 기준일자가 범위에 든 것.
    // 정한 날짜 소멸은 한 기간에 둘이면 기준일자가 가장 늦은 것만 씀 (앞 것은 덮어씀), 부여 후 기간 소멸은 입력마다 부여분
    const typeOpenings = allOpenings.filter((o) => (byDateRange ? inRange(o.baseDate) : o.year === year));
    const opening = typeOpenings.reduce<OpeningBalance | undefined>(
      (best, o) => (best === undefined || o.baseDate > best.baseDate ? o : best),
      undefined,
    );
    /** 이 날까지(포함)의 부여·사용은 기존 잔여 입력에 이미 들어 있음 (부여 후 기간 소멸은 그 날짜와 같은 해의 입력 기준) */
    const covered = validMonths
      ? (d: string) => allOpenings.some((o) => o.year === yearOf(d) && d <= o.baseDate)
      : (d: string) => opening !== undefined && d <= opening.baseDate;
    const expiresOn = (d: string) => (validMonths ? grantExpiryDate(d, validMonths) : null);

    const rows: LedgerEntry[] = [];
    for (const o of typeOpenings) {
      rows.push({
        ...blank,
        kind: "opening",
        leaveTypeId: t.id,
        date: o.baseDate,
        grantedMinutes: o.totalGrantedMinutes,
        usedMinutes: o.usedMinutes,
        excluded: o === opening || validMonths ? null : "covered",
        expiresOn: expiresOn(o.baseDate),
      });
    }
    for (const g of grants) {
      if (g.leaveTypeId !== t.id || !inRange(g.grantDate)) continue;
      rows.push({
        ...blank,
        kind: "grant",
        leaveTypeId: t.id,
        date: g.grantDate,
        grantedMinutes: g.minutes,
        usedMinutes: 0,
        excluded: covered(g.grantDate) ? "covered" : null,
        note: g.note,
        source: g.source,
        overtimeRequestId: g.overtimeRequestId,
        overtimeKind: g.overtimeKind,
        expiresOn: expiresOn(g.grantDate),
      });
    }
    for (const i of items) {
      if (i.leaveTypeId !== t.id) continue;
      const days = i.byDate.filter((d) => inRange(d.date));
      // 연도로 나누는 종류는 잔여 계산처럼 그 해 사용(minutesByYear), 날짜 범위 종류는 날짜별 사용
      const total = byDateRange ? days.reduce((s, d) => s + d.minutes, 0) : (i.minutesByYear[String(year)] ?? 0);
      if (total <= 0) continue;
      const anyCovered = days.some((d) => covered(d.date));
      const counted = anyCovered ? days.filter((d) => !covered(d.date)).reduce((s, d) => s + d.minutes, 0) : total;
      // 기준일자에 걸친 항목은 기준일자 뒤 첫 사용일로 (그 몫만 셈하므로 기존 잔여 줄 다음에 와야 누계가 맞음)
      const firstCounted = anyCovered ? days.find((d) => !covered(d.date)) : undefined;
      const date = (firstCounted ?? days[0])?.date ?? i.startAt.slice(0, 10);
      rows.push({
        ...blank,
        kind: "leave",
        leaveTypeId: t.id,
        date,
        grantedMinutes: 0,
        // 기준일자에 걸친 항목은 기준일자 뒤 몫만 잔여에서 뺌
        usedMinutes: i.noDeduct || counted === 0 ? total : counted,
        excluded: i.noDeduct ? "no_deduct" : counted === 0 ? "covered" : null,
        requestId: i.requestId,
        startAt: i.startAt,
        endAt: i.endAt,
        note: i.reason,
      });
    }

    rows.sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : KIND_ORDER[a.kind] - KIND_ORDER[b.kind]));
    let balance = carry ?? 0;
    for (const r of rows) {
      if (carry === null || r.excluded) continue;
      balance += r.grantedMinutes - r.usedMinutes;
      r.balanceAfter = balance;
    }
    entries.push(...rows);
  }

  // 종류를 섞어 볼 때도 날짜순 (같은 날·같은 줄 종류면 잔여 현황의 종류 순서 그대로: 위에서 종류 순서로 넣었고 sort 는 안정 정렬)
  entries.sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : KIND_ORDER[a.kind] - KIND_ORDER[b.kind]));
  return { employee, year, balances, types, entries };
}
