import type { AuditLogPage, Employee, Grant, GrantRule, GrantRuleStatus, LeaveType, MyNotices } from "@leave-flow/shared";
import { describe, expect, it } from "vitest";
import { startGrantScheduler } from "../services/grantRules.ts";
import { createTestApp, insertDepartment, insertGrant, insertMember, loginCookie, type TestApp } from "../testing.ts";

const rule = (fromMonths: number, cycle: GrantRule["cycle"], days: number): GrantRule => ({ fromMonths, cycle, days, hours: 0, minutes: 0 });
/** 1년 미만 매월 1일, 1년부터 매년 입사일 15일, 3년부터 16일 */
const RULES = [rule(1, "monthly", 1), rule(12, "hire_year", 15), rule(36, "hire_year", 16)];

/** 오늘 2026-10-19 */
async function setup() {
  const t = await createTestApp();
  insertDepartment(t.db, "아동사업부");
  const call = async <T>(method: "GET" | "POST" | "PUT" | "DELETE", url: string, payload?: object) => {
    const res = await t.app.inject({ method, url: `/api${url}`, payload });
    expect(res.statusCode, `${method} ${url} ${res.body}`).toBeLessThan(300);
    return (res.body ? res.json() : null) as T;
  };
  const employeeBody = (hiredOn: string | null, over: object = {}) => ({
    name: "홍길동",
    department: "아동사업부",
    color: "#4f7cff",
    workDays: [1, 2, 3, 4, 5],
    workStart: "10:00",
    workEnd: "19:00",
    emergencyContact: "",
    approvalRoles: ["담당"],
    category: "",
    hiredOn,
    ...over,
  });
  const typeBody = (grantRules: GrantRule[], grantRulesFrom: string | null, over: object = {}) => ({
    name: "연차",
    deducts: true,
    balanceMode: "yearly",
    sortOrder: 0,
    grantRules,
    grantRulesFrom,
    ...over,
  });
  const addEmployee = async (hiredOn: string | null, over: object = {}) =>
    (await call<Employee>("POST", "/employees", employeeBody(hiredOn, over))).id;
  const addType = async (grantRules = RULES, from = "2026-10-01", over: object = {}) =>
    (await call<LeaveType>("POST", "/leave-types", typeBody(grantRules, from, over))).id;
  const status = () => call<GrantRuleStatus>("GET", "/grant-rules");
  const due = async () => (await status()).due.map((d) => [d.employee.name, d.leaveTypeName, d.dueOn, d.minutes]);
  const grants = () => call<Grant[]>("GET", "/grants");
  const setAuto = (auto: boolean) => call<GrantRuleStatus>("PUT", "/grant-rules/mode", { auto });
  const refs = (s: GrantRuleStatus) =>
    s.due.map((d) => ({ employeeId: d.employee.id, leaveTypeId: d.leaveTypeId, key: d.key, dueOn: d.dueOn }));
  return { ...t, call, employeeBody, typeBody, addEmployee, addType, status, due, grants, setAuto, refs };
}

const summaries = async (t: TestApp) =>
  (await t.app.inject({ url: "/api/audit-logs?entity=leave_grant" })).json<AuditLogPage>().rows.map((l) => l.summary);

