import {
  computeBalances,
  expirePeriodYearOf,
  leaveTypeAppliesTo,
  yearOf,
  type BalanceGrant,
  type BalanceOpening,
  type BalanceRow,
  type BalanceUsage,
  type Employee,
  type LeaveDayUsage,
  type LeaveType,
  type LeaveTypeRuleChange,
} from "@leave-flow/shared";
import { parseJson, queryAll, queryOne, toNum, type Db } from "../db/index.ts";
import { parseByDate } from "./leaveUsage.ts";
import { employeeTargetInfo, listEmployees, listLeaveTypes } from "./queries.ts";

interface BalanceOptions {
  /** 이 휴가원은 사용량에서 제외 (수정·복구 중인 휴가원의 미리보기·경고) */
  excludeRequestId?: number | null;
  /**
   * 이 휴가원까지(포함) 낸 휴가원만 사용량에 넣음 = 그 휴가원을 낼 때의 잔여 (휴가원 미리보기·출력·경고).
   * 낸 순서 = (제출일, 번호). id 가 null 이면 (아직 저장 안 한 신청) 그 제출일까지 낸 휴가원 전부.
   * 뒤에 낸 휴가원은 휴가 날짜와 관계없이 앞 휴가원의 잔여를 바꾸지 않음. 누적·소진은 휴가 연도와 관계없이 모두 셈
   */
  submittedUpTo?: SubmitOrder;
  /** 이 휴가원의 몫을 BalanceRow.currentMinutes 로 (휴가원 출력의 금회사용) */
  currentRequestId?: number | null;
  /**
   * 추가로 더할 사용량 (아직 저장 안 한 신청).
   * 기존 잔여 입력 기준일자 이전 사용을 빼려면 byDate(계산 결과의 날짜별 사용)도 함께 넘길 것.
   */
  extraUsage?: readonly BalanceUsage[];
  /** 비활성 휴가 종류도 포함 */
  includeInactiveTypes?: boolean;
  /** 기준일 (휴가원 미리보기·출력·경고: 휴가원 제출일). computeBalances 참고 */
  date?: string;
  /** 오늘 (부여 후 기간 소멸의 올해 잔여 기준) */
  today?: string;
}

/** 휴가원을 낸 순서: 제출일, 같은 날이면 번호(작성 순서). id null = 아직 저장 안 한 신청 (그날 낸 것 중 맨 뒤) */
export interface SubmitOrder {
  appliedOn: string;
  id: number | null;
}

/** a 휴가원이 b 순서까지(포함) 낸 것인지 */
export function submittedUpTo(a: { appliedOn: string; requestId: number }, b: SubmitOrder): boolean {
  if (a.appliedOn !== b.appliedOn) return a.appliedOn < b.appliedOn;
  return b.id === null || a.requestId <= b.id;
}

/** 신청 상태·차감 휴가원의 항목 하나 (날짜별 사용은 처음 쓸 때 한 번만 읽음) */
export interface BalanceItemRecord {
  requestId: number;
  /** 휴가원 제출일 */
  appliedOn: string;
  leaveTypeId: number;
  startAt: string;
  minutesByYear: Record<string, number>;
  byDate: () => LeaveDayUsage[];
}

/** 한 직원의 잔여 계산 재료. 한 번 읽어 여러 기준(연도·날짜·제외할 휴가원)으로 계산할 때 (balancesFromRecords) */
export interface BalanceRecords {
  types: LeaveType[];
  grants: BalanceGrant[];
  openings: BalanceOpening[];
  items: BalanceItemRecord[];
  employee: Pick<Employee, "id" | "department" | "category">;
  /** 따로 고른 대상 행이 있는 종류 (영구 삭제된 직원은 대상 목록에서 빠지므로 보관한 행으로 확인) */
  targeted: Set<number>;
}

