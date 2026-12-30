import { expiresSoon, needsPrint, needsReprint, type BalanceRow, type Employee, type Notices } from "@leave-flow/shared";
import { queryAll, type Db } from "../db/index.ts";
import { loadBalanceRecords, todayBalance } from "./balances.ts";
import { listOvertime } from "./overtime.ts";
import { getLeaveRequests } from "./queries.ts";

/** 이 직원들이 확인할 일: 출력 안 했거나 출력한 뒤 바뀐 문서, 잔여 부족, 곧 소멸 (저장하지 않고 지금 상태로 계산) */
export function listNotices(db: Db, employees: readonly Employee[], today: string): Notices {
  const ids = new Set(employees.map((e) => e.id));
  const requestIds = queryAll<{ id: number; employee_id: number }>(
    db,
    `SELECT r.id, r.employee_id FROM leave_requests r WHERE r.status = 'active'
      ORDER BY (SELECT MIN(start_at) FROM leave_request_items WHERE request_id = r.id) DESC, r.id DESC`,
  )
    .filter((r) => ids.has(Number(r.employee_id)))
    .map((r) => Number(r.id));
  const requests = getLeaveRequests(db, requestIds);
  const overtime = listOvertime(db, { status: "active" }).filter((r) => r.targets.some((t) => ids.has(t.employeeId)));
  const balances = employees.flatMap((employee) => {
    const rec = loadBalanceRecords(db, employee.id);
    return rec.types.flatMap((t) => {
      const row = todayBalance(rec, t, today);
      return row ? [{ employee, row }] : [];
    });
  });
  const short = (b: { row: BalanceRow }) => (b.row.remainingMinutes ?? 0) < 0;
  return {
    leaveRequests: [...requests.filter((r) => needsReprint(r) || r.printChanged), ...requests.filter(needsPrint)],
    overtime: [...overtime.filter(needsReprint), ...overtime.filter(needsPrint)],
    balances: [
      ...balances.filter(short),
      ...balances.filter((b) => !short(b) && expiresSoon(b.row.nextExpiry, today)),
    ],
  };
}
