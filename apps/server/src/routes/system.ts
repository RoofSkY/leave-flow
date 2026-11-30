import { randomUUID } from "node:crypto";
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { backupScheduleInput, nasBackupDirInput, type SystemInfo } from "@leave-flow/shared";
import { saveConfigValue, saveConfigValues } from "../config.ts";
import type { AppContext } from "../context.ts";
import { transaction } from "../db/index.ts";
import { badRequest } from "../lib/errors.ts";
import { clientIp, parseInput, queryInt } from "../lib/http.ts";
import { writeAudit } from "../services/audit.ts";
import { checkWritableDir, createBackup, listBackups, prepareRestore, prepareUploadRestore } from "../services/backup.ts";
import { buildLedgerWorkbook } from "../services/excelExport.ts";
import { SYSTEM_KEYS, getValue, setValue } from "../services/settings.ts";
import {
  applyUpdate,
  checkForUpdate,
  readLauncherState,
  recordUpdateOutcome,
} from "../services/updater.ts";

/** 백업 복구 종료 코드 (launcher 가 그냥 재시작) */
const EXIT_RESTORE = 76;

/** 화면에서 고른 DB 파일로 복구: 파일 내용을 그대로(application/octet-stream) 받는 경로와 최대 크기 */
export const UPLOAD_RESTORE_PATH = "/api/backups/upload";
const UPLOAD_LIMIT_BYTES = 500 * 1024 * 1024;

const restoreInput = z.object({
  name: z.string({ error: "복구할 백업을 선택하세요." }).min(1, "복구할 백업을 선택하세요.").max(200),
  location: z.enum(["local", "nas"], { error: "백업 위치가 올바르지 않습니다." }),
});

/**
 * 시스템: 버전·업데이트, 백업·복구, 휴가원 관리대장 엑셀. docs/api.md 참고.
 * requestExit(code): 서버를 종료시켜 launcher 가 재시작하게 함 (업데이트 적용 = 75, 백업 복구 = 76)
 */
