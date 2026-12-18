// 트레이 메뉴 "admin 계정 초기화": server.mjs --reset-admin-account <설치 폴더> 를 관리자 권한으로 따로 실행 (index.ts).
// 켜져 있는 서버와 같은 DB 를 바꾸고 끝남 (관리자 권한으로 실행하면 LEAVE_FLOW_HOME·작업 폴더가 넘어오지 않아 설치 폴더를 받음).
// 관리자 권한으로 실행한 프로그램의 출력은 트레이가 받을 수 없어 결과는 종료 코드로 알리고, 실패 내용은 <설치 폴더>\logs\admin-reset.log 에 남김
import { appendFileSync, existsSync, mkdirSync } from "node:fs";
import path from "node:path";
import { localTimestamp } from "@leave-flow/shared";
import { loadConfig } from "./config.ts";
import { openDatabase } from "./db/index.ts";
import { resetSuperAccount } from "./services/auth.ts";

/** 종료 코드 (launcher/tray.ps1 의 Reset-AdminAccount 와 맞출 것) */
export const RESET_EXIT = { ok: 0, failed: 1, noDb: 2, busy: 3, noAdmin: 4 } as const;

export const RESET_LOG = path.join("logs", "admin-reset.log");

/** admin 계정을 초기화하고 종료 코드를 돌려줌. home = 설치 폴더 */
export function runAdminReset(home: string): number {
  try {
    const { dbPath } = loadConfig({ ...process.env, LEAVE_FLOW_HOME: home });
    // 엉뚱한 폴더에 새 DB 를 만들지 않게
    if (!existsSync(dbPath)) return fail(home, RESET_EXIT.noDb, `DB 파일이 없습니다: ${dbPath}`);
    const db = openDatabase(dbPath);
    try {
      if (!resetSuperAccount(db, localTimestamp())) return fail(home, RESET_EXIT.noAdmin, "admin 계정이 없습니다.");
    } finally {
      db.close();
    }
    return RESET_EXIT.ok;
  } catch (err) {
    const message = err instanceof Error ? (err.stack ?? err.message) : String(err);
    // 서버가 DB 를 5초(busy_timeout) 넘게 쓰고 있었음
    return fail(home, message.includes("database is locked") ? RESET_EXIT.busy : RESET_EXIT.failed, message);
  }
}

/** 실패 내용을 설치 폴더의 logs 에 남김. 설치 폴더가 없으면 남기지 않음 (관리자 권한 실행의 작업 폴더는 System32) */
function fail(home: string, code: number, message: string): number {
  if (home && existsSync(home)) {
    try {
      const file = path.join(home, RESET_LOG);
      mkdirSync(path.dirname(file), { recursive: true });
      appendFileSync(file, `${localTimestamp()} [종료 코드 ${code}] ${message}\n`, "utf8");
    } catch {
      // 남기지 못해도 종료 코드로 알림
    }
  }
  return code;
}
