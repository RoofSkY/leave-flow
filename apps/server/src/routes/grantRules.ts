import { autoGrantSeenInput, grantModeInput, ruleGrantInput, ruleGrantSkipInput, type GrantRuleStatus } from "@leave-flow/shared";
import type { FastifyInstance } from "fastify";
import type { AppContext } from "../context.ts";
import { transaction } from "../db/index.ts";
import { clientIp, parseInput } from "../lib/http.ts";
import { writeAudit } from "../services/audit.ts";
import { grantByRule, grantRuleStatus, markGrantsSeen, runAutoGrants, skipByRule } from "../services/grantRules.ts";
import { getAutoGrant, saveAutoGrant } from "../services/settings.ts";

const modeText = (auto: boolean) => (auto ? "자동으로 부여" : "확인하고 부여");

/** 부여 규칙에 따른 부여 (규칙 자체는 휴가 종류에 저장). 바꾸는 API 는 모두 바뀐 상태를 돌려줌 */
export function registerGrantRuleRoutes(app: FastifyInstance, ctx: AppContext): void {
  const { db } = ctx;

  app.get("/grant-rules", async (): Promise<GrantRuleStatus> => grantRuleStatus(ctx));

  // 부여 방식. 자동으로 바꾸면 오늘까지의 부여를 바로 함
  app.put("/grant-rules/mode", async (req): Promise<GrantRuleStatus> => {
    const { auto } = parseInput(grantModeInput, req.body);
    transaction(db, () => {
      const before = getAutoGrant(db);
      if (auto === before) return;
      saveAutoGrant(db, auto);
      writeAudit(
        db,
        clientIp(req),
        {
          entity: "settings",
          action: "update",
          summary: `설정 변경: 부여 규칙의 부여 방식 ${modeText(before)} → ${modeText(auto)}`,
        },
        ctx.now(),
      );
      runAutoGrants(ctx, clientIp(req));
    });
    return grantRuleStatus(ctx);
  });

  app.post("/grant-rules/grant", async (req): Promise<GrantRuleStatus> => {
    grantByRule(ctx, clientIp(req), parseInput(ruleGrantInput, req.body));
    return grantRuleStatus(ctx);
  });

  app.post("/grant-rules/skip", async (req): Promise<GrantRuleStatus> => {
    skipByRule(ctx, clientIp(req), parseInput(ruleGrantSkipInput, req.body));
    return grantRuleStatus(ctx);
  });

  app.post("/grant-rules/seen", async (req): Promise<GrantRuleStatus> => {
    markGrantsSeen(db, parseInput(autoGrantSeenInput, req.body).grantIds);
    return grantRuleStatus(ctx);
  });
}
