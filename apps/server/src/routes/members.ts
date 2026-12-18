import {
  memberAdminInput,
  memberCreateInput,
  memberLoginIdInput,
  passwordResetInput,
  type Me,
  type Member,
} from "@leave-flow/shared";
import type { FastifyInstance, FastifyRequest } from "fastify";
import type { AppContext } from "../context.ts";
import { execute, queryAll, queryOne, transaction, type Row } from "../db/index.ts";
import { meOf } from "../lib/access.ts";
import { ApiError, conflict, notFound } from "../lib/errors.ts";
import { clientIp, parseId, parseInput } from "../lib/http.ts";
import { writeAudit } from "../services/audit.ts";
import {
  MEMBER_WITH_EMPLOYEE_SQL,
  assertLoginIdAvailable,
  deleteMemberSessions,
  hashPassword,
} from "../services/auth.ts";

function memberFromRow(r: Row): Member {
  return {
    id: Number(r.id),
    loginId: String(r.login_id),
    employeeId: r.employee_id === null ? null : Number(r.employee_id),
    employeeName: r.employee_name ? String(r.employee_name) : "",
    department: r.employee_department ? String(r.employee_department) : "",
    isAdmin: Number(r.is_admin) === 1,
    isSuper: Number(r.is_super) === 1,
    createdAt: String(r.created_at),
  };
}

export function registerMemberRoutes(app: FastifyInstance, ctx: AppContext): void {
  const { db } = ctx;

  const find = (id: number): Member => {
    const r = queryOne(db, `${MEMBER_WITH_EMPLOYEE_SQL} WHERE m.id = ?`, [id]);
    if (!r) throw notFound("계정을 찾을 수 없습니다.");
    return memberFromRow(r);
  };
  /** admin 계정은 아무도 못 바꾸고, 관리자 계정은 admin 만 바꿈 */
  const assertCanManage = (me: Me, target: Member) => {
    if (target.isSuper) throw new ApiError(403, "admin 계정은 바꿀 수 없습니다.");
    if (target.isAdmin && !me.isSuper) throw new ApiError(403, "관리자 계정은 admin만 바꿀 수 있습니다.");
  };
  const audit = (req: FastifyRequest, target: Member, action: "create" | "update" | "delete", summary: string) =>
    writeAudit(
      db,
      clientIp(req),
      { entity: "member", entityId: target.id, employeeId: target.employeeId, action, summary },
      ctx.now(),
    );

  // admin → 관리자 → 나머지 (성명순)
  app.get("/members", async () =>
    queryAll(db, `${MEMBER_WITH_EMPLOYEE_SQL} ORDER BY m.is_super DESC, m.is_admin DESC, e.name, m.login_id`).map(
      memberFromRow,
    ),
  );

  // 계정 추가: 아이디·임시 비밀번호·연결할 직원. 처음 로그인하면 비밀번호를 바꿔야 함
  app.post("/members", async (req, reply) => {
    const input = parseInput(memberCreateInput, req.body);
    const hash = hashPassword(input.password);
    const created = transaction(db, () => {
      const employee = queryOne<{ name: string }>(
        db,
        "SELECT name FROM employees WHERE id = ? AND active = 1 AND deleted = 0",
        [input.employeeId],
      );
      if (!employee) throw conflict("활성 직원만 연결할 수 있습니다.");
      if (queryOne(db, "SELECT 1 FROM members WHERE employee_id = ?", [input.employeeId])) {
        throw conflict(`${employee.name} 직원은 이미 계정이 있습니다.`);
      }
      assertLoginIdAvailable(db, input.loginId, null);
      const now = ctx.now();
      const id = execute(
        db,
        `INSERT INTO members (login_id, password_hash, employee_id, is_admin, must_change_password, created_at, updated_at)
         VALUES (?, ?, ?, 0, 1, ?, ?)`,
        [input.loginId, hash, input.employeeId, now, now],
      ).lastInsertRowid;
      const after = find(Number(id));
      audit(req, after, "create", `${after.loginId} 계정 추가 (${employee.name})`);
      return after;
    });
    return reply.status(201).send(created);
  });

  // 아이디 변경 (본인 것은 상단 메뉴의 계정 설정에서)
  app.put("/members/:id/login-id", async (req) => {
    const { loginId } = parseInput(memberLoginIdInput, req.body);
    return transaction(db, () => {
      const target = find(parseId(req.params));
      assertCanManage(meOf(req), target);
      if (loginId === target.loginId) return target;
      assertLoginIdAvailable(db, loginId, target);
      execute(db, "UPDATE members SET login_id = ?, updated_at = ? WHERE id = ?", [loginId, ctx.now(), target.id]);
      const after = find(target.id);
      audit(
        req,
        after,
        "update",
        `아이디 변경: ${target.loginId} → ${loginId}${target.employeeName ? ` (${target.employeeName})` : ""}`,
      );
      return after;
    });
  });

  // 비밀번호 초기화: 관리자가 정한 임시 비밀번호. 로그인 중이던 것은 끊고, 다음 로그인 때 바꿔야 함
  app.post("/members/:id/reset-password", async (req, reply) => {
    const { password } = parseInput(passwordResetInput, req.body);
    const hash = hashPassword(password);
    transaction(db, () => {
      const target = find(parseId(req.params));
      assertCanManage(meOf(req), target);
      execute(db, "UPDATE members SET password_hash = ?, must_change_password = 1, updated_at = ? WHERE id = ?", [
        hash,
        ctx.now(),
        target.id,
      ]);
      deleteMemberSessions(db, target.id);
      audit(req, target, "update", `${target.loginId} 비밀번호 초기화`);
    });
    return reply.status(204).send();
  });

  // 계정 삭제: 계정만 지움 (직원·휴가원은 그대로, 그 직원의 계정을 다시 추가할 수 있음)
  app.post("/members/:id/delete", async (req, reply) => {
    transaction(db, () => {
      const target = find(parseId(req.params));
      assertCanManage(meOf(req), target);
      execute(db, "DELETE FROM members WHERE id = ?", [target.id]);
      audit(req, target, "delete", `${target.loginId} 계정 삭제${target.employeeName ? ` (${target.employeeName})` : ""}`);
    });
    return reply.status(204).send();
  });

  // 관리자 권한 주기·빼기: admin 만
  app.put("/members/:id/admin", async (req) => {
    const { isAdmin } = parseInput(memberAdminInput, req.body);
    if (!meOf(req).isSuper) throw new ApiError(403, "관리자 권한은 admin만 주고 뺄 수 있습니다.");
    return transaction(db, () => {
      const target = find(parseId(req.params));
      if (target.isSuper) throw new ApiError(403, "admin 계정의 관리자 권한은 뺄 수 없습니다.");
      if (target.isAdmin === isAdmin) return target;
      execute(db, "UPDATE members SET is_admin = ?, updated_at = ? WHERE id = ?", [isAdmin ? 1 : 0, ctx.now(), target.id]);
      const after = find(target.id);
      audit(req, after, "update", `${target.loginId} 관리자 권한 ${isAdmin ? "주기" : "빼기"}`);
      return after;
    });
  });
}