export function registerSystemRoutes(
  app: FastifyInstance,
  ctx: AppContext,
  requestExit: (code: number) => void,
): void {
  const bootId = randomUUID();

  app.get("/system/info", async (): Promise<SystemInfo> => {
    recordUpdateOutcome(ctx);
    const { db, config } = ctx;
    const state = readLauncherState(config.homeDir);
    return {
      version: ctx.version,
      updateRepo: config.updateRepo,
      autoUpdate: config.autoUpdate && ctx.version !== "dev" && !!config.updateRepo,
      lastUpdateCheckAt: getValue<string | null>(db, SYSTEM_KEYS.lastUpdateCheckAt, null),
      lastUpdatedAt: getValue<string | null>(db, SYSTEM_KEYS.lastUpdatedAt, null),
      latestVersion: getValue<string | null>(db, SYSTEM_KEYS.latestVersion, null),
      lastBackupAt: getValue<string | null>(db, SYSTEM_KEYS.lastBackupAt, null),
      lastBackupError: getValue<string | null>(db, SYSTEM_KEYS.lastBackupError, null),
      nasBackupDir: config.nasBackupDir,
      bootId,
      backupDir: config.backupDir,
      backupSchedule: config.backupSchedule,
      updateFailure: state?.lastUpdateError ?? null,
    };
  });

  app.post("/system/update/check", async () => checkForUpdate(ctx));

  app.post("/system/update/apply", async (req) => {
    const message = await applyUpdate(ctx, requestExit, { ip: clientIp(req) });
    return { message };
  });

  // 설정 화면에서 NAS 백업 폴더 지정: 써 볼 수 있는지 확인한 뒤 config.json 에 저장, 재시작 없이 바로 적용
  app.put("/system/nas-backup-dir", async (req) => {
    const input = parseInput(nasBackupDirInput, req.body);
    const dir = input.nasBackupDir || null;
    if (dir) {
      const error = await checkWritableDir(dir);
      if (error) {
        throw badRequest(`NAS 백업 폴더에 쓸 수 없습니다: ${error} (주소, 공유폴더 쓰기 권한, 서버 PC에 로그인한 Windows 계정을 확인하세요)`);
      }
    }
    const before = ctx.config.nasBackupDir;
    saveConfigValue(ctx.config.homeDir, "nasBackupDir", dir);
    ctx.config.nasBackupDir = dir;
    transaction(ctx.db, () => {
      // 이전 폴더의 복사 실패 기록은 더 이상 맞지 않음
      setValue(ctx.db, SYSTEM_KEYS.lastBackupError, null);
      writeAudit(
        ctx.db,
        clientIp(req),
        {
          entity: "settings",
          action: "update",
          summary: dir ? `설정 변경: NAS 백업 폴더 ${dir}` : "설정 변경: NAS 백업 끔",
          before: { nasBackupDir: before },
          after: { nasBackupDir: dir },
        },
        ctx.now(),
      );
    });
    return { nasBackupDir: dir };
  });

  // 설정 화면에서 자동 백업 방식·보관 일수 지정: config.json 에 저장, 재시작 없이 다음 확인(1분 안)부터 적용
  app.put("/system/backup-schedule", async (req) => {
    const schedule = parseInput(backupScheduleInput, req.body);
    const before = ctx.config.backupSchedule;
    saveConfigValues(ctx.config.homeDir, {
      backupOnStart: schedule.onStart,
      backupIntervalHours: schedule.intervalHours,
      backupTimes: schedule.times,
      // 예전 설정 키는 지움 (backupTimes 가 대신함)
      backupTime: undefined,
      backupKeepDays: schedule.keepDays,
    });
    ctx.config.backupSchedule = schedule;
    transaction(ctx.db, () =>
      writeAudit(
        ctx.db,
        clientIp(req),
        { entity: "settings", action: "update", summary: "설정 변경: 자동 백업", before, after: schedule },
        ctx.now(),
      ),
    );
    return schedule;
  });

  app.get("/backups", async () => listBackups(ctx.config));

  app.post("/backups", async (req, reply) => {
    const file = await createBackup(ctx, "manual", { ip: clientIp(req) });
    return reply.status(201).send(file);
  });

  app.post("/backups/restore", async (req) => {
    const input = parseInput(restoreInput, req.body);
    await prepareRestore(ctx, input.name, input.location, clientIp(req));
    requestExit(EXIT_RESTORE);
    return { message: "백업으로 복구합니다. 서버가 잠시 재시작됩니다." };
  });

  // 화면에서 고른 DB 파일로 복구. 본문 = 파일 내용, ?name= 원래 파일 이름 (변경 이력용)
  app.register(async (scope) => {
    scope.addContentTypeParser(
      "application/octet-stream",
      { parseAs: "buffer", bodyLimit: UPLOAD_LIMIT_BYTES },
      (_req, body, done) => done(null, body),
    );
    scope.post("/backups/upload", { bodyLimit: UPLOAD_LIMIT_BYTES }, async (req) => {
      if (!Buffer.isBuffer(req.body)) throw badRequest("DB 파일을 선택하세요.");
      const name = (req.query as { name?: unknown }).name;
      await prepareUploadRestore(ctx, req.body, typeof name === "string" ? name : "", clientIp(req));
      requestExit(EXIT_RESTORE);
      return { message: "DB 파일로 복구합니다. 서버가 잠시 재시작됩니다." };
    });
  });

  // 휴가원 관리대장 엑셀: GET /api/export.xlsx?year= (없으면 올해)
  app.get("/export.xlsx", async (req, reply) => {
    const year = queryInt(req.query, "year") ?? Number(ctx.today().slice(0, 4));
    if (year < 2000 || year > 2100) throw badRequest("연도 값이 올바르지 않습니다.");
    const buffer = await buildLedgerWorkbook(ctx.db, year, ctx.today());
    const filename = `${year} 휴가원 관리대장.xlsx`;
    return reply
      .header("Content-Type", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet")
      .header(
        "Content-Disposition",
        `attachment; filename="leave-flow-${year}.xlsx"; filename*=UTF-8''${encodeURIComponent(filename)}`,
      )
      .header("Cache-Control", "no-store")
      .send(buffer);
  });
}
