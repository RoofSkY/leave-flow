import type { FastifyInstance } from "fastify";
import type { AppContext } from "../context.ts";
import { badRequest, notFound } from "../lib/errors.ts";
import { dateQuery, queryInt } from "../lib/http.ts";
import { getEmployeeBalances } from "../services/balances.ts";
import { getEmployeeLedger } from "../services/ledger.ts";
import { getEmployee } from "../services/queries.ts";

export function registerBalanceRoutes(app: FastifyInstance, ctx: AppContext): void {
  // GET /api/balances?employeeId=&year=  → BalanceRow[] (활성 휴가 종류, 표시 순서)
  // date 를 주면 그 날짜에 낸 휴가원의 잔여 = 휴가원 작성의 숨김 판단 (제출일 기준: 그 해, 그날까지 받은 부여·그날까지 낸 휴가원,
  // 부여 후 기간·정한 날짜 소멸은 그날 쓸 수 있는 양). requestId = 수정 중인 휴가원 (그 휴가원은 빼고, 같은 날 뒤에 낸 것도 뺌)
  app.get("/balances", async (req) => {
    const employeeId = queryInt(req.query, "employeeId");
    if (!employeeId) throw badRequest("employeeId가 필요합니다.");
    if (!getEmployee(ctx.db, employeeId)) throw notFound("직원을 찾을 수 없습니다.");
    const date = dateQuery(req.query, "date");
    if (date) {
      const requestId = queryInt(req.query, "requestId") ?? null;
      return getEmployeeBalances(ctx.db, employeeId, Number(date.slice(0, 4)), {
        date,
        submittedUpTo: { appliedOn: date, id: requestId },
        excludeRequestId: requestId,
        today: ctx.today(),
      });
    }
    const year = queryInt(req.query, "year") ?? Number(ctx.today().slice(0, 4));
    return getEmployeeBalances(ctx.db, employeeId, year, { today: ctx.today() });
  });

  // GET /api/balances/ledger?employeeId=&year= → EmployeeLedger (그 해 부여·기존 잔여·휴가원 사용을 날짜순, 종류마다 잔여 누계)
  app.get("/balances/ledger", async (req) => {
    const employeeId = queryInt(req.query, "employeeId");
    if (!employeeId) throw badRequest("employeeId가 필요합니다.");
    const employee = getEmployee(ctx.db, employeeId);
    if (!employee) throw notFound("직원을 찾을 수 없습니다.");
    const year = queryInt(req.query, "year") ?? Number(ctx.today().slice(0, 4));
    if (year < 2000 || year > 2100) throw badRequest("연도 값이 올바르지 않습니다.");
    return getEmployeeLedger(ctx.db, employee, year, ctx.today());
  });
}
