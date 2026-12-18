// 로그인: 비밀번호 해시, 세션, 틀린 횟수 제한
import { createHash, randomBytes, scryptSync, timingSafeEqual } from "node:crypto";
import { addDays, type Me } from "@leave-flow/shared";
import { execute, queryOne, transaction, type Db, type Row } from "../db/index.ts";
import { conflict } from "../lib/errors.ts";
import { writeAudit } from "./audit.ts";

export const SESSION_COOKIE = "lf_session";
/**
 * 처음부터 있는 계정의 아이디 (관리자 권한 주기·빼기, 삭제·권한 빼기 불가).
 * 그 계정은 아이디를 바꿀 수 있지만 다른 계정은 이 아이디를 쓸 수 없음 (트레이에서 초기화하면 이 아이디로 되돌림)
 */
export const SUPER_LOGIN_ID = "admin";

/** 자동 로그인 30일, 아니면 하루 (쿠키는 브라우저를 닫으면 지워짐) */
export const REMEMBER_DAYS = 30;
const SESSION_DAYS = 1;

// ── 비밀번호 ──────────────────────────────────────────

export function hashPassword(password: string): string {
  const salt = randomBytes(16);
  const key = scryptSync(password, salt, 32);
  return `scrypt$${salt.toString("base64")}$${key.toString("base64")}`;
}

export function verifyPassword(password: string, stored: string): boolean {
  const [kind, saltB64, keyB64] = stored.split("$");
  if (kind !== "scrypt" || !saltB64 || !keyB64) return false;
  const expected = Buffer.from(keyB64, "base64");
  const actual = scryptSync(password, Buffer.from(saltB64, "base64"), expected.length);
  return timingSafeEqual(actual, expected);
}

let defaultAdminHash: string | undefined;
/** 처음 설치할 때 admin 비밀번호(admin)의 해시. 테스트에서 DB를 여러 번 만들어도 한 번만 계산 */
export function initialAdminHash(): string {
  return (defaultAdminHash ??= hashPassword(SUPER_LOGIN_ID));
}

// ── 계정 ─────────────────────────────────────────────

/** 새 아이디를 쓸 수 있는지 (대소문자 무시). self = 아이디를 바꾸는 계정 (새 계정이면 null) */
export function assertLoginIdAvailable(db: Db, loginId: string, self: { id: number; isSuper: boolean } | null): void {
  if (loginId.toLowerCase() === SUPER_LOGIN_ID && !self?.isSuper) {
    throw conflict(`아이디 ${SUPER_LOGIN_ID}은 쓸 수 없습니다. 다른 아이디를 정하세요.`);
  }
  if (queryOne(db, "SELECT 1 FROM members WHERE login_id = ? AND id <> ?", [loginId, self?.id ?? 0])) {
    throw conflict("이미 쓰고 있는 아이디입니다. 다른 아이디를 정하세요.");
  }
}

/**
 * 직원을 비활성화·영구 삭제할 수 없는 이유: 관리자 권한이 있는 계정과 연결돼 있으면 권한을 먼저 빼야 함.
 * 권한은 admin 계정만 빼므로, 다른 관리자가 직원 화면에서 관리자 계정을 막거나 지우지 못함 (본인도 마찬가지)
 */
export function adminAccountBlock(db: Db, employeeId: number): string | null {
  const m = queryOne<{ login_id: string }>(db, "SELECT login_id FROM members WHERE employee_id = ? AND is_admin = 1", [
    employeeId,
  ]);
  return m
    ? `${m.login_id} 계정에 관리자 권한이 있어 비활성화·삭제할 수 없습니다. 관리 → 회원에서 관리자 권한을 먼저 빼세요 (admin 계정만 뺄 수 있습니다).`
    : null;
}

/** members 행 + 연결된 직원(e.name, e.active, e.deleted)으로 로그인 가능 여부 */
export function loginBlockedReason(r: Row): string | null {
  if (r.employee_id !== null && (Number(r.employee_active) !== 1 || Number(r.employee_deleted) !== 0)) {
    return "비활성 직원의 계정이라 로그인할 수 없습니다. 관리자에게 문의하세요.";
  }
  return null;
}

export const MEMBER_WITH_EMPLOYEE_SQL = `
  SELECT m.*, e.name AS employee_name, e.department AS employee_department,
         e.active AS employee_active, e.deleted AS employee_deleted
    FROM members m LEFT JOIN employees e ON e.id = m.employee_id`;

