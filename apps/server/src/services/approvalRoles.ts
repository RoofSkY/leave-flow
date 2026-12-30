// 결재칸 목록 (관리 > 설정). 직원에게는 고른 칸의 이름을 목록 순서대로 저장해 두고, 목록이 바뀌면 직원에게 저장된 값도 함께 고침.
// (휴가원 출력 데이터는 이 표가 생기기 전 버전의 마이그레이션에서도 만들므로 이 표를 읽지 않고 직원에게 저장된 값만 씀)
import type { ApprovalRole } from "@leave-flow/shared";
import { execute, parseJson, queryAll, queryOne, toBool, toNum, type Db, type Row } from "../db/index.ts";
import { badRequest } from "../lib/errors.ts";

const SELECT = `SELECT a.*, (SELECT COUNT(*) FROM employees e
    WHERE e.deleted = 0 AND EXISTS (SELECT 1 FROM json_each(e.approval_roles) j WHERE j.value = a.name)) AS employee_count
  FROM approval_roles a`;

function approvalRoleFromRow(r: Row): ApprovalRole {
  return {
    id: toNum(r.id),
    name: String(r.name),
    employeeDefault: toBool(r.employee_default),
    overtime: toBool(r.overtime),
    sortOrder: toNum(r.sort_order),
    employeeCount: toNum(r.employee_count),
    createdAt: String(r.created_at),
    updatedAt: String(r.updated_at),
  };
}

/** 표시 순서, 이름순 */
export function listApprovalRoles(db: Db): ApprovalRole[] {
  return queryAll(db, `${SELECT} ORDER BY a.sort_order, a.name`).map(approvalRoleFromRow);
}

export function getApprovalRole(db: Db, id: number): ApprovalRole | null {
  const r = queryOne(db, `${SELECT} WHERE a.id = ?`, [id]);
  return r ? approvalRoleFromRow(r) : null;
}

/** 시간외근무 신청서 결재란에 나올 칸 이름 */
export function overtimeApprovalRoles(db: Db): string[] {
  return listApprovalRoles(db)
    .filter((r) => r.overtime)
    .map((r) => r.name);
}

/** 직원에게 고른 결재칸: 목록에 있는 것이어야 하고, 목록 순서대로 (겹친 것은 하나로) */
export function resolveApprovalRoles(db: Db, picked: readonly string[]): string[] {
  const names = listApprovalRoles(db).map((r) => r.name);
  const unknown = picked.find((n) => !names.includes(n));
  if (unknown !== undefined) {
    throw badRequest(`'${unknown}' 결재칸이 결재칸 목록에 없습니다. 창을 닫고 다시 열어 고르세요.`);
  }
  return names.filter((n) => picked.includes(n));
}

/**
 * 결재칸 목록을 바꾼 뒤 직원에게 저장된 칸도 맞춤: 이름 변경(rename), 삭제한 칸 빼기, 순서.
 * 남는 칸이 없으면 그대로 둠 (삭제할 때 걸러지므로 영구 삭제된 직원만 해당, 남은 휴가원의 결재란이 비지 않게)
 */
export function syncEmployeeApprovalRoles(db: Db, now: string, rename?: { from: string; to: string }): void {
  const names = listApprovalRoles(db).map((r) => r.name);
  for (const e of queryAll(db, "SELECT id, approval_roles FROM employees")) {
    const before = parseJson<string[]>(e.approval_roles, []);
    const picked = before.map((n) => (n === rename?.from ? rename.to : n));
    const after = names.filter((n) => picked.includes(n));
    if (after.length === 0 || JSON.stringify(after) === JSON.stringify(before)) continue;
    execute(db, "UPDATE employees SET approval_roles = ?, updated_at = ? WHERE id = ?", [
      JSON.stringify(after),
      now,
      toNum(e.id),
    ]);
  }
}
