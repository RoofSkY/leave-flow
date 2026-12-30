// 휴가원 저장·미리보기·출력에 쓰는 공통 로직 (routes/leaveRequests.ts, routes/calendar.ts)
import {
  dayMinutesOf,
  distinctLeaveTypeLabels,
  formatDotDate,
  formatLeaveMinutes,
  formatPeriod,
  isCumulativeMode,
  leaveTypeAppliesTo,
  leaveTypeHidden,
  localToday,
  needsReprint,
  validateLeaveRange,
  yearOf,
  type BalanceRow,
  type BalanceUsage,
  type LeavePreview,
  type LeavePrintData,
  type LeaveRequest,
  type LeaveRequestItemInput,
  type LeaveDayUsage,
  type LeaveType,
  type LeaveUsage,
  type Warning,
  type WorkSchedule,
} from "@leave-flow/shared";
import { execute, parseJson, queryAll, queryOne, type Db } from "../db/index.ts";
import { badRequest } from "../lib/errors.ts";
import {
  balancesFromRecords,
  getEmployeeBalances,
  loadBalanceRecords,
  submittedUpTo,
  type BalanceRecords,
  type SubmitOrder,
} from "./balances.ts";
import { byDateJson, computeItemUsage, withManualMinutes } from "./leaveUsage.ts";
import { employeeTargetInfo, getEmployee, listLeaveTypes, typeLabelSql } from "./queries.ts";

export const ZERO_MINUTES_MESSAGE = "선택한 기간에 휴가로 계산되는 근무시간이 없습니다.";

export function scheduleOf(s: { workDays: readonly number[]; workStart: string; workEnd: string }): WorkSchedule {
  return { workDays: [...s.workDays], workStart: s.workStart, workEnd: s.workEnd };
}

interface EvaluatedItem {
  input: LeaveRequestItemInput;
  type: LeaveType | null;
  usage: LeaveUsage | null;
  /** 기간으로 계산한 사용 시간 (직접 입력이 없으면 usage.minutes 와 같음) */
  computedMinutes: number;
  error: string | null;
}

/**
 * 휴가 항목 검사 + 사용 시간 계산 (현재 공휴일·휴무일 반영).
 * 기간이 겹치는 항목(같은 직원의 다른 신청 상태 휴가원, 같은 휴가원의 앞 항목)도 오류 → 저장할 수 없음.
 * @param allowInactive 수정 중인 휴가원에 이미 있던 종류 (비활성이거나 이 직원이 적용 대상에서 빠졌어도 허용)
 * @param excludeRequestId 수정 중인 휴가원 (겹침 검사에서 뺌)
 * @param itemNos 화면의 항목 번호 (겹침 문구에 씀, 미리보기에서 덜 채운 항목을 빼고 보낼 때). 없으면 받은 순서대로 1부터
 */
export function evaluateItems(
  db: Db,
  employeeId: number,
  items: readonly LeaveRequestItemInput[],
  schedule: WorkSchedule,
  allowInactive: ReadonlySet<number> = new Set(),
  excludeRequestId: number | null = null,
  itemNos?: readonly number[],
): EvaluatedItem[] {
  const evaluated = checkItems(db, employeeId, items, schedule, allowInactive);
  markOverlaps(db, employeeId, evaluated, excludeRequestId, itemNos);
  return evaluated;
}

