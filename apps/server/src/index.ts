import { existsSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { localTimestamp } from "@leave-flow/shared";
import { buildApp } from "./app.ts";
import { loadConfig } from "./config.ts";
import { createContext } from "./context.ts";
import { openDatabase } from "./db/index.ts";
import { resetSuperAccount } from "./services/auth.ts";
import { applyPendingRestore, startBackupScheduler } from "./services/backup.ts";
import { importGoogleHolidaysOnStart } from "./services/googleHolidays.ts";
import { startUpdateScheduler } from "./services/updater.ts";
import { APP_VERSION } from "./version.ts";

// 배포본: server.mjs 옆의 web/ , 개발: apps/web/dist (빌드한 경우)
const here = path.dirname(fileURLToPath(import.meta.url));
const webCandidates = [path.join(here, "web"), path.resolve(here, "../../web/dist")];
const defaultWebDir = webCandidates.find((d) => existsSync(path.join(d, "index.html"))) ?? null;

// 트레이 메뉴 "admin 계정 초기화": server.mjs --reset-admin-account <설치 폴더> 를 관리자 권한으로 따로 실행.
// 켜져 있는 서버와 같은 DB 를 바꾸고 끝남 (관리자 권한으로 실행하면 LEAVE_FLOW_HOME·작업 폴더가 넘어오지 않아 설치 폴더를 받음)
const resetAt = process.argv.indexOf("--reset-admin-account");
if (resetAt !== -1) {
  const { dbPath } = loadConfig({ ...process.env, LEAVE_FLOW_HOME: process.argv[resetAt + 1] ?? "" });
  // 엉뚱한 폴더에 새 DB 를 만들지 않게
  if (!existsSync(dbPath)) throw new Error(`DB 파일이 없습니다: ${dbPath}`);
  const resetDb = openDatabase(dbPath);
  resetSuperAccount(resetDb, localTimestamp());
  resetDb.close();
  process.exit(0);
}

const config = loadConfig(process.env, { webDir: defaultWebDir });
const restored = applyPendingRestore(config);
const db = openDatabase(config.dbPath);
const ctx = createContext(db, config, APP_VERSION);

let shuttingDown = false;
const stoppers: (() => void)[] = [];

async function shutdown(code: number): Promise<void> {
  if (shuttingDown) return;
  shuttingDown = true;
  for (const stop of stoppers) {
    try {
      stop();
    } catch {
      // 무시
    }
  }
  try {
    await app.close();
  } catch {
    // 무시
  }
  try {
    db.close();
  } catch {
    // 무시
  }
  process.exit(code);
}

/** 업데이트 적용(75)·백업 복구(76) 등으로 launcher 에 재시작을 요청 */
const requestExit = (code: number) => {
  setTimeout(() => void shutdown(code), 300);
};

const app = await buildApp(ctx, { requestExit });

stoppers.push(startBackupScheduler(ctx));
stoppers.push(startUpdateScheduler(ctx, requestExit));

process.on("SIGINT", () => void shutdown(0));
process.on("SIGTERM", () => void shutdown(0));

await app.listen({ host: config.host, port: config.port });
app.log.info(`leave-flow ${APP_VERSION} 시작: http://${config.host}:${config.port} (데이터: ${config.dataDir})`);
if (restored) app.log.warn("백업 파일로 DB를 복구했습니다.");
// 공휴일은 서버를 켤 때만 가져옴 (주기 확인 없음)
void importGoogleHolidaysOnStart(ctx);
