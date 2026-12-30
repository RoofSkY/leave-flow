// API 접근 권한: 경로마다 공개 / 로그인 / 관리자. 표에 없는 API를 만들면 서버가 시작하지 않음 (빠뜨림 방지)
import type { Me } from "@leave-flow/shared";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import type { AppContext } from "../context.ts";
import { auditActor } from "../services/audit.ts";
import { SESSION_COOKIE, sessionMember } from "../services/auth.ts";
import { ApiError } from "./errors.ts";

declare module "fastify" {
  interface FastifyRequest {
    /** 로그인한 계정 (공개 API에서는 없을 수 있음) */
    member: Me | null;
  }
  interface FastifyContextConfig {
    access?: Access;
    /** "METHOD /경로" (/api 뺌) */
    accessKey?: string;
  }
}

type Access = "public" | "member" | "admin";

const RULES: Record<string, Access> = {
  "GET /health": "public",

  // 로그인
  "GET /auth/state": "public",
  "POST /auth/login": "public",
  "POST /auth/logout": "public",
  "PUT /auth/account": "member",
  "GET /auth/filters": "member",
  "PUT /auth/filters/:screen": "member",

  // 회원 관리 (관리자 계정에 대한 작업은 admin 만: 라우트에서 검사)
  "GET /members": "admin",
  "POST /members": "admin",
  "PUT /members/:id/login-id": "admin",
  "POST /members/:id/reset-password": "admin",
  "POST /members/:id/delete": "admin",
  "PUT /members/:id/admin": "admin",

  // 보기: 모두
  "GET /absences": "member",
  "GET /balances": "member",
  "GET /balances/ledger": "member",
  "GET /calendar/events": "member",
  "GET /categories": "member",
  "GET /departments": "member",
  "GET /employees": "member",
  "GET /holidays": "member",
  "GET /leave-types": "member",
  // 본인 알림
  "GET /notices": "member",
  "GET /settings": "member",
  "GET /usage": "member",
  // 일반 계정은 문서 하나의 기록(휴가원·시간외근무 상세 창)만: 라우트에서 검사
  "GET /audit-logs": "member",

  // 휴가원: 일반 계정은 본인 것만 작성·수정·취소·복구 (라우트에서 검사), 출력은 모두, 영구 삭제는 관리자
  "GET /leave-requests": "member",
  "GET /leave-requests/:id": "member",
  "GET /leave-requests/:id/print-data": "member",
  "POST /leave-requests/preview": "member",
  "POST /leave-requests": "member",
  "PUT /leave-requests/:id": "member",
  "PUT /leave-requests/:id/applied-on": "member",
  "POST /leave-requests/:id/cancel": "member",
  "POST /leave-requests/:id/restore": "member",
  "POST /leave-requests/:id/print": "member",
  "POST /leave-requests/:id/clear-notice": "member",
  "POST /leave-requests/clear-unprinted": "member",
  "POST /leave-requests/:id/delete": "admin",

  // 시간외근무 신청서: 모두
  "GET /overtime": "member",
  "GET /overtime/:id/print-data": "member",
  "POST /overtime": "member",
  "PUT /overtime/:id": "member",
  "PUT /overtime/:id/submitted-on": "member",
  "POST /overtime/:id/cancel": "member",
  "POST /overtime/:id/restore": "member",
  "POST /overtime/:id/print": "member",
  "POST /overtime/:id/clear-notice": "member",
  "POST /overtime/clear-unprinted": "member",

  // 모든 직원의 알림: 관리자
  "GET /notices/all": "admin",

  // 관리 화면: 관리자
  "GET /approval-roles": "admin",
  "POST /approval-roles": "admin",
  "PUT /approval-roles/:id": "admin",
  "DELETE /approval-roles/:id": "admin",
  "PUT /approval-roles/order": "admin",
  "POST /categories": "admin",
  "PUT /categories/:id": "admin",
  "DELETE /categories/:id": "admin",
  "PUT /categories/order": "admin",
  "POST /departments": "admin",
  "PUT /departments/:id": "admin",
  "DELETE /departments/:id": "admin",
  "PUT /departments/order": "admin",
  "POST /employees": "admin",
  "PUT /employees/:id": "admin",
  "POST /employees/:id/activate": "admin",
  "POST /employees/:id/deactivate": "admin",
  "POST /employees/:id/delete": "admin",
  "GET /employees/:id/delete-check": "admin",
  "GET /grants": "admin",
  "PUT /grants/:id": "admin",
  "DELETE /grants/:id": "admin",
  "POST /grants/bulk": "admin",
  "GET /grant-rules": "admin",
  "PUT /grant-rules/mode": "admin",
  "POST /grant-rules/grant": "admin",
  "POST /grant-rules/skip": "admin",
  "POST /grant-rules/seen": "admin",
  "POST /holidays": "admin",
  "DELETE /holidays/:id": "admin",
  "POST /holidays/:id/restore": "admin",
  "POST /leave-types": "admin",
  "PUT /leave-types/:id": "admin",
  "POST /leave-types/:id/rule-preview": "admin",
  "POST /leave-types/:id/activate": "admin",
  "POST /leave-types/:id/deactivate": "admin",
  "POST /leave-types/:id/delete": "admin",
  "GET /leave-types/:id/delete-check": "admin",
  "PUT /leave-types/order": "admin",
  "GET /opening-balances": "admin",
  "PUT /opening-balances": "admin",
  "DELETE /opening-balances/:id": "admin",
  "PUT /settings": "admin",
  "GET /settings/footer-image": "admin",
  "PUT /settings/footer-image": "admin",
  "GET /export.xlsx": "admin",
  "GET /backups": "admin",
  "POST /backups": "admin",
  "POST /backups/restore": "admin",
  "POST /backups/upload": "admin",
  "GET /system/info": "admin",
  "PUT /system/backup-schedule": "admin",
  "PUT /system/nas-backup-dir": "admin",
  "POST /system/update/check": "admin",
  "POST /system/update/apply": "admin",
};

