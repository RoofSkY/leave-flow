import type { AuthState, LeaveSaveResult, Me, Member } from "@leave-flow/shared";
import type { LightMyRequestResponse } from "fastify";
import { describe, expect, it } from "vitest";
import { execute, queryAll, queryOne } from "../db/index.ts";
import { resetSuperAccount } from "../services/auth.ts";
import {
  adminMemberId,
  createTestApp,
  insertEmployee,
  insertGrant,
  insertLeaveType,
  insertMember,
  loginCookie,
} from "../testing.ts";

/** 로그인 쿠키 없이 보내기 (createTestApp 의 admin 쿠키 대신) */
const ANON = { cookie: "" };

function cookieOf(res: LightMyRequestResponse, name: string): string {
  const c = res.cookies.find((x) => x.name === name);
  if (!c) throw new Error(`${name} 쿠키가 없습니다.`);
  return `${name}=${c.value}`;
}

const leaveBody = (employeeId: number, leaveTypeId: number, date: string) => ({
  employeeId,
  items: [{ leaveTypeId, startAt: `${date}T10:00`, endAt: `${date}T19:00` }],
  reason: "개인 사유",
  emergencyContact: "010-1234-5678",
  handoverNote: "",
});

describe("로그인", () => {
  it("로그인하지 않으면 공개 API만 쓸 수 있음", async () => {
    const t = await createTestApp({ login: false });
    expect((await t.app.inject({ url: "/api/health" })).statusCode).toBe(200);
    expect((await t.app.inject({ url: "/api/auth/state" })).json<AuthState>()).toEqual({ me: null });
    const res = await t.app.inject({ url: "/api/employees" });
    expect(res.statusCode).toBe(401);
    expect(res.json().error).toContain("로그인이 필요합니다");
    expect((await t.app.inject({ method: "POST", url: "/api/backups" })).statusCode).toBe(401);
  });

  it("처음 admin/admin 으로 로그인하면 새 비밀번호를 정해야 화면이 열림", async () => {
    const t = await createTestApp({ login: false });
    const login = (password: string) =>
      t.app.inject({ method: "POST", url: "/api/auth/login", payload: { loginId: "ADMIN", password } });
    const res = await login("admin");
    expect(res.statusCode).toBe(200);
    expect(res.json<AuthState>().me).toEqual({
      id: adminMemberId(t.db),
      loginId: "admin",
      name: "admin",
      employeeId: null,
      isAdmin: true,
      isSuper: true,
      mustChangePassword: true,
    } satisfies Me);
    // 자동 로그인을 끄면 브라우저를 닫을 때 지워지는 쿠키
    expect(res.cookies.find((c) => c.name === "lf_session")?.maxAge).toBeUndefined();
    const cookie = cookieOf(res, "lf_session");

    const blocked = await t.app.inject({ url: "/api/employees", headers: { cookie } });
    expect(blocked.statusCode).toBe(403);
    expect(blocked.json().error).toBe("새 비밀번호를 먼저 정하세요.");

    const change = (currentPassword: string, newPassword: string) =>
      t.app.inject({
        method: "PUT",
        url: "/api/auth/account",
        headers: { cookie },
        payload: { currentPassword, newPassword },
      });
    expect((await change("admin", "")).json().error).toBe("새 비밀번호를 정하세요.");
    expect((await change("admin", "admin")).json().error).toBe("지금과 다른 비밀번호로 정하세요.");
    expect((await change("wrong", "abcd")).json().error).toBe("지금 비밀번호가 맞지 않습니다.");
    expect((await change("admin", "abc")).json().error).toBe("비밀번호는 4자 이상으로 정하세요.");
    const ok = await change("admin", "abcd");
    expect(ok.statusCode).toBe(200);
    expect(ok.json<AuthState>().me?.mustChangePassword).toBe(false);

    expect((await t.app.inject({ url: "/api/employees", headers: { cookie } })).statusCode).toBe(200);
    expect((await login("admin")).statusCode).toBe(400);
    expect((await login("abcd")).statusCode).toBe(200);
  });

  it("자동 로그인은 30일 유지", async () => {
    const t = await createTestApp({ login: false });
    const res = await t.app.inject({
      method: "POST",
      url: "/api/auth/login",
      payload: { loginId: "admin", password: "admin", remember: true },
    });
    expect(res.cookies.find((c) => c.name === "lf_session")?.maxAge).toBe(30 * 24 * 60 * 60);
    expect(queryOne(t.db, "SELECT expires_at FROM sessions")?.expires_at).toBe("2026-11-18 09:00:00");
  });

  it("세션이 만료되면 다시 로그인", async () => {
    const t = await createTestApp({ login: false });
    const res = await t.app.inject({ method: "POST", url: "/api/auth/login", payload: { loginId: "admin", password: "admin" } });
    const cookie = cookieOf(res, "lf_session");
    expect((await t.app.inject({ url: "/api/auth/state", headers: { cookie } })).json<AuthState>().me).not.toBeNull();
    t.setToday("2026-10-20"); // 자동 로그인을 끄면 하루
    expect((await t.app.inject({ url: "/api/auth/state", headers: { cookie } })).json<AuthState>().me).toBeNull();
  });

  it("비밀번호를 5번 틀리면 1분 동안 로그인할 수 없음", async () => {
    const t = await createTestApp({ login: false });
    const login = (password: string) =>
      t.app.inject({ method: "POST", url: "/api/auth/login", payload: { loginId: "admin", password } });
    for (let i = 0; i < 5; i++) {
      const res = await login("wrong");
      expect(res.statusCode).toBe(400);
      expect(res.json().error).toBe("아이디 또는 비밀번호가 맞지 않습니다.");
    }
    const locked = await login("admin");
    expect(locked.statusCode).toBe(429);
  });

  it("로그아웃하면 그 세션은 더 쓸 수 없음", async () => {
    const t = await createTestApp();
    const cookie = loginCookie(t.db, adminMemberId(t.db));
    const out = await t.app.inject({ method: "POST", url: "/api/auth/logout", headers: { cookie } });
    expect(out.json<AuthState>().me).toBeNull();
    expect(out.cookies.find((c) => c.name === "lf_session")?.maxAge).toBe(0);
    expect((await t.app.inject({ url: "/api/employees", headers: { cookie } })).statusCode).toBe(401);
  });

  it("서버 PC 트레이에서 admin 계정을 초기화하면 아이디·비밀번호가 admin 으로 돌아가고 로그인 중이던 것은 끊김", async () => {
    const t = await createTestApp();
    const changed = await t.app.inject({
      method: "PUT",
      url: "/api/auth/account",
      payload: { loginId: "boss", currentPassword: "admin", newPassword: "secret" },
    });
    expect(changed.json<AuthState>().me).toMatchObject({ loginId: "boss", name: "boss", isSuper: true });

    resetSuperAccount(t.db, "2026-10-19 10:00:00");
    expect((await t.app.inject({ url: "/api/employees" })).statusCode).toBe(401);
    const login = (loginId: string, password: string) =>
      t.app.inject({ method: "POST", url: "/api/auth/login", headers: ANON, payload: { loginId, password } });
    expect((await login("boss", "secret")).statusCode).toBe(400);
    expect((await login("admin", "secret")).statusCode).toBe(400);
    expect((await login("admin", "admin")).json<AuthState>().me).toMatchObject({
      loginId: "admin",
      isSuper: true,
      mustChangePassword: true,
    });
    expect(queryAll(t.db, "SELECT summary, member_name, ip FROM audit_logs WHERE entity = 'member' ORDER BY id")).toEqual([
      { summary: "아이디 변경: admin → boss", member_name: "admin", ip: "127.0.0.1" },
      { summary: "admin 계정 초기화 (서버 PC 트레이 메뉴, 아이디 boss → admin)", member_name: "", ip: "" },
    ]);
  });
});

