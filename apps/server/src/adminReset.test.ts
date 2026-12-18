import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { RESET_EXIT, RESET_LOG, runAdminReset } from "./adminReset.ts";
import { execute, openDatabase, queryOne } from "./db/index.ts";

// 설치 폴더를 임시 폴더로 만들어 시험 (작업 폴더 기준으로 찾게 하면 개발 DB 를 건드리므로 빈 값은 시험하지 않음)
const homes: string[] = [];
function makeHome(withDb: boolean): string {
  const home = mkdtempSync(path.join(os.tmpdir(), "leave-flow-reset-"));
  homes.push(home);
  if (withDb) openDatabase(path.join(home, "data", "leave-flow.db")).close();
  return home;
}
const withDb = (home: string, fn: (db: ReturnType<typeof openDatabase>) => void) => {
  const db = openDatabase(path.join(home, "data", "leave-flow.db"));
  try {
    fn(db);
  } finally {
    db.close();
  }
};
const log = (home: string) => readFileSync(path.join(home, RESET_LOG), "utf8");

afterEach(() => {
  for (const home of homes.splice(0)) rmSync(home, { recursive: true, force: true });
});

describe("트레이 admin 계정 초기화 (server.mjs --reset-admin-account)", () => {
  it("아이디·비밀번호를 admin 으로 되돌리고 종료 코드 0", () => {
    const home = makeHome(true);
    withDb(home, (db) => execute(db, "UPDATE members SET login_id = 'boss', must_change_password = 0 WHERE is_super = 1"));
    expect(runAdminReset(home)).toBe(RESET_EXIT.ok);
    withDb(home, (db) =>
      expect(queryOne(db, "SELECT login_id, must_change_password FROM members WHERE is_super = 1")).toEqual({
        login_id: "admin",
        must_change_password: 1,
      }),
    );
    expect(existsSync(path.join(home, RESET_LOG))).toBe(false);
  });

  it("DB 파일이 없으면 2 (DB 를 새로 만들지 않음)", () => {
    const home = makeHome(false);
    expect(runAdminReset(home)).toBe(RESET_EXIT.noDb);
    expect(existsSync(path.join(home, "data"))).toBe(false);
    expect(log(home)).toContain("[종료 코드 2] DB 파일이 없습니다:");
  });

  it("admin 계정이 없으면 4", () => {
    const home = makeHome(true);
    withDb(home, (db) => execute(db, "DELETE FROM members WHERE is_super = 1"));
    expect(runAdminReset(home)).toBe(RESET_EXIT.noAdmin);
    expect(log(home)).toContain("[종료 코드 4] admin 계정이 없습니다.");
  });

  it("그 밖의 오류는 1, 오류 내용은 logs\\admin-reset.log 에", () => {
    const home = makeHome(true);
    writeFileSync(path.join(home, "config.json"), "{ 잘못된 내용");
    expect(runAdminReset(home)).toBe(RESET_EXIT.failed);
    expect(log(home)).toContain("config.json 을 읽을 수 없습니다");
  });
});
