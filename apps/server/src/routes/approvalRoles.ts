import { APPROVAL_ROLE_MAX, approvalRoleInput, orderInput } from "@leave-flow/shared";
import type { FastifyInstance } from "fastify";
import type { AppContext } from "../context.ts";
import { execute, fromBool, parseJson, queryAll, queryOne, transaction, type Db } from "../db/index.ts";
import { conflict, notFound } from "../lib/errors.ts";
import { clientIp, parseId, parseInput } from "../lib/http.ts";
import { getApprovalRole, listApprovalRoles, syncEmployeeApprovalRoles } from "../services/approvalRoles.ts";
import { writeAudit } from "../services/audit.ts";
import { saveSortOrder } from "../services/sortOrder.ts";

function assertUniqueName(db: Db, name: string, exceptId: number | null): void {
  const dup = queryOne(db, "SELECT id FROM approval_roles WHERE name = ? AND id <> ?", [name, exceptId ?? -1]);
  if (dup) throw conflict(`'${name}' 결재칸이 이미 있습니다.`);
}

/** 시간외근무 신청서 결재란이 비지 않게: 이 칸을 빼도 시간외근무에 나올 칸이 남아야 함 */
function assertOvertimeRemains(db: Db, exceptId: number): void {
  if (listApprovalRoles(db).some((r) => r.overtime && r.id !== exceptId)) return;
  throw conflict("시간외근무 신청서에 나올 결재칸이 하나는 있어야 합니다. 다른 칸의 '시간외근무'를 먼저 켜세요.");
}

/** 휴가원 결재칸이 이 칸 하나뿐인 직원 이름 */
function onlyThisRole(db: Db, name: string): string[] {
  return queryAll(db, "SELECT name, approval_roles FROM employees WHERE deleted = 0 ORDER BY name")
    .filter((e) => {
      const roles = parseJson<string[]>(e.approval_roles, []);
      return roles.length === 1 && roles[0] === name;
    })
    .map((e) => String(e.name));
}

/**
 * 결재칸: 관리 > 설정에서 추가·수정·삭제 (처음에는 담당·팀장·센터장·대표).
 * 휴가원에는 직원마다 고른 칸이, 시간외근무 신청서에는 "시간외근무"를 켠 칸이 이 목록 순서대로 나옴.
 * 이름·순서를 바꾸거나 삭제하면 직원에게 저장된 결재칸도 함께 바뀜.
 */
export function registerApprovalRoleRoutes(app: FastifyInstance, ctx: AppContext): void {
  const { db } = ctx;

  app.get("/approval-roles", async () => listApprovalRoles(db));

  app.post("/approval-roles", async (req, reply) => {
    const input = parseInput(approvalRoleInput, req.body);
    const created = transaction(db, () => {
      assertUniqueName(db, input.name, null);
      if (listApprovalRoles(db).length >= APPROVAL_ROLE_MAX) {
        throw conflict(`결재칸은 ${APPROVAL_ROLE_MAX}개까지 만들 수 있습니다. 쓰지 않는 칸을 먼저 삭제하세요.`);
      }
      const now = ctx.now();
      const id = execute(
        db,
        `INSERT INTO approval_roles (name, employee_default, overtime, sort_order, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?)`,
        [input.name, fromBool(input.employeeDefault), fromBool(input.overtime), input.sortOrder, now, now],
      ).lastInsertRowid;
      const r = getApprovalRole(db, id)!;
      writeAudit(
        db,
        clientIp(req),
        { entity: "approval_role", entityId: id, action: "create", summary: `결재칸 추가: ${r.name}`, after: r },
        now,
      );
      return r;
    });
    return reply.status(201).send(created);
  });

  app.put("/approval-roles/:id", async (req) => {
    const id = parseId(req.params);
    const input = parseInput(approvalRoleInput, req.body);
    return transaction(db, () => {
      const before = getApprovalRole(db, id);
      if (!before) throw notFound("결재칸을 찾을 수 없습니다.");
      assertUniqueName(db, input.name, id);
      if (!input.overtime) assertOvertimeRemains(db, id);
      const now = ctx.now();
      execute(
        db,
        "UPDATE approval_roles SET name = ?, employee_default = ?, overtime = ?, sort_order = ?, updated_at = ? WHERE id = ?",
        [input.name, fromBool(input.employeeDefault), fromBool(input.overtime), input.sortOrder, now, id],
      );
      syncEmployeeApprovalRoles(db, now, { from: before.name, to: input.name });
      const after = getApprovalRole(db, id)!;
      const changes = [
        after.name !== before.name ? `이름 ${before.name} → ${after.name} (직원 ${before.employeeCount}명 함께 변경)` : "",
        after.employeeDefault !== before.employeeDefault ? `새 직원 기본 ${after.employeeDefault ? "켬" : "끔"}` : "",
        after.overtime !== before.overtime ? `시간외근무 ${after.overtime ? "켬" : "끔"}` : "",
      ].filter(Boolean);
      writeAudit(
        db,
        clientIp(req),
        {
          entity: "approval_role",
          entityId: id,
          action: "update",
          summary: `결재칸 수정: ${after.name}${changes.length ? ` (${changes.join(", ")})` : ""}`,
          before,
          after,
        },
        now,
      );
      return after;
    });
  });

  // 순서 바꾸기: 전부를 받은 순서대로 1부터 다시 매김
  app.put("/approval-roles/order", async (req) => {
    const { ids } = parseInput(orderInput, req.body);
    return transaction(db, () => {
      const now = ctx.now();
      saveSortOrder(db, "approval_roles", ids, clientIp(req), now);
      syncEmployeeApprovalRoles(db, now);
      return listApprovalRoles(db);
    });
  });

  // 삭제: 고른 직원의 결재칸에서도 뺌 (이 칸 하나뿐인 직원이 있으면 결재란이 비므로 막음)
  app.delete("/approval-roles/:id", async (req, reply) => {
    const id = parseId(req.params);
    transaction(db, () => {
      const before = getApprovalRole(db, id);
      if (!before) throw notFound("결재칸을 찾을 수 없습니다.");
      const only = onlyThisRole(db, before.name);
      if (only.length > 0) {
        throw conflict(
          `결재칸이 '${before.name}' 하나뿐인 직원(${only.join(", ")})이 있어 삭제할 수 없습니다. 직원의 결재칸을 먼저 바꾸세요.`,
        );
      }
      assertOvertimeRemains(db, id);
      const now = ctx.now();
      execute(db, "DELETE FROM approval_roles WHERE id = ?", [id]);
      syncEmployeeApprovalRoles(db, now);
      writeAudit(
        db,
        clientIp(req),
        {
          entity: "approval_role",
          entityId: id,
          action: "delete",
          summary: `결재칸 삭제: ${before.name}${before.employeeCount ? ` (직원 ${before.employeeCount}명의 결재칸에서도 뺌)` : ""}`,
          before,
        },
        now,
      );
    });
    return reply.status(204).send();
  });
}