export function loadBalanceRecords(db: Db, employeeId: number, includeInactiveTypes = false): BalanceRecords {
  const types = listLeaveTypes(db, { includeInactive: includeInactiveTypes });
  const grants = queryAll(
    db,
    "SELECT leave_type_id, grant_date, minutes FROM leave_grants WHERE employee_id = ?",
    [employeeId],
  ).map<BalanceGrant>((r) => ({
    leaveTypeId: toNum(r.leave_type_id),
    grantDate: String(r.grant_date),
    minutes: toNum(r.minutes),
  }));
  const openings = queryAll(
    db,
    "SELECT leave_type_id, year, base_date, total_granted_minutes, used_minutes FROM opening_balances WHERE employee_id = ?",
    [employeeId],
  ).map<BalanceOpening>((r) => ({
    leaveTypeId: toNum(r.leave_type_id),
    year: toNum(r.year),
    baseDate: String(r.base_date),
    totalGrantedMinutes: toNum(r.total_granted_minutes),
    usedMinutes: toNum(r.used_minutes),
  }));
  // 낸 순서대로 (부여 후 기간 소멸에서 같은 날짜 사용은 먼저 낸 휴가원이 먼저 소멸하는 부여를 씀)
  const items = queryAll(
    db,
    `SELECT i.request_id, r.applied_on, i.leave_type_id, i.start_at, i.minutes_by_year, i.minutes_by_date
       FROM leave_request_items i JOIN leave_requests r ON r.id = i.request_id
      WHERE r.employee_id = ? AND r.status = 'active' AND r.no_deduct = 0
      ORDER BY r.applied_on, r.id, i.sort_order, i.id`,
    [employeeId],
  ).map<BalanceItemRecord>((r) => {
    let byDate: LeaveDayUsage[] | undefined;
    return {
      requestId: toNum(r.request_id),
      appliedOn: String(r.applied_on),
      leaveTypeId: toNum(r.leave_type_id),
      startAt: String(r.start_at),
      minutesByYear: parseJson<Record<string, number>>(r.minutes_by_year, {}),
      byDate: () => (byDate ??= parseByDate(r.minutes_by_date)),
    };
  });
  const targeted = new Set(
    queryAll(db, "SELECT leave_type_id FROM leave_type_employees WHERE employee_id = ?", [employeeId]).map((r) =>
      toNum(r.leave_type_id),
    ),
  );
  return { types, grants, openings, items, employee: employeeTargetInfo(db, employeeId), targeted };
}

/**
 * 직원의 휴가 종류별 부여·사용·잔여 (year 기준).
 * 사용량 = 신청 상태 휴가원 항목 + 기존 잔여 입력의 기존 사용량. 취소된 휴가원·미차감 휴가원은 제외.
 * 부여량 = 부여 내역(직접 입력 + 적립된 시간외근무) + 기존 잔여 입력의 총 부여량.
 * 기존 잔여 입력이 있는 (종류, 연도)는 기준일자 이후의 부여·사용만 더함 (computeBalances 참고).
 * 적용 대상 직원을 정한 종류는 대상이 아니면 기록이 있을 때만 행이 생김.
 */
export function getEmployeeBalances(
  db: Db,
  employeeId: number,
  year: number,
  opts: BalanceOptions = {},
): BalanceRow[] {
  return balancesFromRecords(loadBalanceRecords(db, employeeId, opts.includeInactiveTypes ?? false), year, opts);
}

/** getEmployeeBalances 의 계산 부분 (재료는 loadBalanceRecords). opts.includeInactiveTypes 는 재료를 읽을 때 정함 */
export function balancesFromRecords(rec: BalanceRecords, year: number, opts: BalanceOptions = {}): BalanceRow[] {
  const { types, openings } = rec;
  const cut = opts.submittedUpTo;
  // 제출 순서 기준이면 부여도 기준일(제출일)까지 받은 것만. 부여 후 기간 소멸도 제출일 뒤 부여로 쓰거나 갚지 않음
  // (뒤에 넣은 부여로 이미 낸 휴가원의 숫자가 바뀌지 않게). 기존 잔여 입력은 그 해 부여를 대신하므로 그대로
  const date = opts.date;
  const grants = cut !== undefined && date !== undefined ? rec.grants.filter((g) => g.grantDate <= date) : rec.grants;
  // 종류별 가장 늦은 기준일자. 이보다 뒤에 시작하는 항목은 날짜별로 나눌 필요 없음
  const latestBaseDate = new Map<number, string>();
  for (const o of openings) {
    const prev = latestBaseDate.get(o.leaveTypeId);
    if (prev === undefined || o.baseDate > prev) latestBaseDate.set(o.leaveTypeId, o.baseDate);
  }
  // 정한 날짜 소멸·부여 후 기간 소멸 종류는 날짜별 사용이 필요
  const byDateTypes = new Set(
    types.filter((t) => t.balanceMode === "expire_date" || t.balanceMode === "grant_period").map((t) => t.id),
  );
  const inOrder = (i: BalanceItemRecord) => cut === undefined || submittedUpTo(i, cut);
  const usages = rec.items
    .filter((i) => i.requestId !== opts.excludeRequestId && inOrder(i))
    .map<BalanceUsage>((i) => {
      const usage: BalanceUsage = { leaveTypeId: i.leaveTypeId, minutesByYear: i.minutesByYear };
      if (i.requestId === opts.currentRequestId) usage.current = true;
      const base = latestBaseDate.get(i.leaveTypeId);
      if (byDateTypes.has(i.leaveTypeId) || (base !== undefined && i.startAt.slice(0, 10) <= base)) {
        // 저장할 때 계산해 둔 날짜별 사용 (기준일자 이전 사용 가려내기, 기간·소멸 계산).
        // 지금 공휴일로 다시 세면 지난 날짜의 공휴일이 바뀌었을 때 휴가원의 사용 시간과 어긋남
        usage.byDate = i.byDate();
      }
      return usage;
    });
  // 이 직원에게 적용되지 않는 종류는 기록(부여·기존 잔여·사용)이 있을 때만.
  // 수정 중인 휴가원(excludeRequestId)은 사용량에서만 빼고 기록으로는 봄. 뒤에 낸 휴가원은 기록으로도 보지 않음
  const recorded = new Set([
    ...[...grants, ...openings, ...(opts.extraUsage ?? [])].map((r) => r.leaveTypeId),
    ...rec.items.filter(inOrder).map((i) => i.leaveTypeId),
  ]);
  return computeBalances(
    year,
    types.filter((t) => leaveTypeAppliesTo(t, rec.employee) || rec.targeted.has(t.id) || recorded.has(t.id)),
    grants,
    openings,
    [...usages, ...(opts.extraUsage ?? [])],
    { date: opts.date, today: opts.today, allYearsUsage: cut !== undefined },
  );
}