export function meFromRow(r: Row): Me {
  const loginId = String(r.login_id);
  const name = r.employee_name ? String(r.employee_name) : "";
  return {
    id: Number(r.id),
    loginId,
    name: name || loginId,
    employeeId: r.employee_id === null ? null : Number(r.employee_id),
    isAdmin: Number(r.is_admin) === 1,
    isSuper: Number(r.is_super) === 1,
    mustChangePassword: Number(r.must_change_password) === 1,
  };
}

// ── 세션 ─────────────────────────────────────────────

const tokenHash = (token: string) => createHash("sha256").update(token).digest("hex");

/** 세션을 만들고 쿠키에 넣을 토큰을 돌려줌. now = "YYYY-MM-DD HH:MM:SS" */
export function createSession(db: Db, memberId: number, now: string, remember: boolean): string {
  const token = randomBytes(32).toString("base64url");
  const [date, time] = now.split(" ");
  const expiresAt = `${addDays(date!, remember ? REMEMBER_DAYS : SESSION_DAYS)} ${time}`;
  execute(db, "DELETE FROM sessions WHERE expires_at <= ?", [now]);
  execute(db, "INSERT INTO sessions (token_hash, member_id, expires_at, created_at) VALUES (?, ?, ?, ?)", [
    tokenHash(token),
    memberId,
    expiresAt,
    now,
  ]);
  return token;
}

/** 쿠키의 토큰으로 로그인한 계정. 만료·가입 대기·비활성 직원이면 null */
export function sessionMember(db: Db, token: string, now: string): Me | null {
  const r = queryOne(
    db,
    `${MEMBER_WITH_EMPLOYEE_SQL} JOIN sessions s ON s.member_id = m.id WHERE s.token_hash = ? AND s.expires_at > ?`,
    [tokenHash(token), now],
  );
  if (!r || loginBlockedReason(r)) return null;
  return meFromRow(r);
}

export function deleteSession(db: Db, token: string): void {
  execute(db, "DELETE FROM sessions WHERE token_hash = ?", [tokenHash(token)]);
}

/** 그 계정의 다른 세션을 모두 끊음 (keepToken 은 남김) */
export function deleteMemberSessions(db: Db, memberId: number, keepToken?: string): void {
  execute(db, "DELETE FROM sessions WHERE member_id = ? AND token_hash <> ?", [
    memberId,
    keepToken ? tokenHash(keepToken) : "",
  ]);
}

/**
 * 서버 PC 트레이 메뉴 "admin 계정 초기화": admin 계정을 처음 상태로 (아이디·비밀번호 admin, 다음 로그인 때 비밀번호를 바꿔야 함).
 * admin 계정으로 로그인 중이던 것은 모두 끊음. now = "YYYY-MM-DD HH:MM:SS". admin 계정이 없으면 false
 */
export function resetSuperAccount(db: Db, now: string): boolean {
  return transaction(db, () => {
    const row = queryOne<{ id: number; login_id: string }>(db, "SELECT id, login_id FROM members WHERE is_super = 1");
    if (!row) return false;
    execute(
      db,
      "UPDATE members SET login_id = ?, password_hash = ?, must_change_password = 1, updated_at = ? WHERE id = ?",
      [SUPER_LOGIN_ID, hashPassword(SUPER_LOGIN_ID), now, row.id],
    );
    deleteMemberSessions(db, row.id);
    const renamed = row.login_id === SUPER_LOGIN_ID ? "" : `, 아이디 ${row.login_id} → ${SUPER_LOGIN_ID}`;
    writeAudit(
      db,
      "",
      { entity: "member", entityId: row.id, action: "update", summary: `admin 계정 초기화 (서버 PC 트레이 메뉴${renamed})` },
      now,
    );
    return true;
  });
}

// ── 틀린 횟수 제한 (메모리, 접속 PC IP 기준) ─────────────

const MAX_FAILS = 5;
const LOCK_MS = 60_000;

export class FailLimiter {
  private readonly state = new Map<string, { fails: number; lockedUntil: number }>();

  /** 잠겨 있으면 true */
  locked(key: string): boolean {
    const s = this.state.get(key);
    return s !== undefined && s.lockedUntil > Date.now();
  }

  fail(key: string): void {
    const s = this.state.get(key) ?? { fails: 0, lockedUntil: 0 };
    s.fails += 1;
    if (s.fails >= MAX_FAILS) {
      s.fails = 0;
      s.lockedUntil = Date.now() + LOCK_MS;
    }
    this.state.set(key, s);
  }

  reset(key: string): void {
    this.state.delete(key);
  }
}