function checkItems(
  db: Db,
  employeeId: number,
  items: readonly LeaveRequestItemInput[],
  schedule: WorkSchedule,
  allowInactive: ReadonlySet<number>,
): EvaluatedItem[] {
  const types = new Map(listLeaveTypes(db, { includeInactive: true }).map((t) => [t.id, t]));
  const employee = employeeTargetInfo(db, employeeId);
  return items.map((input) => {
    const type = types.get(input.leaveTypeId) ?? null;
    const fail = (error: string): EvaluatedItem => ({ input, type, usage: null, computedMinutes: 0, error });
    if (!type) return fail("휴가 종류를 찾을 수 없습니다.");
    if (!type.active && !allowInactive.has(type.id)) return fail(`사용하지 않는 휴가 종류입니다. (${type.name})`);
    if (!leaveTypeAppliesTo(type, employee) && !allowInactive.has(type.id)) {
      return fail(`이 직원에게 적용되지 않는 휴가 종류입니다. (${type.name})`);
    }
    const rangeError = validateLeaveRange(input.startAt, input.endAt, schedule);
    if (rangeError) return fail(rangeError);
    const computed = computeItemUsage(db, input.startAt, input.endAt, schedule);
    // 직접 입력한 사용 시간이 있으면 계산값이 0이어도 그 값으로
    if (input.manualMinutes != null) {
      const usage = withManualMinutes(computed, input.manualMinutes, input.startAt.slice(0, 10));
      return { input, type, usage, computedMinutes: computed.minutes, error: null };
    }
    if (computed.minutes === 0) return fail(ZERO_MINUTES_MESSAGE);
    return { input, type, usage: computed, computedMinutes: computed.minutes, error: null };
  });
}

type Range = { startAt: string; endAt: string };
const rangesOverlap = (a: Range, b: Range) => a.startAt < b.endAt && b.startAt < a.endAt;

/** 같은 직원의 다른 신청 상태 휴가원 항목 중 ranges 와 기간이 겹치는 것 (시작 순) */
export function overlappingLeaves(
  db: Db,
  employeeId: number,
  ranges: readonly Range[],
  excludeRequestId: number | null,
): (Range & { typeName: string })[] {
  if (ranges.length === 0) return [];
  const minStart = ranges.reduce((m, r) => (r.startAt < m ? r.startAt : m), ranges[0]!.startAt);
  const maxEnd = ranges.reduce((m, r) => (r.endAt > m ? r.endAt : m), ranges[0]!.endAt);
  return queryAll<{ start_at: string; end_at: string; type_name: string }>(
    db,
    `SELECT i.start_at, i.end_at, ${typeLabelSql("t")} AS type_name
       FROM leave_request_items i
       JOIN leave_requests r ON r.id = i.request_id
       JOIN leave_types t ON t.id = i.leave_type_id
      WHERE r.employee_id = ? AND r.status = 'active' AND r.id <> ? AND i.start_at < ? AND i.end_at > ?
      ORDER BY i.start_at, i.id`,
    [employeeId, excludeRequestId ?? -1, maxEnd, minStart],
  )
    .map((o) => ({ startAt: String(o.start_at), endAt: String(o.end_at), typeName: String(o.type_name) }))
    .filter((o) => ranges.some((r) => rangesOverlap(r, o)));
}

/** 겹치는 기존 휴가 안내: "같은 기간에 이미 신청한 휴가가 있습니다. (연차 2026.10.01. 10:00 ~ 19:00)" */
export function overlapMessage(o: Range & { typeName: string }): string {
  return `같은 기간에 이미 신청한 휴가가 있습니다. (${o.typeName} ${formatPeriod(o.startAt, o.endAt)})`;
}

/** 다른 오류가 없는 항목 중 기존 휴가나 같은 휴가원의 앞 항목과 기간이 겹치는 것을 오류로 (겹친 시간이 두 번 차감되지 않게) */
function markOverlaps(
  db: Db,
  employeeId: number,
  evaluated: EvaluatedItem[],
  excludeRequestId: number | null,
  itemNos?: readonly number[],
): void {
  const valid = evaluated.map((e, idx) => ({ e, idx })).filter(({ e }) => !e.error);
  const existing = overlappingLeaves(db, employeeId, valid.map(({ e }) => e.input), excludeRequestId);
  valid.forEach(({ e, idx }, k) => {
    const other = existing.find((o) => rangesOverlap(e.input, o));
    const prev = valid.slice(0, k).find((p) => rangesOverlap(e.input, p.e.input));
    const error = other
      ? overlapMessage(other)
      : prev
        ? `${itemNos?.[prev.idx] ?? prev.idx + 1}번째 항목과 기간이 겹칩니다.`
        : null;
    if (error) evaluated[idx] = { ...e, usage: null, error };
  });
}