describe("부여 규칙: 할 부여", () => {
  it("근속에 맞는 줄로 31일 뒤까지, 적용 시작일 전은 뺌, 하루 근무시간대로 (날짜순)", async () => {
    const s = await setup();
    await s.addEmployee("2023-11-02", { name: "삼년" }); // 11-02 에 3년
    await s.addEmployee("2025-11-10", { name: "일년", workEnd: "15:00" }); // 11-10 에 1년, 하루 4시간
    await s.addEmployee("2026-03-05", { name: "신입" }); // 매월 5일
    await s.addEmployee("2020-11-20", { name: "다음에" }); // 32일 뒤
    await s.addEmployee(null, { name: "모름" });
    await s.addType();
    expect(await s.due()).toEqual([
      ["신입", "연차", "2026-10-05", 480],
      ["일년", "연차", "2026-10-10", 240],
      ["삼년", "연차", "2026-11-02", 16 * 480],
      ["신입", "연차", "2026-11-05", 480],
      ["일년", "연차", "2026-11-10", 15 * 240],
    ]);
  });

  it("비활성 직원·종류, 적용 대상이 아닌 직원, 같은 날 직접 부여한 것은 뺌", async () => {
    const s = await setup();
    const hong = await s.addEmployee("2023-10-10");
    const kim = await s.addEmployee("2023-10-10", { name: "김철수" });
    const type = await s.addType(RULES, "2026-10-01", { target: { departments: [], categories: [], employeeIds: [hong] } });
    expect(await s.due()).toEqual([["홍길동", "연차", "2026-10-10", 16 * 480]]);

    await s.call("POST", `/employees/${hong}/deactivate`);
    expect(await s.due()).toEqual([]);
    await s.call("POST", `/employees/${hong}/activate`);
    await s.call("POST", `/leave-types/${type}/deactivate`);
    expect(await s.due()).toEqual([]);
    await s.call("POST", `/leave-types/${type}/activate`);
    expect(await s.due()).toHaveLength(1);

    await s.call("PUT", `/leave-types/${type}`, s.typeBody(RULES, "2026-10-01"));
    expect(await s.due()).toHaveLength(2);
    insertGrant(s.db, { employeeId: kim, leaveTypeId: type, grantDate: "2026-10-10", minutes: 16 * 480 });
    expect(await s.due()).toEqual([["홍길동", "연차", "2026-10-10", 16 * 480]]);
  });

  it("규칙 입력 검사: 시작일 필수, 같은 근속 거절, 규칙이 없으면 시작일도 비움", async () => {
    const s = await setup();
    const post = async (body: object) => {
      const res = await s.app.inject({ method: "POST", url: "/api/leave-types", payload: body });
      return { status: res.statusCode, body: res.json<LeaveType & { error?: { message: string } }>() };
    };
    expect((await post(s.typeBody(RULES, null))).status).toBe(400);
    expect((await post(s.typeBody([rule(12, "jan1", 15), rule(12, "hire_year", 16)], "2026-10-01"))).status).toBe(400);
    expect((await post(s.typeBody([rule(12, "jan1", 0)], "2026-10-01"))).status).toBe(400);
    const saved = await post(s.typeBody([RULES[2]!, RULES[0]!], "2026-10-01"));
    expect(saved.body.grantRules).toEqual([RULES[0], RULES[2]]);
    const none = await post(s.typeBody([], "2026-10-01", { name: "병가" }));
    expect([none.body.grantRules, none.body.grantRulesFrom]).toEqual([[], null]);
  });
});

describe("부여 규칙: 확인하고 부여", () => {
  it("고친 양으로 부여하고 다시 나오지 않음. 부여를 지우거나 입사일을 며칠 고쳐도 다시 나오지 않음", async () => {
    const s = await setup();
    const hong = await s.addEmployee("2023-10-10");
    await s.addType();
    const [ref] = s.refs(await s.status());
    const after = await s.call<GrantRuleStatus>("POST", "/grant-rules/grant", { items: [{ ...ref, days: 12, hours: 4, minutes: 0 }] });
    expect(after).toEqual({ auto: false, due: [], unseen: [] });

    const [grant] = await s.grants();
    expect(grant).toMatchObject({
      employeeId: hong,
      grantDate: "2026-10-10",
      minutes: 12 * 480 + 240,
      note: "부여 규칙 (근속 3년)",
      source: "manual",
      byRule: true,
    });
    expect((await summaries(s))[0]).toBe("홍길동 연차 부여 (12일 4시간, 2026.10.10., 부여 규칙)");

    await s.call("DELETE", `/grants/${grant!.id}`);
    expect(await s.due()).toEqual([]);
    await s.call("PUT", `/employees/${hong}`, s.employeeBody("2023-10-12"));
    expect(await s.due()).toEqual([]);
  });

  it("건너뛰면 부여 없이 빠지고 이력에 남음", async () => {
    const s = await setup();
    await s.addEmployee("2023-10-10");
    await s.addType();
    const items = s.refs(await s.status());
    expect((await s.call<GrantRuleStatus>("POST", "/grant-rules/skip", { items })).due).toEqual([]);
    expect(await s.grants()).toEqual([]);
    expect(await summaries(s)).toEqual(["홍길동 연차 부여 건너뜀 (2026.10.10., 부여 규칙)"]);
  });

  it("그사이 바뀐 목록은 409, 하나라도 어긋나면 아무것도 부여하지 않음", async () => {
    const s = await setup();
    await s.addEmployee("2023-10-10");
    const kim = await s.addEmployee("2023-10-11", { name: "김철수" });
    await s.addType();
    const items = s.refs(await s.status()).map((r) => ({ ...r, days: 16, hours: 0, minutes: 0 }));
    await s.call("PUT", `/employees/${kim}`, s.employeeBody("2023-10-12", { name: "김철수" }));
    const post = (payload: object) => s.app.inject({ method: "POST", url: "/api/grant-rules/grant", payload });
    expect((await post({ items })).statusCode).toBe(409);
    expect(await s.grants()).toEqual([]);
    // 같은 것을 두 번 보내도 한 번만
    expect((await post({ items: [items[0], items[0]] })).statusCode).toBe(409);
    expect((await post({ items: [{ ...items[0], days: 0 }] })).statusCode).toBe(400);
    expect((await post({ items: [items[0]] })).statusCode).toBe(200);
    expect((await post({ items: [items[0]] })).statusCode).toBe(409);
    expect(await s.grants()).toHaveLength(1);
  });
});

