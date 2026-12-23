import {
  accountChangeInput,
  filterScreenSchema,
  loginInput,
  savedFilterInput,
  type AuthState,
  type SavedFilters,
} from "@leave-flow/shared";
import type { FastifyInstance } from "fastify";
import type { AppContext } from "../context.ts";
import { execute, queryOne, transaction } from "../db/index.ts";
import { meOf, readCookie, setCookie } from "../lib/access.ts";
import { ApiError, badRequest } from "../lib/errors.ts";
import { clientIp, parseInput } from "../lib/http.ts";
import { writeAudit } from "../services/audit.ts";
import {
  FailLimiter,
  MEMBER_WITH_EMPLOYEE_SQL,
  REMEMBER_DAYS,
  SESSION_COOKIE,
  assertLoginIdAvailable,
  createSession,
  deleteMemberSessions,
  deleteSession,
  hashPassword,
  loginBlockedReason,
  meFromRow,
  verifyPassword,
} from "../services/auth.ts";

const REMEMBER_SECONDS = REMEMBER_DAYS * 24 * 60 * 60;

const LOCKED_MESSAGE = "5번 틀려서 1분 동안 입력할 수 없습니다. 잠시 후 다시 시도하세요.";

export function registerAuthRoutes(app: FastifyInstance, ctx: AppContext): void {
  const { db } = ctx;
  const limiter = new FailLimiter();

  app.get("/auth/state", async (req) => ({ me: req.member }) satisfies AuthState);

  app.post("/auth/login", async (req, reply) => {
    const key = `login:${clientIp(req)}`;
    if (limiter.locked(key)) throw new ApiError(429, LOCKED_MESSAGE);
    const input = parseInput(loginInput, req.body);
    const row = queryOne(db, `${MEMBER_WITH_EMPLOYEE_SQL} WHERE m.login_id = ?`, [input.loginId]);
    if (!row || !verifyPassword(input.password, String(row.password_hash))) {
      limiter.fail(key);
      throw badRequest("아이디 또는 비밀번호가 맞지 않습니다.");
    }
    limiter.reset(key);
    const blocked = loginBlockedReason(row);
    if (blocked) throw new ApiError(403, blocked);

    const old = readCookie(req, SESSION_COOKIE);
    if (old) deleteSession(db, old);
    const token = createSession(db, Number(row.id), ctx.now(), input.remember);
    setCookie(reply, SESSION_COOKIE, token, input.remember ? REMEMBER_SECONDS : undefined);
    return { me: meFromRow(row) } satisfies AuthState;
  });

  app.post("/auth/logout", async (req, reply) => {
    const token = readCookie(req, SESSION_COOKIE);
    if (token) deleteSession(db, token);
    setCookie(reply, SESSION_COOKIE, "", 0);
    return { me: null } satisfies AuthState;
  });

  // 본인 계정 설정: 지금 비밀번호를 확인하고 아이디·비밀번호를 바꿈 (비밀번호를 바꿔야 하는 계정도).
  // 지금 비밀번호를 5번 틀리면 1분 동안 막음 (계정 기준: 로그인해 둔 채 비운 자리에서 맞혀 보지 못하게).
  // 비밀번호를 바꾸면 다른 PC에서 로그인한 것은 끊음
  app.put("/auth/account", async (req) => {
    const me = meOf(req);
    const key = `account:${me.id}`;
    if (limiter.locked(key)) throw new ApiError(429, LOCKED_MESSAGE);
    const input = parseInput(accountChangeInput, req.body);
    const hash = input.newPassword ? hashPassword(input.newPassword) : null;
    return transaction(db, () => {
      const row = queryOne<{ password_hash: string }>(db, "SELECT password_hash FROM members WHERE id = ?", [me.id]);
      if (!row || !verifyPassword(input.currentPassword, row.password_hash)) {
        limiter.fail(key);
        throw badRequest("지금 비밀번호가 맞지 않습니다.");
      }
      limiter.reset(key);
      if (me.mustChangePassword && !hash) throw badRequest("새 비밀번호를 정하세요.");
      if (hash && input.newPassword === input.currentPassword) throw badRequest("지금과 다른 비밀번호로 정하세요.");
      const now = ctx.now();
      if (input.loginId !== undefined && input.loginId !== me.loginId) {
        assertLoginIdAvailable(db, input.loginId, me);
        execute(db, "UPDATE members SET login_id = ?, updated_at = ? WHERE id = ?", [input.loginId, now, me.id]);
        writeAudit(
          db,
          clientIp(req),
          {
            entity: "member",
            entityId: me.id,
            employeeId: me.employeeId,
            action: "update",
            summary: `아이디 변경: ${me.loginId} → ${input.loginId}${me.employeeId ? ` (${me.name})` : ""}`,
          },
          now,
        );
      }
      if (hash) {
        execute(db, "UPDATE members SET password_hash = ?, must_change_password = 0, updated_at = ? WHERE id = ?", [
          hash,
          now,
          me.id,
        ]);
        deleteMemberSessions(db, me.id, readCookie(req, SESSION_COOKIE));
      }
      return { me: meFromRow(queryOne(db, `${MEMBER_WITH_EMPLOYEE_SQL} WHERE m.id = ?`, [me.id])!) } satisfies AuthState;
    });
  });

  // 계정마다 기억하는 화면별 필터 (어느 PC에서 로그인해도 같음). 변경 이력에는 남기지 않음
  app.get("/auth/filters", async (req) => {
    const row = queryOne<{ filters: string }>(db, "SELECT filters FROM members WHERE id = ?", [meOf(req).id]);
    return JSON.parse(row?.filters ?? "{}") as SavedFilters;
  });

  // 한 화면의 필터만 바꿈 (다른 화면에서 동시에 저장해도 서로 덮지 않게)
  app.put("/auth/filters/:screen", async (req, reply) => {
    const screen = parseInput(filterScreenSchema, (req.params as { screen?: string }).screen);
    const value = parseInput(savedFilterInput, req.body);
    execute(db, "UPDATE members SET filters = json_set(filters, ?, json(?)) WHERE id = ?", [
      `$.${screen}`,
      JSON.stringify(value),
      meOf(req).id,
    ]);
    return reply.status(204).send();
  });
}