/** 저장용: 오류가 있는 항목이 있으면 400 (항목이 여러 개면 몇 번째인지 함께) */
export function assertItemsValid(evaluated: readonly EvaluatedItem[]): void {
  const idx = evaluated.findIndex((e) => e.error);
  if (idx < 0) return;
  const message = evaluated[idx]!.error!;
  throw badRequest(
    evaluated.length > 1 ? `${idx + 1}번째 항목: ${message}` : message,
    evaluated.map((e) => e.error),
  );
}

/** 경고 계산에 쓰는 항목 */
interface WarningItem {
  leaveTypeId: number;
  minutesByYear: Record<string, number>;
  /** 날짜별 사용 (기존 잔여 입력 기준일자 이전 사용 빼기, 정한 날짜·부여 후 기간 소멸 경고) */
  byDate: readonly LeaveDayUsage[];
}

/** 아직 저장 안 한 신청을 잔여 계산에 더할 사용량으로 (그 몫 = BalanceRow.currentMinutes) */
function extraUsageOf(items: readonly WarningItem[]): BalanceUsage[] {
  return items.map((i) => ({ leaveTypeId: i.leaveTypeId, minutesByYear: i.minutesByYear, byDate: i.byDate, current: true }));
}

/**
 * 제출일 기준 잔여 (휴가원 미리보기·경고): order 까지 낸 휴가원(order.id 휴가원은 수정·복구 중이라 뺌) + 아직 저장 안 한 신청(extra).
 * 연도 = 제출일의 연도, 부여 = 제출일까지 받은 것, 정한 날짜 소멸의 기간·부여 후 기간의 쓸 수 있는 부여 = 제출일 기준
 */
function balancesAt(
  rec: BalanceRecords,
  order: SubmitOrder,
  today: string | undefined,
  extra: readonly WarningItem[] = [],
): BalanceRow[] {
  return balancesFromRecords(rec, yearOf(order.appliedOn), {
    excludeRequestId: order.id,
    submittedUpTo: order,
    extraUsage: extraUsageOf(extra),
    date: order.appliedOn,
    today,
  });
}

/** 종류별 사용 합계(분) */
function minutesByType(items: readonly { leaveTypeId: number; minutes: number }[]): Map<number, number> {
  const map = new Map<number, number>();
  for (const i of items) map.set(i.leaveTypeId, (map.get(i.leaveTypeId) ?? 0) + i.minutes);
  return map;
}

/**
 * 잔여 경고: 제출일 기준 휴가현황(rows, currentMinutes = 이번 휴가원 몫)에서 이번 휴가원이 쓰는 종류마다
 * - 이번 사용(의 일부)이 그 줄에 들지 않음: 제출일과 다른 연도·기간의 휴가, 제출일에 쓸 수 있는 부여가 소멸한 뒤의 휴가
 * - 신청 후 잔여가 음수 (이번 사용이 그 줄에 들 때만)
 * @param own 종류별 이번 휴가원 사용(분)
 */
function balanceWarnings(
  rows: readonly BalanceRow[],
  own: ReadonlyMap<number, number>,
  appliedOn: string,
  dayMinutes: number,
): Warning[] {
  const warnings: Warning[] = [];
  const label = distinctLeaveTypeLabels(rows);
  const when = `제출일 ${formatDotDate(appliedOn)} 기준`;
  const fmt = (m: number) => formatLeaveMinutes(m, dayMinutes);
  for (const row of rows) {
    const minutes = own.get(row.leaveTypeId);
    if (minutes === undefined) continue;
    const current = row.currentMinutes ?? 0;
    if (current < minutes) {
      const what = current > 0 ? `이번 ${label(row)} 사용 중 ${fmt(minutes - current)}은` : `이번 ${label(row)} 사용이`;
      warnings.push({
        code: "outside_balance_table",
        message: `${what} ${when} 휴가현황에 들지 않습니다. 제출일과 휴가 날짜를 확인하세요.`,
      });
    }
    if (current > 0 && row.remainingMinutes !== null && row.remainingMinutes < 0) {
      warnings.push({
        code: "over_balance",
        message: `${label(row)} 잔여가 부족합니다. (${when} 신청 후 잔여 ${fmt(row.remainingMinutes)})`,
      });
    }
  }
  return warnings;
}

