import type { FastifyInstance } from "fastify";
import { addDays, type AuditAction, type AuditEntity, type AuditLogPage } from "@leave-flow/shared";
import type { AppContext } from "../context.ts";
import { queryAll, queryOne, type Params } from "../db/index.ts";
import { meOf } from "../lib/access.ts";
import { ApiError, badRequest } from "../lib/errors.ts";
import { dateQuery, queryInt, queryStr } from "../lib/http.ts";
import { auditFromRow } from "../services/queries.ts";

const MAX_PAGE_SIZE = 200;
const DEFAULT_PAGE_SIZE = 50;

// 필터 값 검사용 (타입에 새 값이 생기면 여기서 컴파일 오류가 나도록 Record 로 둠)
const ENTITIES: Record<AuditEntity, true> = {
  leave_request: true,
  overtime_request: true,
  employee: true,
  leave_type: true,
  leave_grant: true,
  opening_balance: true,
  holiday: true,
  department: true,
  category: true,
  approval_role: true,
  settings: true,
  system: true,
  member: true,
};
const ACTIONS: Record<AuditAction, true> = {
  create: true,
  update: true,
  cancel: true,
  restore: true,
  activate: true,
  deactivate: true,
  delete: true,
  print: true,
  clear_notice: true,
  skip_grant: true,
  accrue: true,
  recalculate: true,
  backup: true,
  restore_backup: true,
  update_app: true,
};

export function registerAuditLogRoutes(app: FastifyInstance, ctx: AppContext): void {
  // GET /api/audit-logs?from=&to=&entity=&entityId=&employeeId=&action=&page=1&pageSize=50 → AuditLogPage (최근순)
  // entityId: 문서 하나의 기록 (휴가원 상세 창). entity 와 함께 줌. 휴가원은 그 번호의 마지막 영구 삭제 뒤 기록만
  app.get("/audit-logs", async (req): Promise<AuditLogPage> => {
    const from = dateQuery(req.query, "from");
    const to = dateQuery(req.query, "to");
    const entity = queryStr(req.query, "entity");
    const entityId = queryInt(req.query, "entityId");
    const action = queryStr(req.query, "action");
    const employeeId = queryInt(req.query, "employeeId");
    if (entity !== undefined && !Object.hasOwn(ENTITIES, entity)) throw badRequest("대상 종류 값이 올바르지 않습니다.");
    if (entityId !== undefined && entity === undefined) throw badRequest("entityId는 entity와 함께 주세요.");
    // 일반 계정은 휴가원·시간외근무 신청서 하나의 기록(상세 창)만
    const oneDoc = entityId !== undefined && (entity === "leave_request" || entity === "overtime_request");
    if (!oneDoc && !meOf(req).isAdmin) throw new ApiError(403, "관리자만 할 수 있습니다.");
    if (action !== undefined && !Object.hasOwn(ACTIONS, action)) throw badRequest("작업 종류 값이 올바르지 않습니다.");
    const page = Math.max(1, queryInt(req.query, "page") ?? 1);
    const pageSize = Math.min(MAX_PAGE_SIZE, Math.max(1, queryInt(req.query, "pageSize") ?? DEFAULT_PAGE_SIZE));

    const where: string[] = [];
    const params: Record<string, string | number> = {};
    // at = "YYYY-MM-DD HH:MM:SS" → 날짜 문자열과 사전순 비교
    if (from) {
      where.push("at >= :from");
      params.from = from;
    }
    if (to) {
      where.push("at < :toNext");
      params.toNext = addDays(to, 1);
    }
    if (entity) {
      where.push("entity = :entity");
      params.entity = entity;
    }
    if (entityId !== undefined) {
      where.push("entity_id = :entityId");
      params.entityId = entityId;
      // 휴가원: 영구 삭제한 번호를 새 휴가원이 다시 받을 수 있음 (id 가 AUTOINCREMENT 아님) → 마지막 영구 삭제 뒤 기록만
      if (entity === "leave_request") {
        where.push(`id > COALESCE((SELECT MAX(id) FROM audit_logs
          WHERE entity = 'leave_request' AND entity_id = :entityId AND action = 'delete'), 0)`);
      }
    }
    if (action) {
      where.push("action = :action");
      params.action = action;
    }
    if (employeeId !== undefined) {
      // 시간외근무 신청서는 대상이 여러 명이면 employee_id 가 NULL → 대상으로도 찾는다.
      //  - 현재 대상: 그 신청서의 기록 전체 (새로 들어온 직원도 이전 기록이 보임)
      //  - after.targets: 기록 당시 대상 ({ targets: [{ employeeId, ... }] })
      //  - before.targets: 수정으로 대상에서 빠진 직원의 그 수정 기록
      where.push(`(employee_id = :employeeId OR (entity = 'overtime_request' AND (
        entity_id IN (SELECT overtime_request_id FROM overtime_targets WHERE employee_id = :employeeId)
        OR EXISTS (SELECT 1 FROM json_each(audit_logs.after_json, '$.targets') j WHERE json_extract(j.value, '$.employeeId') = :employeeId)
        OR EXISTS (SELECT 1 FROM json_each(audit_logs.before_json, '$.targets') j WHERE json_extract(j.value, '$.employeeId') = :employeeId))))`);
      params.employeeId = employeeId;
    }
    const whereSql = where.length ? `WHERE ${where.join(" AND ")}` : "";
    const total = Number(
      queryOne<{ n: number }>(ctx.db, `SELECT COUNT(*) AS n FROM audit_logs ${whereSql}`, params as Params)?.n ?? 0,
    );
    const rows = queryAll(
      ctx.db,
      `SELECT * FROM audit_logs ${whereSql} ORDER BY at DESC, id DESC LIMIT :limit OFFSET :offset`,
      { ...params, limit: pageSize, offset: (page - 1) * pageSize },
    ).map(auditFromRow);
    return { rows, total };
  });
}