describe("계정 추가·계정 설정", () => {
  async function setup() {
    const t = await createTestApp();
    const hong = insertEmployee(t.db, { name: "홍길동" });
    const kim = insertEmployee(t.db, { name: "김철수" });
    const gone = insertEmployee(t.db, { name: "퇴사자", active: false });
    const add = (payload: object) => t.app.inject({ method: "POST", url: "/api/members", payload });
    const login = (loginId: string, password: string) =>
      t.app.inject({ method: "POST", url: "/api/auth/login", headers: ANON, payload: { loginId, password } });
    return { ...t, hong, kim, gone, add, login };
  }

  it("관리자가 계정을 추가하면 임시 비밀번호로 로그인하고, 처음에 새 비밀번호를 정해야 함", async () => {
    const s = await setup();
    const res = await s.add({ loginId: "hong", password: "1234", employeeId: s.hong });
    expect(res.statusCode).toBe(201);
    expect(res.json<Member>()).toMatchObject({
      loginId: "hong",
      employeeId: s.hong,
      employeeName: "홍길동",
      isAdmin: false,
      isSuper: false,
    });
    expect((await s.app.inject({ url: "/api/members" })).json<Member[]>().map((m) => m.loginId)).toEqual(["admin", "hong"]);

    const ok = await s.login("HONG", "1234");
    expect(ok.json<AuthState>().me).toMatchObject({ loginId: "hong", name: "홍길동", isAdmin: false, mustChangePassword: true });
    expect(
      queryAll(s.db, "SELECT action, summary, member_name FROM audit_logs WHERE entity = 'member' ORDER BY id"),
    ).toEqual([{ action: "create", summary: "hong 계정 추가 (홍길동)", member_name: "admin" }]);
  });

  it("이미 계정이 있는 직원·비활성 직원·같은 아이디(대소문자 무시)·admin·잘못된 아이디로는 추가할 수 없음", async () => {
    const s = await setup();
    await s.add({ loginId: "hong", password: "1234", employeeId: s.hong });
    const again = await s.add({ loginId: "hong2", password: "1234", employeeId: s.hong });
    expect(again.json().error).toBe("홍길동 직원은 이미 계정이 있습니다.");
    expect((await s.add({ loginId: "gone", password: "1234", employeeId: s.gone })).statusCode).toBe(409);
    const sameId = await s.add({ loginId: "HONG", password: "1234", employeeId: s.kim });
    expect(sameId.json().error).toBe("이미 쓰고 있는 아이디입니다. 다른 아이디를 정하세요.");
    const adminId = await s.add({ loginId: "Admin", password: "1234", employeeId: s.kim });
    expect(adminId.json().error).toBe("아이디 admin은 쓸 수 없습니다. 다른 아이디를 정하세요.");
    expect((await s.add({ loginId: "김", password: "1234", employeeId: s.kim })).json().error).toBe(
      "아이디는 영문·숫자 2~20자로 정하세요.",
    );
    expect((await s.add({ loginId: "kim", password: "12", employeeId: s.kim })).json().error).toBe(
      "비밀번호는 4자 이상으로 정하세요.",
    );
    expect((await s.add({ loginId: "kim", password: "1234" })).json().error).toBe("직원을 고르세요.");
  });

  it("본인은 계정 설정에서 지금 비밀번호를 확인하고 아이디·비밀번호를 바꿈", async () => {
    const s = await setup();
    const hongMember = insertMember(s.db, { loginId: "hong", employeeId: s.hong, password: "1234" });
    insertMember(s.db, { loginId: "kim", employeeId: s.kim });
    const cookie = loginCookie(s.db, hongMember);
    const other = loginCookie(s.db, hongMember); // 다른 PC
    const change = (payload: object) => s.app.inject({ method: "PUT", url: "/api/auth/account", headers: { cookie }, payload });

    expect((await change({ loginId: "gildong", currentPassword: "0000" })).json().error).toBe("지금 비밀번호가 맞지 않습니다.");
    expect((await change({ loginId: "KIM", currentPassword: "1234" })).statusCode).toBe(409);
    expect((await change({ loginId: "admin", currentPassword: "1234" })).statusCode).toBe(409);
    const renamed = await change({ loginId: "gildong", currentPassword: "1234", newPassword: "" });
    expect(renamed.json<AuthState>().me).toMatchObject({ loginId: "gildong", name: "홍길동" });
    // 아이디만 바꾸면 다른 PC 로그인은 그대로
    expect((await s.app.inject({ url: "/api/employees", headers: { cookie: other } })).statusCode).toBe(200);
    expect((await s.login("hong", "1234")).statusCode).toBe(400);
    expect((await s.login("gildong", "1234")).statusCode).toBe(200);

    expect((await change({ loginId: "gildong", currentPassword: "1234", newPassword: "5678" })).statusCode).toBe(200);
    expect((await s.app.inject({ url: "/api/employees", headers: { cookie } })).statusCode).toBe(200);
    expect((await s.app.inject({ url: "/api/employees", headers: { cookie: other } })).statusCode).toBe(401);
    expect((await s.login("gildong", "5678")).statusCode).toBe(200);
    expect(queryAll(s.db, "SELECT summary, member_name FROM audit_logs WHERE entity = 'member' ORDER BY id")).toEqual([
      { summary: "아이디 변경: hong → gildong (홍길동)", member_name: "hong" },
    ]);
  });

  it("아이디를 보내지 않으면 아이디는 그대로 (창을 연 사이 관리자가 바꾼 아이디를 되돌리지 않음)", async () => {
    const s = await setup();
    const hongMember = insertMember(s.db, { loginId: "hong", employeeId: s.hong, password: "1234" });
    const cookie = loginCookie(s.db, hongMember);
    // 본인이 계정 설정 창을 연 사이 관리자가 아이디를 바꿈
    const renamed = await s.app.inject({
      method: "PUT",
      url: `/api/members/${hongMember}/login-id`,
      payload: { loginId: "gildong" },
    });
    expect(renamed.statusCode).toBe(200);
    const res = await s.app.inject({
      method: "PUT",
      url: "/api/auth/account",
      headers: { cookie },
      payload: { currentPassword: "1234", newPassword: "5678" },
    });
    expect(res.json<AuthState>().me?.loginId).toBe("gildong");
    expect((await s.login("gildong", "5678")).statusCode).toBe(200);
  });

  it("계정 설정에서 지금 비밀번호를 5번 틀리면 1분 동안 저장할 수 없음 (그 계정만)", async () => {
    const s = await setup();
    const hongMember = insertMember(s.db, { loginId: "hong", employeeId: s.hong, password: "1234" });
    const cookie = loginCookie(s.db, hongMember);
    const change = (currentPassword: string) =>
      s.app.inject({
        method: "PUT",
        url: "/api/auth/account",
        headers: { cookie },
        payload: { currentPassword, newPassword: "5678" },
      });
    for (let i = 0; i < 5; i++) {
      expect((await change("0000")).json().error).toBe("지금 비밀번호가 맞지 않습니다.");
    }
    const locked = await change("1234");
    expect(locked.statusCode).toBe(429);
    expect(locked.json().error).toBe("5번 틀려서 1분 동안 입력할 수 없습니다. 잠시 후 다시 시도하세요.");
    // 비밀번호는 그대로, 다른 계정은 막지 않음
    expect((await s.login("hong", "1234")).statusCode).toBe(200);
    const adminChange = await s.app.inject({
      method: "PUT",
      url: "/api/auth/account",
      payload: { currentPassword: "admin", newPassword: "abcd" },
    });
    expect(adminChange.statusCode).toBe(200);
  });

  it("admin 계정도 아이디를 바꿀 수 있고, 아이디 admin 은 admin 계정만 씀", async () => {
    const s = await setup();
    const change = (loginId: string) =>
      s.app.inject({ method: "PUT", url: "/api/auth/account", payload: { loginId, currentPassword: "admin" } });
    expect((await change("boss")).json<AuthState>().me).toMatchObject({ loginId: "boss", isSuper: true, isAdmin: true });
    expect((await s.app.inject({ url: "/api/members" })).json<Member[]>()[0]).toMatchObject({ loginId: "boss", isSuper: true });
    expect((await s.add({ loginId: "admin", password: "1234", employeeId: s.hong })).statusCode).toBe(409);
    expect((await change("Admin")).json<AuthState>().me?.loginId).toBe("Admin");
  });
});