/**
 * 저장은 허용하는 경고: 잔여 초과·휴가현황 밖(제출일 기준, 미리보기·출력의 휴가현황과 같음).
 * 기간 겹침은 경고가 아니라 저장을 막음 (evaluateItems, 복구는 overlappingLeaves).
 * items는 아직 사용량에 반영되지 않은 신청 (order.id 휴가원은 DB 사용량에서 제외).
 * 잔여는 이 휴가원까지 낸 휴가원만 셈 (낸 순서 = 제출일, 번호). 뒤에 낸 휴가원은 휴가 날짜와 관계없이 이 휴가원의 경고를 바꾸지 않음.
 * 미차감 휴가원(noDeduct)은 잔여를 쓰지 않으므로 잔여 경고는 확인하지 않음.
 * @param order 이 휴가원의 낸 순서 (아직 저장 안 한 새 신청이면 id null)
 * @param dayMinutes 경고 문구의 1일(분). 기본: 지금 직원 근무시간 (복구는 휴가원에 저장된 근무시간)
 * @param records 이미 읽은 잔여 계산 재료 (비활성 종류 포함, 미리보기가 넘김). 없으면 필요할 때 한 번 읽음
 */
export function collectWarnings(
  db: Db,
  employeeId: number,
  items: readonly WarningItem[],
  order: SubmitOrder,
  noDeduct = false,
  dayMinutes = dayMinutesOf(getEmployee(db, employeeId)),
  records?: BalanceRecords,
): Warning[] {
  const warnings: Warning[] = [];
  if (items.length === 0) return warnings;

  if (!noDeduct) {
    const rows = balancesAt(records ?? loadBalanceRecords(db, employeeId, true), order, undefined, items);
    const own = minutesByType(
      items.map((i) => ({ leaveTypeId: i.leaveTypeId, minutes: Object.values(i.minutesByYear).reduce((a, b) => a + b, 0) })),
    );
    warnings.push(...balanceWarnings(rows, own, order.appliedOn, dayMinutes));
  }
  return warnings;
}

export function warningItemsOf(evaluated: readonly EvaluatedItem[]): WarningItem[] {
  const out: WarningItem[] = [];
  for (const e of evaluated) {
    if (!e.usage) continue;
    out.push({ leaveTypeId: e.input.leaveTypeId, minutesByYear: e.usage.byYear, byDate: e.usage.byDate });
  }
  return out;
}

/**
 * 저장된 휴가원의 잔여 경고 (제출일을 고친 뒤). 신청 상태·차감 휴가원만, 출력 양식의 휴가현황과 같은 기준
 */
export function savedRequestWarnings(db: Db, request: LeaveRequest): Warning[] {
  if (request.status !== "active" || request.noDeduct) return [];
  const rows = getEmployeeBalances(db, request.employeeId, yearOf(request.appliedOn), {
    includeInactiveTypes: true,
    submittedUpTo: { appliedOn: request.appliedOn, id: request.id },
    currentRequestId: request.id,
    date: request.appliedOn,
  });
  const own = minutesByType(request.items.filter((i) => !i.leaveTypeDeleted));
  return balanceWarnings(rows, own, request.appliedOn, dayMinutesOf(request));
}

/**
 * 작성 화면 미리보기. 항목 오류는 던지지 않고 items[i].error 로
 * @param order 이 휴가원의 낸 순서 = 잔여 기준 (새 휴가원은 오늘·번호 null, 수정 중이면 그 휴가원의 제출일·번호)
 * @param itemNos 화면의 항목 번호 (겹침 오류 문구에 씀, 덜 채운 항목을 빼고 보낼 때)
 */
