import {
  computeBalances,
  leaveTypeAppliesTo,
  type BalanceGrant,
  type BalanceOpening,
  type BalanceRow,
  type BalanceUsage,
  type Employee,
  type LeaveDayUsage,
  type LeaveType,
} from "@leave-flow/shared";
import { parseJson, queryAll, queryOne, toNum, type Db } from "../db/index.ts";
import { parseByDate } from "./leaveUsage.ts";
import { employeeTargetInfo, listEmployees, listLeaveTypes } from "./queries.ts";

interface BalanceOptions {
  /** 이 휴가원은 사용량에서 제외 (수정·복구 중인 휴가원의 미리보기·경고) */
  excludeRequestId?: number | null;
  /**
   * 이 번호까지(포함) 낸 휴가원만 사용량에 넣음 = 그 휴가원을 낼 때의 잔여 (휴가원 경고).
   * 휴가원 번호 = 낸 순서. 뒤에 낸 휴가원이 앞 휴가원의 잔여를 바꾸지 않도록
   */
  upToRequestId?: number | null;
  /** 이 휴가원의 몫을 BalanceRow.currentMinutes 로 (휴가원 출력의 금회사용) */
  currentRequestId?: number | null;
  /**
   * 추가로 더할 사용량 (아직 저장 안 한 신청).
   * 기존 잔여 입력 기준일자 이전 사용을 빼려면 byDate(계산 결과의 날짜별 사용)도 함께 넘길 것.
   */
  extraUsage?: readonly BalanceUsage[];
  /** 비활성 휴가 종류도 포함 */
  includeInactiveTypes?: boolean;
  /** 기준일 (휴가원 미리보기·출력: 휴가 시작일, 경고: 휴가를 쓰는 날). computeBalances 참고 */
  date?: string;
  /**
   * 이 날짜까지(포함) 쓴 휴가만 사용량에 넣음 (휴가원 양식의 누적사용 = 휴가 날짜 기준, 낸 순서와 무관).
   * currentRequestId 휴가원과 extraUsage(이번 신청)는 날짜와 상관없이 전부 넣음
   */
  usageUntil?: string;
  /** 오늘 (부여 후 기간 소멸의 올해 잔여 기준) */
  today?: string;
}

/** 신청 상태·차감 휴가원의 항목 하나 (날짜별 사용은 처음 쓸 때 한 번만 읽음) */
export interface BalanceItemRecord {
  requestId: number;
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
  const items = queryAll(
    db,
    `SELECT i.request_id, i.leave_type_id, i.start_at, i.minutes_by_year, i.minutes_by_date
       FROM leave_request_items i JOIN leave_requests r ON r.id = i.request_id
      WHERE r.employee_id = ? AND r.status = 'active' AND r.no_deduct = 0`,
    [employeeId],
  ).map<BalanceItemRecord>((r) => {
    let byDate: LeaveDayUsage[] | undefined;
    return {
      requestId: toNum(r.request_id),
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
  const { types, grants, openings } = rec;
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
  const upTo = opts.upToRequestId ?? Number.MAX_SAFE_INTEGER;
  const usages = rec.items
    .filter((i) => i.requestId !== opts.excludeRequestId && i.requestId <= upTo)
    .map<BalanceUsage>((i) => {
      const usage: BalanceUsage = { leaveTypeId: i.leaveTypeId, minutesByYear: i.minutesByYear };
      if (i.requestId === opts.currentRequestId) usage.current = true;
      const base = latestBaseDate.get(i.leaveTypeId);
      if (
        byDateTypes.has(i.leaveTypeId) ||
        (base !== undefined && i.startAt.slice(0, 10) <= base) ||
        opts.usageUntil !== undefined
      ) {
        // 저장할 때 계산해 둔 날짜별 사용 (기준일자 이전 사용 가려내기, 기간·소멸 계산, 날짜까지의 사용).
        // 지금 공휴일로 다시 세면 지난 날짜의 공휴일이 바뀌었을 때 휴가원의 사용 시간과 어긋남
        usage.byDate = i.byDate();
      }
      return opts.usageUntil !== undefined && !usage.current ? usageUpTo(usage, i.startAt, opts.usageUntil) : usage;
    });
  // 이 직원에게 적용되지 않는 종류는 기록(부여·기존 잔여·사용)이 있을 때만.
  // 수정 중인 휴가원(excludeRequestId)은 사용량에서만 빼고 기록으로는 봄. 뒤에 낸 휴가원(upToRequestId)은 기록으로도 보지 않음 (경고는 낼 때 기준)
  const recorded = new Set([
    ...[...grants, ...openings, ...(opts.extraUsage ?? [])].map((r) => r.leaveTypeId),
    ...rec.items.filter((i) => i.requestId <= upTo).map((i) => i.leaveTypeId),
  ]);
  return computeBalances(
    year,
    types.filter((t) => leaveTypeAppliesTo(t, rec.employee) || rec.targeted.has(t.id) || recorded.has(t.id)),
    grants,
    openings,
    [...usages, ...(opts.extraUsage ?? [])],
    { date: opts.date, today: opts.today },
  );
}

/** 그 날짜까지(포함) 쓴 몫만 남긴 사용. 날짜별 사용이 없는 항목은 시작일로 통째로 판단 */
function usageUpTo(usage: BalanceUsage, startAt: string, until: string): BalanceUsage {
  if (!usage.byDate?.length) return startAt.slice(0, 10) <= until ? usage : { ...usage, minutesByYear: {}, byDate: [] };
  const byDate = usage.byDate.filter((d) => d.date <= until);
  const minutesByYear: Record<string, number> = {};
  for (const d of byDate) minutesByYear[d.date.slice(0, 4)] = (minutesByYear[d.date.slice(0, 4)] ?? 0) + d.minutes;
  return { ...usage, minutesByYear, byDate };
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
