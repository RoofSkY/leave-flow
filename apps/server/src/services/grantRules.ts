// 부여 규칙(휴가 종류마다 근속 기간별 양)에 따른 부여.
// 할 부여는 저장하지 않고 입사일·규칙으로 계산하고, 부여했거나 건너뛴 것만 rule_grants 에 남긴다.
import {
  GRANT_AHEAD_DAYS,
  addDays,
  dayMinutesOf,
  daysHoursToMinutes,
  formatDotDate,
  formatLeaveMinutes,
  leaveTypeAppliesTo,
  ruleGrants,
  tenureLabel,
  type DueGrant,
  type GrantRuleStatus,
  type RuleGrantInput,
  type RuleGrantSkipInput,
} from "@leave-flow/shared";
import type { AppContext } from "../context.ts";
import { execute, fromBool, queryAll, transaction, type Db } from "../db/index.ts";
import { conflict } from "../lib/errors.ts";
import { writeAudit } from "./audit.ts";
import { GRANT_COLUMNS, getEmployee, getLeaveType, grantFromRow, listEmployees, listLeaveTypes } from "./queries.ts";
import { getAutoGrant } from "./settings.ts";

/**
 * 규칙대로면 until 까지 할 부여 (날짜순): 활성 직원 × 적용되는 활성 종류, 규칙 적용 시작일부터.
 * 이미 부여했거나 건너뛴 것, 같은 날 같은 종류를 직접 부여한 것은 뺌 (규칙을 만들기 전에 넣은 부여와 겹치지 않게)
 */
export function dueGrants(db: Db, until: string): DueGrant[] {
  const types = listLeaveTypes(db).filter((t) => t.grantRules.length > 0);
  if (types.length === 0) return [];
  const keysOf = (sql: string) => new Set(queryAll<{ k: string }>(db, sql).map((r) => r.k));
  const handled = keysOf("SELECT employee_id || '/' || leave_type_id || '/' || rule_key AS k FROM rule_grants");
  const granted = keysOf(
    "SELECT employee_id || '/' || leave_type_id || '/' || grant_date AS k FROM leave_grants WHERE source = 'manual'",
  );
  const employees = listEmployees(db);
  return types
    .flatMap((t) =>
      employees.flatMap((employee): DueGrant[] => {
        const { hiredOn } = employee;
        if (hiredOn === null || !leaveTypeAppliesTo(t, employee)) return [];
        const id = `${employee.id}/${t.id}`;
        return ruleGrants(t.grantRules, hiredOn, t.grantRulesFrom!, until)
          .filter((g) => !handled.has(`${id}/${g.key}`) && !granted.has(`${id}/${g.dueOn}`))
          .map(({ key, dueOn, rule }) => ({
            employee,
            leaveTypeId: t.id,
            leaveTypeName: t.name,
            key,
            dueOn,
            minutes: daysHoursToMinutes(rule.days, rule.hours, dayMinutesOf(employee)) + rule.minutes,
          }));
      }),
    )
    .sort((a, b) => (a.dueOn < b.dueOn ? -1 : a.dueOn > b.dueOn ? 1 : 0));
}

/** 자동으로 부여했고 아직 확인하지 않은 부여 번호. 영구 삭제된 직원·종류의 부여(휴가현황용으로 숨겨 보관)는 뺌 */
const UNSEEN_IDS = `SELECT grant_id FROM rule_grants WHERE unseen = 1 AND grant_id IS NOT NULL
  AND employee_id NOT IN (SELECT id FROM employees WHERE deleted = 1)
  AND leave_type_id NOT IN (SELECT id FROM leave_types WHERE deleted = 1)`;

export function countUnseenGrants(db: Db): number {
  return queryAll(db, UNSEEN_IDS).length;
}

export function grantRuleStatus(ctx: AppContext): GrantRuleStatus {
  const { db } = ctx;
  const unseen = queryAll(
    db,
    `SELECT ${GRANT_COLUMNS} FROM leave_grants g WHERE g.id IN (${UNSEEN_IDS}) ORDER BY g.grant_date, g.id`,
  ).map(grantFromRow);
  return {
    auto: getAutoGrant(db),
    due: dueGrants(db, addDays(ctx.today(), GRANT_AHEAD_DAYS)),
    unseen: unseen.map((grant) => ({
      employee: getEmployee(db, grant.employeeId)!,
      leaveTypeName: getLeaveType(db, grant.leaveTypeId)!.name,
      grant,
    })),
  };
}

/** 부여했거나(grantId) 건너뜀(null) 으로 남김 */
function saveHandled(db: Db, d: DueGrant, grantId: number | null, unseen: boolean, now: string): void {
  execute(
    db,
    "INSERT INTO rule_grants (employee_id, leave_type_id, rule_key, grant_id, unseen, created_at) VALUES (?, ?, ?, ?, ?, ?)",
    [d.employee.id, d.leaveTypeId, d.key, grantId, fromBool(unseen), now],
  );
}