export function buildPreview(
  db: Db,
  employeeId: number,
  schedule: WorkSchedule,
  items: readonly LeaveRequestItemInput[],
  order: SubmitOrder,
  allowInactive: ReadonlySet<number>,
  today: string,
  noDeduct = false,
  itemNos?: readonly number[],
): LeavePreview {
  const evaluated = evaluateItems(db, employeeId, items, schedule, allowInactive, order.id, itemNos);
  const valid = warningItemsOf(evaluated);

  const totals = new Map<number, number>();
  for (const e of evaluated) {
    if (e.usage) totals.set(e.input.leaveTypeId, (totals.get(e.input.leaveTypeId) ?? 0) + e.usage.minutes);
  }

  // 잔여 기준일 = 제출일 (정한 날짜 소멸은 그날이 든 기간, 부여 후 기간 소멸은 그날 쓸 수 있는 양)
  const year = yearOf(order.appliedOn);
  const usedTypes = new Set(items.map((i) => i.leaveTypeId));
  // 잔여 계산 재료는 한 번만 읽어 신청 전·후 잔여와 경고에 함께 씀
  const rec = loadBalanceRecords(db, employeeId, true);
  const activeTypes = new Set(rec.types.filter((t) => t.active).map((t) => t.id));
  const visible = (rows: BalanceRow[]) =>
    rows.filter((r) => activeTypes.has(r.leaveTypeId) || usedTypes.has(r.leaveTypeId));
  // 출력 양식과 같게: 먼저 낸 휴가원 (수정 중인 휴가원은 빼고, 휴가 날짜와 무관) + 이번 신청
  const balancesBefore = balancesAt(rec, order, today);
  // 미차감 휴가원은 신청 후 잔여 = 신청 전 잔여
  const balancesAfter = noDeduct ? balancesBefore : balancesAt(rec, order, today, valid);

  return {
    items: evaluated.map((e) => ({
      minutes: e.usage?.minutes ?? 0,
      computedMinutes: e.computedMinutes,
      minutesByYear: e.usage?.byYear ?? {},
      error: e.error,
    })),
    totalsByType: [...totals].map(([leaveTypeId, minutes]) => ({ leaveTypeId, minutes })),
    appliedOn: order.appliedOn,
    year,
    balancesBefore: visible(balancesBefore),
    balancesAfter: visible(balancesAfter),
    warnings: collectWarnings(db, employeeId, valid, order, noDeduct, undefined, rec),
  };
}