describe("부여 규칙: 자동으로 부여", () => {
  it("자동으로 바꾸면 오늘까지 것을 바로 부여하고, 확인하면 알림에서 빠짐", async () => {
    const s = await setup();
    await s.addEmployee("2026-03-05"); // 10-05, 11-05
    await s.addType();
    const notices = async () => {
      const n = await s.call<MyNotices>("GET", "/notices");
      return [n.dueGrants, n.unseenGrants];
    };
    expect(await notices()).toEqual([1, 0]);

    const st = await s.setAuto(true);
    expect(st.auto).toBe(true);
    expect(st.due.map((d) => d.dueOn)).toEqual(["2026-11-05"]);
    expect(st.unseen.map((u) => [u.employee.name, u.leaveTypeName, u.grant.grantDate, u.grant.minutes])).toEqual([
      ["홍길동", "연차", "2026-10-05", 480],
    ]);
    expect((await summaries(s))[0]).toBe("홍길동 연차 부여 (1일, 2026.10.05., 부여 규칙 · 자동)");
    expect(await notices()).toEqual([0, 1]);

    const seen = await s.call<GrantRuleStatus>("POST", "/grant-rules/seen", { grantIds: st.unseen.map((u) => u.grant.id) });
    expect(seen.unseen).toEqual([]);
    expect(await notices()).toEqual([0, 0]);
    expect(await s.grants()).toHaveLength(1);
  });

  it("직원·휴가 종류를 저장할 때도 바로 부여, 지운 부여는 다시 넣지 않음", async () => {
    const s = await setup();
    await s.setAuto(true);
    const type = await s.addType();
    const hong = await s.addEmployee(null);
    expect(await s.grants()).toEqual([]);
    await s.call("PUT", `/employees/${hong}`, s.employeeBody("2023-10-10"));
    const [first] = await s.grants();
    expect(first).toMatchObject({ grantDate: "2026-10-10", minutes: 16 * 480, byRule: true });

    await s.call("DELETE", `/grants/${first!.id}`);
    await s.call("PUT", `/employees/${hong}`, s.employeeBody("2023-10-10", { emergencyContact: "010" }));
    expect(await s.grants()).toEqual([]);
    expect((await s.status()).unseen).toEqual([]);

    await s.addEmployee("2025-10-10", { name: "김철수" });
    expect((await s.grants()).map((g) => g.minutes)).toEqual([15 * 480]);
    await s.call("PUT", `/leave-types/${type}`, s.typeBody(RULES, "2025-10-01"));
    expect((await s.grants()).map((g) => g.grantDate)).toContain("2025-10-10");
  });

  it("서버를 켤 때 부여일이 지난 것까지 부여, 확인 방식이면 하지 않음", async () => {
    const s = await setup();
    await s.addEmployee("2026-03-05");
    await s.addType();
    startGrantScheduler(s.ctx)();
    expect(await s.grants()).toEqual([]);
    await s.setAuto(true);
    s.setToday("2026-12-31"); // 11-05·12-05 에 서버가 꺼져 있었음
    startGrantScheduler(s.ctx)();
    expect((await s.grants()).map((g) => g.grantDate)).toEqual(["2026-12-05", "2026-11-05", "2026-10-05"]);
    startGrantScheduler(s.ctx)();
    expect(await s.grants()).toHaveLength(3);
  });
});

it("부여 규칙 API 는 관리자만, 일반 계정 알림에는 나오지 않음", async () => {
  const s = await setup();
  const hong = await s.addEmployee("2023-10-10");
  await s.addType();
  const cookie = loginCookie(s.db, insertMember(s.db, { loginId: "hong", employeeId: hong }));
  for (const [method, url] of [
    ["GET", "/api/grant-rules"],
    ["PUT", "/api/grant-rules/mode"],
    ["POST", "/api/grant-rules/grant"],
    ["POST", "/api/grant-rules/skip"],
    ["POST", "/api/grant-rules/seen"],
  ] as const) {
    expect((await s.app.inject({ method, url, headers: { cookie } })).statusCode).toBe(403);
  }
  const mine = (await s.app.inject({ url: "/api/notices", headers: { cookie } })).json<MyNotices>();
  expect([mine.dueGrants, mine.unseenGrants]).toEqual([0, 0]);
});

it("영구 삭제한 직원의 자동 부여는 확인 목록에서 빠짐", async () => {
  const s = await setup();
  await s.setAuto(true);
  await s.addType();
  const hong = await s.addEmployee("2023-10-10");
  expect((await s.status()).unseen).toHaveLength(1);
  await s.call("POST", `/employees/${hong}/deactivate`);
  await s.call("POST", `/employees/${hong}/delete`, { confirmName: "홍길동" });
  expect((await s.status()).unseen).toEqual([]);
  expect((await s.call<MyNotices>("GET", "/notices")).unseenGrants).toBe(0);
});