/** 비밀번호를 바꿔야 하는 계정도 부를 수 있는 API */
const BEFORE_PASSWORD_CHANGE = new Set(["GET /auth/state", "PUT /auth/account", "POST /auth/logout"]);

/** 요청의 쿠키 값 */
export function readCookie(req: FastifyRequest, name: string): string | undefined {
  const header = req.headers.cookie;
  if (!header) return undefined;
  for (const part of header.split(";")) {
    const eq = part.indexOf("=");
    if (eq > 0 && part.slice(0, eq).trim() === name) {
      try {
        return decodeURIComponent(part.slice(eq + 1).trim());
      } catch {
        return undefined;
      }
    }
  }
  return undefined;
}

/** 쿠키 저장 (maxAgeSeconds 없으면 브라우저를 닫을 때 지워짐, 0 이면 바로 지움) */
export function setCookie(reply: FastifyReply, name: string, value: string, maxAgeSeconds?: number): void {
  const parts = [`${name}=${encodeURIComponent(value)}`, "Path=/", "HttpOnly", "SameSite=Lax"];
  if (maxAgeSeconds !== undefined) parts.push(`Max-Age=${maxAgeSeconds}`);
  const prev = reply.getHeader("set-cookie");
  const list = prev === undefined ? [] : Array.isArray(prev) ? prev.map(String) : [String(prev)];
  reply.header("set-cookie", [...list, parts.join("; ")]);
}

/**
 * /api 플러그인 안에서 라우트를 등록하기 전에 부를 것.
 * - 라우트마다 권한을 config 에 넣고 (표에 없으면 시작 오류)
 * - 요청마다 세션 쿠키로 계정을 찾아 권한 검사
 * - 처리 중 변경 이력에 그 계정이 남도록 auditActor 로 감쌈
 */
export function installAccessControl(api: FastifyInstance, ctx: AppContext): void {
  api.decorateRequest("member", null);

  api.addHook("onRoute", (route) => {
    const path = route.url.replace(/^\/api(?=\/)/, "");
    const methods = (Array.isArray(route.method) ? route.method : [route.method]).map((m) => m.toUpperCase());
    // GET 라우트에 자동으로 붙는 HEAD 는 GET 규칙
    const key = `${methods.includes("HEAD") && methods.length === 1 ? "GET" : methods[0]} ${path}`;
    const access = RULES[key];
    if (!access) throw new Error(`접근 권한 규칙이 없는 API입니다: ${key} (lib/access.ts)`);
    route.config = { ...(route.config ?? {}), access, accessKey: key };
    const handler = route.handler;
    route.handler = function (this: FastifyInstance, req, reply) {
      const actor = req.member ? { memberId: req.member.id, loginId: req.member.loginId } : null;
      return auditActor.run(actor, () => handler.call(this, req, reply));
    };
  });

  api.addHook("onRequest", async (req, reply) => {
    const token = readCookie(req, SESSION_COOKIE);
    req.member = token ? sessionMember(ctx.db, token, ctx.now()) : null;
    const { access, accessKey } = req.routeOptions.config;
    if (access === undefined || access === "public") return;
    if (!req.member) return reply.status(401).send({ error: "로그인이 필요합니다. 다시 로그인하세요." });
    if (req.member.mustChangePassword && !BEFORE_PASSWORD_CHANGE.has(accessKey ?? "")) {
      return reply.status(403).send({ error: "새 비밀번호를 먼저 정하세요." });
    }
    if (access === "admin" && !req.member.isAdmin) {
      return reply.status(403).send({ error: "관리자만 할 수 있습니다." });
    }
  });
}

/** 로그인한 계정 (권한 검사를 지난 라우트에서만 부를 것) */
export function meOf(req: FastifyRequest): Me {
  if (!req.member) throw new ApiError(401, "로그인이 필요합니다. 다시 로그인하세요.");
  return req.member;
}

/** 일반 계정은 본인 휴가원만 작성·수정·취소·복구 (출력은 모두) */
export function assertOwnLeave(req: FastifyRequest, employeeId: number): void {
  const me = meOf(req);
  if (!me.isAdmin && me.employeeId !== employeeId) {
    throw new ApiError(403, "본인 휴가원만 작성·수정·취소할 수 있습니다.");
  }
}