/** 항목 저장 (기존 항목은 호출 전에 지울 것). sort_order = 입력 순서 */
export function insertItems(db: Db, requestId: number, evaluated: readonly EvaluatedItem[]): void {
  evaluated.forEach((e, idx) => {
    execute(
      db,
      `INSERT INTO leave_request_items (request_id, leave_type_id, start_at, end_at, minutes, minutes_by_year,
         minutes_by_date, manual_minutes, sort_order)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        requestId,
        e.input.leaveTypeId,
        e.input.startAt,
        e.input.endAt,
        e.usage!.minutes,
        JSON.stringify(e.usage!.byYear),
        byDateJson(e.usage!.byDate),
        e.input.manualMinutes ?? null,
        idx,
      ],
    );
  });
}

/** 변경 이력 한 줄: "홍길동 휴가원 취소 (연차 2026.10.01. 10:00 ~ 19:00)" */
export function describeRequest(r: Pick<LeaveRequest, "employeeName" | "items">, verb: string): string {
  const periods = r.items.map((i) => `${i.leaveTypeName} ${formatPeriod(i.startAt, i.endAt)}`).join(", ");
  return `${r.employeeName} 휴가원 ${verb} (${periods})`;
}

/** 푸터 이미지를 뺀 출력 데이터 (이미지는 커서 출력 API에서만 붙임) */
type LeaveFormData = Omit<LeavePrintData, "footerImage">;

/** 양식에 적히는 숫자: 1일 길이·항목 사용 시간·휴가현황 표 (출력할 때 저장해 두고 지금 계산과 비교) */
export function printFigures(data: LeaveFormData): string {
  return JSON.stringify({
    dayMinutes: dayMinutesOf(data.request),
    items: data.request.items.map((i) => i.minutes),
    table: data.balanceTable.map((b) => [b.leaveTypeId, b.grantedMinutes, b.currentMinutes, b.usedMinutes, b.remainingMinutes]),
  });
}

/** 출력한 양식의 숫자 저장 (leave_requests.print_snapshot). memberId = 그 계정이 알림을 삭제할 때의 숫자로 따로 저장 */
export function savePrintFigures(db: Db, data: LeaveFormData, memberId: number | null = null): void {
  const figures = printFigures(data);
  if (memberId === null) {
    execute(db, "UPDATE leave_requests SET print_snapshot = ? WHERE id = ?", [figures, data.request.id]);
  } else {
    execute(db, "UPDATE leave_notice_clears SET print_snapshot = ? WHERE request_id = ? AND member_id = ?", [
      figures,
      data.request.id,
      memberId,
    ]);
  }
}

/**
 * 출력한 뒤 양식의 숫자가 바뀌었는지: 출력할 때 저장한 숫자와 지금 계산이 다름.
 * 출력 뒤 이 휴가원을 수정·복구했으면(needsReprint) 그쪽으로 알리므로 false. 숫자를 저장하지 않은 휴가원도 false
 * (휴가현황 표는 제출일 기준이라 오늘 날짜와 무관)
 * @param recordsOf 그 직원의 잔여 계산 재료 (여러 휴가원을 볼 때 직원마다 한 번만 읽게)
 */
export function printChangedOf(
  db: Db,
  request: LeaveRequest,
  snapshot: string | null,
  recordsOf?: (employeeId: number) => BalanceRecords,
): boolean {
  if (snapshot === null || request.status !== "active" || needsReprint(request)) return false;
  return printFigures(buildPrintData(db, request, localToday(), recordsOf?.(request.employeeId))) !== snapshot;
}

/** 출력 데이터 (휴가현황 표·체크박스). rec = 이미 읽어 둔 그 직원의 잔여 계산 재료 (비활성 종류 포함) */
export function buildPrintData(
  db: Db,
  request: LeaveRequest,
  today: string,
  rec: BalanceRecords = loadBalanceRecords(db, request.employeeId, true),
): LeaveFormData {
  // 잔여 기준일 = 제출일
  const date = request.appliedOn;
  const year = yearOf(date);
  const order: SubmitOrder = { appliedOn: date, id: request.id };
  const usedTypes = new Set(request.items.map((i) => i.leaveTypeId));
  // 영구 삭제된 직원도 부여·기존 잔여는 숨겨 보관하므로 휴가현황을 그대로 계산
  // 사용 = 이 휴가원까지 낸 휴가원 (휴가 날짜와 무관, 뒤에 낸 휴가원은 넣지 않음), 금회 = 그중 이 휴가원 몫
  const balances = new Map(
    balancesFromRecords(rec, year, {
      submittedUpTo: order,
      currentRequestId: request.id,
      date,
      today,
    }).map((b) => [b.leaveTypeId, b]),
  );
  // 잔여 행이 없는 종류 = 이 직원에게 적용되지 않고 기록도 없는 종류. 이 휴가원의 종류는 영구 삭제됐어도 이름으로 보임
  // 숨김 종류(남은 양이 없음·제출일이 숨김 날짜나 첫 부여 후 기간 뒤)도 뺌 (이 휴가원에서 쓴 종류는 보임)
  const shown = listLeaveTypes(db, { includeInactive: true, includeDeleted: true }).filter(
    (t) =>
      (t.active && balances.has(t.id) && !leaveTypeHidden(t, balances.get(t.id), date)) ||
      usedTypes.has(t.id),
  );
  // 보이는 이름 (양식 안에서 겹치면 관리 이름으로 구별)
  const label = distinctLeaveTypeLabels(shown);
  // 금회 사용 = 그 줄에 든 이 휴가원 몫 (연도별은 그 연도, 누적·소진은 전부, 정한 날짜 소멸은 그 기간, 부여 후 기간은
  // 그날 쓸 수 있는 부여에서 쓴 양 + 부족분). 잔여 행이 없는 종류(영구 삭제)는 이 휴가원의 그 연도 사용분.
  // 미차감 휴가원은 누적사용에 들어가지 않지만 금회사용에는 이 휴가원의 그 종류 사용 시간을 그대로.
  // null = 빈칸. 0은 직접 0으로 입력한 항목이 있을 때만 (0일로 적힘)
  const currentOf = (typeId: number): number | null => {
    const own = request.items.filter((i) => i.leaveTypeId === typeId);
    if (request.noDeduct) return own.length ? own.reduce((sum, i) => sum + i.minutes, 0) : null;
    const minutes =
      balances.get(typeId)?.currentMinutes ?? own.reduce((sum, i) => sum + (i.minutesByYear[String(year)] ?? 0), 0);
    if (minutes > 0) return minutes;
    return own.some((i) => i.manualMinutes === 0) ? 0 : null;
  };
  // 영구 삭제된 종류는 부여·기존 잔여가 지워지고 잔여 계산에서 빠짐
  // → 누적 = 이 휴가원까지 낸 신청·차감 휴가원의 사용 (누적·소진은 전부, 그 밖은 그 연도)
  const deletedTypes = new Set(request.items.filter((i) => i.leaveTypeDeleted).map((i) => i.leaveTypeId));
  const usedOfDeleted = (t: LeaveType) =>
    queryAll<{ request_id: number; applied_on: string; minutes_by_year: string }>(
      db,
      `SELECT i.request_id, r.applied_on, i.minutes_by_year FROM leave_request_items i
         JOIN leave_requests r ON r.id = i.request_id
        WHERE r.employee_id = ? AND r.status = 'active' AND r.no_deduct = 0 AND i.leave_type_id = ?`,
      [request.employeeId, t.id],
    )
      .filter((r) => submittedUpTo({ appliedOn: r.applied_on, requestId: Number(r.request_id) }, order))
      .reduce((sum, r) => {
        const byYear = parseJson<Record<string, number>>(r.minutes_by_year, {});
        return (
          sum +
          (isCumulativeMode(t.balanceMode)
            ? Object.values(byYear).reduce((a, b) => a + b, 0)
            : (byYear[String(year)] ?? 0))
        );
      }, 0);
  // 결재칸 = 지금 직원 설정 (영구 삭제된 직원도 행은 남아 있음)
  const employee = queryOne(db, "SELECT approval_roles FROM employees WHERE id = ?", [request.employeeId]);

  return {
    request,
    submitDate: date,
    year,
    approvalRoles: parseJson<string[]>(employee?.approval_roles, []),
    balanceTable: shown.map((t) => {
      const b = balances.get(t.id);
      const deleted = deletedTypes.has(t.id);
      const granted = b?.grantedMinutes ?? 0;
      const used = deleted ? usedOfDeleted(t) : (b?.usedMinutes ?? 0);
      // 차감 안 하는 종류(공가 등)·영구 삭제된 종류(부여를 알 수 없음)는 총휴가일·잔여일 빈칸
      const blank = !t.deducts || deleted;
      return {
        leaveTypeId: t.id,
        name: label(t),
        grantedMinutes: blank ? null : granted,
        currentMinutes: currentOf(t.id),
        usedMinutes: used,
        remainingMinutes: blank ? null : granted - used,
      };
    }),
    checkboxes: shown.map((t) => ({ leaveTypeId: t.id, name: label(t), checked: usedTypes.has(t.id) })),
  };
}