describe("필터 기억", () => {
  it("계정마다 화면별 필터를 저장하고, 한 화면을 바꿔도 다른 화면은 그대로", async () => {
    const t = await createTestApp();
    const hong = insertEmployee(t.db, { name: "홍길동" });
    const hongCookie = loginCookie(t.db, insertMember(t.db, { loginId: "hong", employeeId: hong }));
    const get = (cookie?: string) => t.app.inject({ url: "/api/auth/filters", headers: cookie ? { cookie } : {} });
    const put = (screen: string, value: unknown) =>
      t.app.inject({
        method: "PUT",
        url: `/api/auth/filters/${screen}`,
        headers: { "content-type": "application/json" },
        payload: JSON.stringify(value),
      });

    expect((await get()).json()).toEqual({});
    expect((await put("leaveList", [["dept", "아동사업부"], ["emp", "3"]])).statusCode).toBe(204);
    expect((await put("calendar", { showCancelled: true, hidden: { employeeIds: [3] } })).statusCode).toBe(204);
    expect((await put("leaveList", [["status", "active"]])).statusCode).toBe(204);
    expect((await get()).json()).toEqual({
      leaveList: [["status", "active"]],
      calendar: { showCancelled: true, hidden: { employeeIds: [3] } },
    });
    // 다른 계정은 따로
    expect((await get(hongCookie)).json()).toEqual({});

    expect((await put("members", {})).json().error).toBe("필터를 기억하는 화면이 아닙니다.");
    expect((await put("usage", "abc")).statusCode).toBe(400);
    expect((await put("usage", { q: "x".repeat(20_000) })).json().error).toBe("필터가 너무 깁니다.");
    expect((await t.app.inject({ url: "/api/auth/filters", headers: ANON })).statusCode).toBe(401);
  });
});

