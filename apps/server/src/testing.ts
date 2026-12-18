// 테스트 도우미: 메모리 DB로 앱을 띄우고, 다른 기능의 API 없이도 기준 데이터를 직접 넣을 수 있게 함.
import { mkdtempSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import type { FastifyInstance, InjectOptions } from "fastify";
import { buildApp } from "./app.ts";
import type { Config } from "./config.ts";
import type { AppContext } from "./context.ts";
import { execute, openDatabase, queryOne, type Db } from "./db/index.ts";
import { SESSION_COOKIE, createSession, hashPassword } from "./services/auth.ts";

export const TEST_TODAY = "2026-10-19";

export function testConfig(overrides: Partial<Config> = {}): Config {
  const home = mkdtempSync(path.join(os.tmpdir(), "leave-flow-test-"));
  return {
    homeDir: home,
    host: "127.0.0.1",
    port: 0,
    dataDir: path.join(home, "data"),
    dbPath: ":memory:",
    backupDir: path.join(home, "backups"),
    nasBackupDir: null,
    backupSchedule: { onStart: false, intervalHours: null, times: ["12:30"], keepDays: 30 },
    webDir: null,
    updateRepo: null,
    autoUpdate: false,
    updateCheckHours: 6,
    allowedHosts: [],
    logger: false,
    ...overrides,
  };
}

export interface TestApp {
  app: FastifyInstance;
  db: Db;
  ctx: AppContext;
  /** 테스트 중 오늘 날짜 바꾸기 */
  setToday: (date: string) => void;
  exitCodes: number[];
}

/**
 * 테스트 앱. 기본으로 admin(관리자, 비밀번호 변경 끝낸 상태)으로 로그인한 쿠키를 모든 app.inject 에 붙임
 * (요청에 cookie 헤더를 주면 그것을 씀). login: false 면 로그인하지 않음
 */
export async function createTestApp(opts: { config?: Partial<Config>; login?: boolean } = {}): Promise<TestApp> {
  const config = testConfig(opts.config);
  const db = openDatabase(config.dbPath);
  let today = TEST_TODAY;
  const ctx: AppContext = {
    db,
    config,
    version: "0.0.0-test",
    today: () => today,
    now: () => `${today} 09:00:00`,
  };
  const exitCodes: number[] = [];
  const app = await buildApp(ctx, { requestExit: (code) => exitCodes.push(code) });
  if (opts.login !== false) {
    execute(db, "UPDATE members SET must_change_password = 0 WHERE is_super = 1");
    const cookie = loginCookie(db, adminMemberId(db));
    const inject = app.inject.bind(app) as (o: InjectOptions) => ReturnType<FastifyInstance["inject"]>;
    app.inject = ((o: InjectOptions) => inject({ ...o, headers: { cookie, ...o.headers } })) as FastifyInstance["inject"];
  }
  return { app, db, ctx, setToday: (d) => (today = d), exitCodes };
}

/** 처음부터 있는 admin 계정 번호 */
export function adminMemberId(db: Db): number {
  return Number(queryOne<{ id: number }>(db, "SELECT id FROM members WHERE is_super = 1")!.id);
}

/** 그 계정으로 로그인한 쿠키 헤더 값 (세션을 바로 만듦. 테스트에서 날짜를 바꿔도 끊기지 않게 만료일을 멀리) */
export function loginCookie(db: Db, memberId: number): string {
  const token = createSession(db, memberId, STAMP, true);
  execute(db, "UPDATE sessions SET expires_at = '9999-12-31 23:59:59' WHERE member_id = ?", [memberId]);
  return `${SESSION_COOKIE}=${token}`;
}

/** 계정 직접 추가 (기본: 일반). password 를 주면 그 비밀번호로 로그인 가능 */
export function insertMember(
  db: Db,
  m: { loginId: string; employeeId?: number | null; isAdmin?: boolean; password?: string },
): number {
  return execute(
    db,
    `INSERT INTO members (login_id, password_hash, employee_id, is_admin, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?)`,
    [m.loginId, m.password === undefined ? "none" : hashPassword(m.password), m.employeeId ?? null, m.isAdmin ? 1 : 0, STAMP, STAMP],
  ).lastInsertRowid;
}

/** 지금 저장된 수정 일시 (수정 저장에 baseUpdatedAt 으로 보냄). 없으면 "" */
export function updatedAtOf(db: Db, table: "leave_requests" | "overtime_requests", id: number): string {
  return String(queryOne<{ updated_at: string }>(db, `SELECT updated_at FROM ${table} WHERE id = ?`, [id])?.updated_at ?? "");
}

const STAMP = "2026-01-01 00:00:00";

/** 직원 직접 추가 (기본: 월~금 10:00~19:00) */
export function insertEmployee(
  db: Db,
  e: Partial<{
    name: string;
    department: string;
    color: string;
    workDays: number[];
    workStart: string;
    workEnd: string;
    emergencyContact: string;
    category: string;
    /** true 면 "사회복무요원"(특별휴가 대상) 구분으로 (구분이 없으면 만듦) */
    isSocialServiceAgent: boolean;
    active: boolean;
  }> = {},
): number {
  let category = e.category ?? "";
  if (e.isSocialServiceAgent) {
    category = "사회복무요원";
    execute(
      db,
      `INSERT OR IGNORE INTO categories (name, social_service_agent, sort_order, created_at, updated_at)
       VALUES (?, 1, 0, ?, ?)`,
      [category, STAMP, STAMP],
    );
  }
  return execute(
    db,
    `INSERT INTO employees (name, department, color, work_days, work_start, work_end, emergency_contact,
       category, active, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      e.name ?? "홍길동",
      e.department ?? "아동사업부",
      e.color ?? "#4f7cff",
      JSON.stringify(e.workDays ?? [1, 2, 3, 4, 5]),
      e.workStart ?? "10:00",
      e.workEnd ?? "19:00",
      e.emergencyContact ?? "010-0000-0000",
      category,
      e.active === false ? 0 : 1,
      STAMP,
      STAMP,
    ],
  ).lastInsertRowid;
}

/** 휴가 종류 직접 추가 (기본: 차감, 연도별. 소진이면 잔여가 없을 때 숨김, 숨김 날짜 없음) */
export function insertLeaveType(
  db: Db,
  t: Partial<{
    name: string;
    deducts: boolean;
    balanceMode: "yearly" | "cumulative" | "used_up";
    hideWhenEmpty: boolean;
    hideAfterDate: string;
    hideAfterMonths: number;
    sortOrder: number;
    active: boolean;
  }> = {},
): number {
  const balanceMode = t.balanceMode ?? "yearly";
  return execute(
    db,
    `INSERT INTO leave_types (name, deducts, balance_mode, hide_when_empty, hide_after_date, hide_after_months, sort_order, active, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      t.name ?? "연차",
      t.deducts === false ? 0 : 1,
      balanceMode,
      (t.hideWhenEmpty ?? balanceMode === "used_up") ? 1 : 0,
      t.hideAfterDate ?? null,
      t.hideAfterMonths ?? null,
      t.sortOrder ?? 0,
      t.active === false ? 0 : 1,
      STAMP,
      STAMP,
    ],
  ).lastInsertRowid;
}

/** 직접 입력 부여 추가 (분 단위) */
export function insertGrant(
  db: Db,
  g: { employeeId: number; leaveTypeId: number; grantDate: string; minutes: number; note?: string },
): number {
  return execute(
    db,
    `INSERT INTO leave_grants (employee_id, leave_type_id, grant_date, minutes, note, source, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, 'manual', ?, ?)`,
    [g.employeeId, g.leaveTypeId, g.grantDate, g.minutes, g.note ?? "", STAMP, STAMP],
  ).lastInsertRowid;
}

/** 공휴일·휴무일 직접 추가 */
export function insertHoliday(
  db: Db,
  h: { date: string; name: string; kind?: "public" | "center"; source?: "auto" | "manual" },
): number {
  return execute(
    db,
    "INSERT INTO holidays (date, name, kind, source, active, created_at) VALUES (?, ?, ?, ?, 1, ?)",
    [h.date, h.name, h.kind ?? "public", h.source ?? "manual", STAMP],
  ).lastInsertRowid;
}

/** 구분 직접 추가 */
export function insertCategory(db: Db, name: string, socialServiceAgent = false): number {
  return execute(
    db,
    "INSERT INTO categories (name, social_service_agent, sort_order, created_at, updated_at) VALUES (?, ?, 0, ?, ?)",
    [name, socialServiceAgent ? 1 : 0, STAMP, STAMP],
  ).lastInsertRowid;
}

/** 소속 직접 추가 */
export function insertDepartment(db: Db, name: string, sortOrder = 0): number {
  return execute(db, "INSERT INTO departments (name, sort_order, created_at, updated_at) VALUES (?, ?, ?, ?)", [
    name,
    sortOrder,
    STAMP,
    STAMP,
  ]).lastInsertRowid;
}