/**
 * 그 종류의 오늘 잔여 (rec 에 그 종류의 행이 없으면 undefined). 잔여 현황의 올해와 같은 계산.
 * 정한 날짜 소멸은 오늘이 든 기간 (소멸일 전이면 지난해에 시작한 기간)
 */
export function todayBalance(rec: BalanceRecords, t: LeaveType, today: string): BalanceRow | undefined {
  const year =
    t.balanceMode === "expire_date" && t.expireMonth && t.expireDay
      ? expirePeriodYearOf(today, t.expireMonth, t.expireDay)
      : yearOf(today);
  return balancesFromRecords({ ...rec, types: [t] }, year, { today })[0];
}

/**
 * 휴가 종류의 잔여 방식을 rule 로 바꾸면 잔여나 소멸 예정이 달라지는 직원 (비활성 포함, 저장하지 않고 계산만).
 */
export function previewRuleChange(
  db: Db,
  type: LeaveType,
  rule: Pick<LeaveType, "deducts" | "balanceMode" | "expireMonth" | "expireDay" | "validMonths">,
  today: string,
): LeaveTypeRuleChange[] {
  const { deducts, balanceMode, expireMonth, expireDay, validMonths } = rule;
  const changed: LeaveType = { ...type, deducts, balanceMode, expireMonth, expireDay, validMonths };
  const shown = (r: BalanceRow) => JSON.stringify([r.remainingMinutes, r.nextExpiry]);
  return listEmployees(db, { includeInactive: true }).flatMap((employee) => {
    const rec = loadBalanceRecords(db, employee.id);
    const before = todayBalance(rec, type, today);
    const after = todayBalance(rec, changed, today);
    return before && after && shown(before) !== shown(after) ? [{ employee, before, after }] : [];
  });
}

/** 그 해 부여·기존 잔여·사용(신청 상태 휴가원) 기록이 있는지 */
const HAS_RECORDS_IN_YEAR = `SELECT (
  EXISTS (SELECT 1 FROM leave_grants WHERE employee_id = :id AND substr(grant_date, 1, 4) = :year)
  OR EXISTS (SELECT 1 FROM opening_balances WHERE employee_id = :id AND year = :yearNum)
  OR EXISTS (
    SELECT 1 FROM leave_request_items i JOIN leave_requests r ON r.id = i.request_id
     WHERE r.employee_id = :id AND r.status = 'active' AND json_extract(i.minutes_by_year, :path) > 0
  )
) AS has_records`;

/** 그 해 사용 현황·관리대장 엑셀의 잔여내역에 넣을 직원: 활성 직원 + 그 해 기록이 있는 비활성 직원 */
export function listReportEmployees(db: Db, year: number): Employee[] {
  return listEmployees(db, { includeInactive: true }).filter(
    (e) =>
      e.active ||
      queryOne<{ has_records: number }>(db, HAS_RECORDS_IN_YEAR, {
        id: e.id,
        year: String(year),
        yearNum: year,
        path: `$."${year}"`,
      })?.has_records === 1,
  );
}