describe("권한", () => {
  async function setup() {
    const t = await createTestApp();
    const hong = insertEmployee(t.db, { name: "홍길동" });
    const kim = insertEmployee(t.db, { name: "김철수" });
    const annual = insertLeaveType(t.db, { name: "연차" });
    for (const e of [hong, kim]) insertGrant(t.db, { employeeId: e, leaveTypeId: annual, grantDate: "2026-01-01", minutes: 15 * 480 });
    const hongMember = insertMember(t.db, { loginId: "hong", employeeId: hong });
    const cookie = loginCookie(t.db, hongMember);
    const asHong = (method: "GET" | "POST" | "PUT", url: string, payload?: object) =>
      t.app.inject({ method, url, headers: { cookie }, payload });
    return { ...t, hong, kim, annual, hongMember, cookie, asHong };
  }

  it("일반 계정은 보기는 모두, 관리 화면은 못 씀", async () => {
    const s = await setup();
    for (const url of ["/api/employees", "/api/leave-requests", "/api/usage?year=2026", "/api/overtime", "/api/leave-types"]) {
      expect((await s.asHong("GET", url)).statusCode, url).toBe(200);
    }
    for (const url of ["/api/grants", "/api/audit-logs", "/api/members", "/api/system/info"]) {
      const res = await s.asHong("GET", url);
      expect(res.statusCode, url).toBe(403);
      expect(res.json().error).toBe("관리자만 할 수 있습니다.");
    }
    expect((await s.asHong("POST", "/api/employees", { name: "새 직원" })).statusCode).toBe(403);
    expect((await s.asHong("PUT", "/api/settings", { defaultWorkStart: "09:00", defaultWorkEnd: "18:00" })).statusCode).toBe(403);
  });

  it("일반 계정은 본인 휴가원만 작성·취소·복구, 출력은 모두, 영구 삭제는 관리자만", async () => {
    const s = await setup();
    const others = await s.asHong("POST", "/api/leave-requests", leaveBody(s.kim, s.annual, "2026-10-20"));
    expect(others.statusCode).toBe(403);
    expect(others.json().error).toBe("본인 휴가원만 작성·수정·취소할 수 있습니다.");

    const own = await s.asHong("POST", "/api/leave-requests", leaveBody(s.hong, s.annual, "2026-10-20"));
    expect(own.statusCode).toBe(201);
    const ownId = own.json<LeaveSaveResult>().request.id;
    const kimReq = await s.app.inject({ method: "POST", url: "/api/leave-requests", payload: leaveBody(s.kim, s.annual, "2026-10-21") });
    const kimId = kimReq.json<LeaveSaveResult>().request.id;

    // 다른 직원의 휴가원: 보기·출력·기록 보기만
    expect((await s.asHong("GET", `/api/leave-requests/${kimId}`)).statusCode).toBe(200);
    expect((await s.asHong("GET", `/api/leave-requests/${kimId}/print-data`)).statusCode).toBe(200);
    expect((await s.asHong("GET", `/api/audit-logs?entity=leave_request&entityId=${kimId}`)).statusCode).toBe(200);
    expect((await s.asHong("POST", `/api/leave-requests/${kimId}/print`)).statusCode).toBe(200);
    expect((await s.asHong("POST", `/api/leave-requests/${kimId}/cancel`)).statusCode).toBe(403);
    expect((await s.asHong("POST", `/api/leave-requests/${kimId}/clear-notice`)).statusCode).toBe(403);

    expect((await s.asHong("POST", `/api/leave-requests/${ownId}/print`)).statusCode).toBe(200);
    expect((await s.asHong("POST", `/api/leave-requests/${ownId}/cancel`)).statusCode).toBe(200);
    expect((await s.asHong("POST", `/api/leave-requests/${ownId}/delete`)).statusCode).toBe(403);
    expect((await s.asHong("POST", `/api/leave-requests/${ownId}/restore`)).statusCode).toBe(200);

    // 변경 이력에 작업한 계정
    const logs = queryAll<{ entity_id: number; action: string; member_name: string }>(
      s.db,
      "SELECT entity_id, action, member_name FROM audit_logs WHERE entity = 'leave_request' ORDER BY id",
    );
    expect(logs).toEqual([
      { entity_id: ownId, action: "create", member_name: "hong" },
      { entity_id: kimId, action: "create", member_name: "admin" },
      { entity_id: kimId, action: "print", member_name: "hong" },
      { entity_id: ownId, action: "print", member_name: "hong" },
      { entity_id: ownId, action: "cancel", member_name: "hong" },
      { entity_id: ownId, action: "restore", member_name: "hong" },
    ]);
    expect(
      (await s.app.inject({ url: `/api/audit-logs?entity=leave_request&entityId=${ownId}` })).json().rows[0].memberName,
    ).toBe("hong");
  });

  it("비활성 직원의 계정은 로그인 중이던 것도 끊김", async () => {
    const s = await setup();
    execute(s.db, "UPDATE members SET password_hash = 'none' WHERE id = ?", [s.hongMember]);
    expect((await s.asHong("GET", "/api/employees")).statusCode).toBe(200);
    await s.app.inject({ method: "POST", url: `/api/employees/${s.hong}/deactivate` });
    expect((await s.asHong("GET", "/api/employees")).statusCode).toBe(401);
  });

  it("비활성 직원은 비밀번호가 맞아도 로그인할 수 없음", async () => {
    const t = await createTestApp();
    const e = insertEmployee(t.db, { name: "퇴사자", active: false });
    insertMember(t.db, { loginId: "gone", employeeId: e, password: "1234" });
    const res = await t.app.inject({
      method: "POST",
      url: "/api/auth/login",
      headers: ANON,
      payload: { loginId: "gone", password: "1234" },
    });
    expect(res.statusCode).toBe(403);
    expect(res.json().error).toContain("비활성 직원");
  });

  it("직원을 영구 삭제하면 그 직원의 계정도 지움", async () => {
    const t = await createTestApp();
    const e = insertEmployee(t.db, { name: "삭제할 직원", active: false });
    insertMember(t.db, { loginId: "del", employeeId: e });
    const res = await t.app.inject({ method: "POST", url: `/api/employees/${e}/delete`, payload: {} });
    expect(res.statusCode).toBe(204);
    expect(queryOne(t.db, "SELECT 1 FROM members WHERE login_id = 'del'")).toBeUndefined();
  });

  it("관리자 권한이 있는 계정과 연결된 직원은 권한을 먼저 빼야 비활성화·영구 삭제할 수 있음", async () => {
    const t = await createTestApp();
    const lee = insertEmployee(t.db, { name: "이관리" });
    const kim = insertEmployee(t.db, { name: "김관리" });
    const leeMember = insertMember(t.db, { loginId: "lee", employeeId: lee, isAdmin: true });
    const kimMember = insertMember(t.db, { loginId: "kim", employeeId: kim, isAdmin: true });
    const leeCookie = loginCookie(t.db, leeMember);
    const deactivate = (id: number, cookie?: string) =>
      t.app.inject({ method: "POST", url: `/api/employees/${id}/deactivate`, headers: cookie ? { cookie } : {} });

    // 다른 관리자 계정·본인과 연결된 직원은 비활성화할 수 없고, admin 도 권한을 먼저 빼야 함
    const other = await deactivate(kim, leeCookie);
    expect(other.statusCode).toBe(409);
    expect(other.json().error).toBe(
      "kim 계정에 관리자 권한이 있어 비활성화·삭제할 수 없습니다. 관리 → 회원에서 관리자 권한을 먼저 빼세요 (admin 계정만 뺄 수 있습니다).",
    );
    expect((await deactivate(lee, leeCookie)).json().error).toContain("lee 계정에 관리자 권한이 있어");
    expect((await deactivate(kim)).statusCode).toBe(409);
    await t.app.inject({ method: "PUT", url: `/api/members/${kimMember}/admin`, payload: { isAdmin: false } });
    expect((await deactivate(kim, leeCookie)).statusCode).toBe(200);

    // 이 규칙 전에 비활성화된 직원도 영구 삭제는 권한을 먼저 빼야 함
    const old = insertEmployee(t.db, { name: "예전 관리자", active: false });
    insertMember(t.db, { loginId: "old", employeeId: old, isAdmin: true });
    const check = await t.app.inject({ url: `/api/employees/${old}/delete-check` });
    expect(check.json().blockedReason).toContain("old 계정에 관리자 권한이 있어");
    const del = await t.app.inject({ method: "POST", url: `/api/employees/${old}/delete`, payload: {} });
    expect(del.statusCode).toBe(409);
    expect(queryOne(t.db, "SELECT 1 FROM members WHERE login_id = 'old'")).toBeDefined();
  });
});

