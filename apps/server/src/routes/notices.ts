import type { MyNotices, Notices } from "@leave-flow/shared";
import type { FastifyInstance } from "fastify";
import type { AppContext } from "../context.ts";
import { meOf } from "../lib/access.ts";
import { countUnseenGrants, dueGrants } from "../services/grantRules.ts";
import { listNotices } from "../services/notices.ts";
import { getEmployee, listEmployees } from "../services/queries.ts";
import { SYSTEM_KEYS, getValue } from "../services/settings.ts";

export function registerNoticeRoutes(app: FastifyInstance, ctx: AppContext): void {
  const { db } = ctx;

  // GET /api/notices → MyNotices (직원과 연결되지 않은 계정은 백업 오류와 부여 규칙의 할 일만)
  app.get("/notices", async (req): Promise<MyNotices> => {
    const me = meOf(req);
    const employee = me.employeeId === null ? null : getEmployee(db, me.employeeId);
    return {
      ...listNotices(db, employee ? [employee] : [], ctx.today()),
      backupError: me.isAdmin ? getValue<string | null>(db, SYSTEM_KEYS.lastBackupError, null) : null,
      dueGrants: me.isAdmin ? dueGrants(db, ctx.today()).length : 0,
      unseenGrants: me.isAdmin ? countUnseenGrants(db) : 0,
    };
  });

  // GET /api/notices/all → Notices (모든 활성 직원)
  app.get("/notices/all", async (): Promise<Notices> => listNotices(db, listEmployees(db), ctx.today()));
}