function saveRuleGrant(ctx: AppContext, ip: string, d: DueGrant, minutes: number, auto: boolean): void {
  const { db } = ctx;
  const now = ctx.now();
  const grant = {
    employeeId: d.employee.id,
    leaveTypeId: d.leaveTypeId,
    grantDate: d.dueOn,
    minutes,
    note: `부여 규칙 (${tenureLabel(d.employee.hiredOn!, d.dueOn)})`,
  };
  const id = execute(
    db,
    `INSERT INTO leave_grants (employee_id, leave_type_id, grant_date, minutes, note, source, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, 'manual', ?, ?)`,
    [grant.employeeId, grant.leaveTypeId, grant.grantDate, grant.minutes, grant.note, now, now],
  ).lastInsertRowid;
  saveHandled(db, d, id, auto, now);
  const amount = formatLeaveMinutes(minutes, dayMinutesOf(d.employee));
  writeAudit(
    db,
    ip,
    {
      entity: "leave_grant",
      entityId: id,
      employeeId: d.employee.id,
      action: "create",
      summary: `${d.employee.name} ${d.leaveTypeName} 부여 (${amount}, ${formatDotDate(d.dueOn)}, 부여 규칙${auto ? " · 자동" : ""})`,
      after: { id, ...grant },
    },
    now,
  );
}

/** 화면에서 고른 것을 지금 할 부여에서 찾음. 그사이 부여·건너뛰었거나 규칙·입사일이 바뀌었으면 거절 */
function findDue<T extends RuleGrantSkipInput["items"][number]>(ctx: AppContext, items: T[]): { due: DueGrant; item: T }[] {
  const idOf = (employeeId: number, leaveTypeId: number, key: string, dueOn: string) =>
    [employeeId, leaveTypeId, key, dueOn].join("/");
  const due = new Map(
    dueGrants(ctx.db, addDays(ctx.today(), GRANT_AHEAD_DAYS)).map((d) => [
      idOf(d.employee.id, d.leaveTypeId, d.key, d.dueOn),
      d,
    ]),
  );
  return items.map((item) => {
    const id = idOf(item.employeeId, item.leaveTypeId, item.key, item.dueOn);
    const d = due.get(id);
    if (!d) throw conflict("부여할 목록이 바뀌었습니다. 새로 불러온 목록을 확인하고 다시 부여하세요.");
    due.delete(id);
    return { due: d, item };
  });
}

/** 확인하고 부여 (양은 화면에서 고친 값) */
export function grantByRule(ctx: AppContext, ip: string, input: RuleGrantInput): void {
  transaction(ctx.db, () => {
    for (const { due, item } of findDue(ctx, input.items)) {
      const minutes = daysHoursToMinutes(item.days, item.hours, dayMinutesOf(due.employee)) + item.minutes;
      saveRuleGrant(ctx, ip, due, minutes, false);
    }
  });
}

/** 건너뛰기: 부여하지 않고 다시 나오지 않게 */
export function skipByRule(ctx: AppContext, ip: string, input: RuleGrantSkipInput): void {
  transaction(ctx.db, () => {
    const now = ctx.now();
    for (const { due } of findDue(ctx, input.items)) {
      saveHandled(ctx.db, due, null, false, now);
      writeAudit(
        ctx.db,
        ip,
        {
          entity: "leave_grant",
          employeeId: due.employee.id,
          action: "skip_grant",
          summary: `${due.employee.name} ${due.leaveTypeName} 부여 건너뜀 (${formatDotDate(due.dueOn)}, 부여 규칙)`,
        },
        now,
      );
    }
  });
}

/** 자동으로 부여한 것을 확인함 */
export function markGrantsSeen(db: Db, grantIds: readonly number[]): void {
  transaction(db, () => {
    for (const id of grantIds) execute(db, "UPDATE rule_grants SET unseen = 0 WHERE grant_id = ?", [id]);
  });
}

/**
 * 자동으로 부여하는 설정이면 오늘까지의 부여를 모두 함.
 * 서버를 켤 때와 날짜가 바뀔 때, 그리고 직원·휴가 종류·부여 방식을 저장할 때(ip = 저장한 PC) 부름
 */
export function runAutoGrants(ctx: AppContext, ip = ""): void {
  if (!getAutoGrant(ctx.db)) return;
  transaction(ctx.db, () => {
    for (const d of dueGrants(ctx.db, ctx.today())) saveRuleGrant(ctx, ip, d, d.minutes, true);
  });
}

/** 서버가 켜져 있는 동안 날짜가 바뀌면 자동 부여 */
export function startGrantScheduler(ctx: AppContext): () => void {
  let doneOn = "";
  const tick = () => {
    const today = ctx.today();
    if (today === doneOn) return;
    try {
      runAutoGrants(ctx);
      doneOn = today;
    } catch (err) {
      // 다음 분에 다시 시도
      console.error("[grant] 자동 부여에 실패했습니다.", err);
    }
  };
  tick();
  const timer = setInterval(tick, 60_000);
  timer.unref();
  return () => clearInterval(timer);
}