describe("회원 관리", () => {
  async function setup() {
    const t = await createTestApp();
    const hong = insertEmployee(t.db, { name: "홍길동" });
    const lee = insertEmployee(t.db, { name: "이관리" });
    const hongMember = insertMember(t.db, { loginId: "hong", employeeId: hong, password: "1234" });
    const leeMember = insertMember(t.db, { loginId: "lee", employeeId: lee, isAdmin: true });
    const hongCookie = loginCookie(t.db, hongMember);
    const leeCookie = loginCookie(t.db, leeMember);
    const as = (cookie: string, method: "GET" | "POST" | "PUT", url: string, payload?: object) =>
      t.app.inject({ method, url, headers: { cookie }, payload });
    return { ...t, hong, hongMember, leeMember, hongCookie, leeCookie, as };
  }

  it("관리자 권한은 admin 만 주고 뺌", async () => {
    const s = await setup();
    const byLee = await s.as(s.leeCookie, "PUT", `/api/members/${s.hongMember}/admin`, { isAdmin: true });
    expect(byLee.statusCode).toBe(403);

    const give = await s.app.inject({ method: "PUT", url: `/api/members/${s.hongMember}/admin`, payload: { isAdmin: true } });
    expect(give.json<Member>().isAdmin).toBe(true);
    expect((await s.as(s.hongCookie, "GET", "/api/grants")).statusCode).toBe(200);
    await s.app.inject({ method: "PUT", url: `/api/members/${s.hongMember}/admin`, payload: { isAdmin: false } });
    expect((await s.as(s.hongCookie, "GET", "/api/grants")).statusCode).toBe(403);

    const admin = adminMemberId(s.db);
    const self = await s.app.inject({ method: "PUT", url: `/api/members/${admin}/admin`, payload: { isAdmin: false } });
    expect(self.statusCode).toBe(403);
    expect((await s.app.inject({ method: "POST", url: `/api/members/${admin}/delete` })).statusCode).toBe(403);

    const summaries = queryAll<{ summary: string }>(s.db, "SELECT summary FROM audit_logs WHERE entity = 'member' ORDER BY id");
    expect(summaries.map((r) => r.summary)).toEqual(["hong 관리자 권한 주기", "hong 관리자 권한 빼기"]);
  });

  it("관리자 계정의 비밀번호 초기화·삭제는 admin 만", async () => {
    const s = await setup();
    const admin = adminMemberId(s.db);
    expect((await s.as(s.leeCookie, "POST", `/api/members/${admin}/reset-password`, { password: "0000" })).statusCode).toBe(403);
    const other = insertMember(s.db, { loginId: "park", isAdmin: true });
    expect((await s.as(s.leeCookie, "POST", `/api/members/${other}/reset-password`, { password: "0000" })).statusCode).toBe(403);
    expect((await s.as(s.leeCookie, "POST", `/api/members/${other}/delete`)).statusCode).toBe(403);
    expect((await s.app.inject({ method: "POST", url: `/api/members/${other}/delete` })).statusCode).toBe(204);
  });

  it("비밀번호를 초기화하면 로그인 중이던 것이 끊기고, 다음 로그인 때 바꿔야 함", async () => {
    const s = await setup();
    const res = await s.as(s.leeCookie, "POST", `/api/members/${s.hongMember}/reset-password`, { password: "temp" });
    expect(res.statusCode).toBe(204);
    expect((await s.as(s.hongCookie, "GET", "/api/employees")).statusCode).toBe(401);

    const login = await s.app.inject({
      method: "POST",
      url: "/api/auth/login",
      headers: ANON,
      payload: { loginId: "hong", password: "temp" },
    });
    expect(login.json<AuthState>().me?.mustChangePassword).toBe(true);
    expect(
      queryAll<{ summary: string; member_name: string }>(s.db, "SELECT summary, member_name FROM audit_logs WHERE entity = 'member'"),
    ).toEqual([{ summary: "hong 비밀번호 초기화", member_name: "lee" }]);
  });

  it("계정을 지우면 로그인 중이던 것도 끊기고 그 직원의 계정을 다시 추가할 수 있음", async () => {
    const s = await setup();
    expect((await s.as(s.leeCookie, "POST", `/api/members/${s.hongMember}/delete`)).statusCode).toBe(204);
    expect((await s.as(s.hongCookie, "GET", "/api/employees")).statusCode).toBe(401);
    const again = await s.as(s.leeCookie, "POST", "/api/members", { loginId: "hong", password: "1234", employeeId: s.hong });
    expect(again.statusCode).toBe(201);
  });

  it("관리자는 다른 계정의 아이디를 바꿈 (admin·관리자 계정은 admin 만)", async () => {
    const s = await setup();
    const rename = (cookie: string, id: number, loginId: string) => s.as(cookie, "PUT", `/api/members/${id}/login-id`, { loginId });
    const res = await rename(s.leeCookie, s.hongMember, "gildong");
    expect(res.json<Member>().loginId).toBe("gildong");
    // 로그인 중이던 것은 그대로
    expect((await s.as(s.hongCookie, "GET", "/api/employees")).statusCode).toBe(200);
    expect((await rename(s.leeCookie, s.hongMember, "lee")).statusCode).toBe(409);
    expect((await rename(s.leeCookie, s.hongMember, "admin")).statusCode).toBe(409);
    expect((await rename(s.leeCookie, adminMemberId(s.db), "boss")).statusCode).toBe(403);
    expect((await rename(s.leeCookie, s.leeMember, "lee2")).statusCode).toBe(403);
    expect((await s.app.inject({ method: "PUT", url: `/api/members/${s.leeMember}/login-id`, payload: { loginId: "lee2" } })).statusCode).toBe(200);
    expect(queryAll(s.db, "SELECT summary, member_name FROM audit_logs WHERE entity = 'member' ORDER BY id")).toEqual([
      { summary: "아이디 변경: hong → gildong (홍길동)", member_name: "lee" },
      { summary: "아이디 변경: lee → lee2 (이관리)", member_name: "admin" },
    ]);
  });
});
