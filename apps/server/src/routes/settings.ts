import { FOOTER_ALIGN_LABEL, footerImageInput, settingsInput, type FooterImage } from "@leave-flow/shared";
import type { FastifyInstance } from "fastify";
import type { AppContext } from "../context.ts";
import { transaction } from "../db/index.ts";
import { clientIp, parseInput } from "../lib/http.ts";
import { writeAudit } from "../services/audit.ts";
import { getFooterImage, getSettings, saveFooterImage, saveSettings } from "../services/settings.ts";

export function registerSettingsRoutes(app: FastifyInstance, ctx: AppContext): void {
  const { db } = ctx;

  app.get("/settings", async () => getSettings(db));

  app.put("/settings", async (req) => {
    const input = parseInput(settingsInput, req.body);
    return transaction(db, () => {
      const before = getSettings(db);
      saveSettings(db, input);
      const after = getSettings(db);
      writeAudit(
        db,
        clientIp(req),
        {
          entity: "settings",
          action: "update",
          summary: `설정 변경: 근무시간 기본값 ${input.defaultWorkStart}~${input.defaultWorkEnd}`,
          before,
          after,
        },
        ctx.now(),
      );
      return after;
    });
  });

  app.get("/settings/footer-image", async (): Promise<FooterImage> => getFooterImage(db));

  app.put("/settings/footer-image", async (req): Promise<FooterImage> => {
    const input = parseInput(footerImageInput, req.body);
    // 이미지 내용은 커서 변경 이력에 넣지 않음
    const auditOf = (f: FooterImage) => ({ ...f, image: f.image ? "지정한 이미지" : "기본 이미지" });
    return transaction(db, () => {
      const before = auditOf(getFooterImage(db));
      saveFooterImage(db, input);
      const after = auditOf(input);
      writeAudit(
        db,
        clientIp(req),
        {
          entity: "settings",
          action: "update",
          summary: `설정 변경: 푸터 이미지 (${after.image}, 높이 ${after.heightMm}mm, ${FOOTER_ALIGN_LABEL[after.align]})`,
          before,
          after,
        },
        ctx.now(),
      );
      return input;
    });
  });
}
