import type { ApprovalRole, Employee, LeavePrintData, OvertimePrintData } from "@leave-flow/shared";
import { describe, expect, it } from "vitest";
import { execute, queryAll, queryOne } from "../db/index.ts";
import {
  createTestApp,
  insertEmployee,
  insertLeaveType,
  insertMember,
  loginCookie,
  type TestApp,
} from "../testing.ts";

const inject = (t: TestApp, method: "GET" | "POST" | "PUT" | "DELETE", url: string, payload?: object) =>
  t.app.inject({ method, url, payload });

const list = async (t: TestApp) => (await inject(t, "GET", "/api/approval-roles")).json<ApprovalRole[]>();
const idOf = async (t: TestApp, name: string) => (await list(t)).find((r) => r.name === name)!.id;
const body = (r: ApprovalRole, over: Partial<ApprovalRole> = {}) => {
  const { name, employeeDefault, overtime, sortOrder } = { ...r, ...over };
  return { name, employeeDefault, overtime, sortOrder };
};
const change = async (t: TestApp, name: string, over: Partial<ApprovalRole>) => {
  const role = (await list(t)).find((r) => r.name === name)!;
  return inject(t, "PUT", `/api/approval-roles/${role.id}`, body(role, over));
};
const setRoles = (t: TestApp, employeeId: number, roles: string[]) =>
  execute(t.db, "UPDATE employees SET approval_roles = ? WHERE id = ?", [JSON.stringify(roles), employeeId]);
const rolesOf = (t: TestApp, employeeId: number) =>
  JSON.parse(
    queryOne<{ approval_roles: string }>(t.db, "SELECT approval_roles FROM employees WHERE id = ?", [employeeId])!
      .approval_roles,
  ) as string[];
const summaries = (t: TestApp) =>
  queryAll<{ summary: string }>(t.db, "SELECT summary FROM audit_logs WHERE entity = 'approval_role' ORDER BY id").map(
    (l) => l.summary,
  );

/** 휴가원·시간외근무(일반·요원) 신청서를 하나씩 만들고 출력 데이터의 결재칸을 읽음 */
async function documents(t: TestApp, employeeId: number) {
  const type = insertLeaveType(t.db, { name: "연차" });
  const leave = await inject(t, "POST", "/api/leave-requests", {
    employeeId,
    items: [{ leaveTypeId: type, startAt: "2026-10-26T10:00", endAt: "2026-10-26T19:00" }],
    reason: "개인 사유",
    emergencyContact: "010-1234-5678",
    handoverNote: "",
  });
  const general = await inject(t, "POST", "/api/overtime", {
    kind: "general",
    targets: [{ employeeId, leaveTypeId: type, minutes: 60 }],
    workStartAt: "2026-10-03T10:00",
    workEndAt: "2026-10-03T19:00",
    cumulativeNote: "",
    category: "special_work",
    categoryOther: "",
    workDetails: "행사 준비",
  });
  const soldier = await inject(t, "POST", "/api/overtime", {
    kind: "soldier",
    targets: [{ employeeId, leaveTypeId: type, days: 1, month: 10 }],
    paidOn: "2026-10-19",
    category: "official_event",
    workDetails: "",
  });
  expect([leave, general, soldier].map((r) => r.statusCode)).toEqual([201, 201, 201]);
  const leaveBody = leave.json();
  const leaveUrl = `/api/leave-requests/${(leaveBody.request ?? leaveBody).id}/print-data`;
  const overtimeUrls = [general, soldier].map((r) => `/api/overtime/${r.json().id}/print-data`);
  return {
    leave: async () => (await inject(t, "GET", leaveUrl)).json<LeavePrintData>().approvalRoles,
    overtime: () =>
      Promise.all(overtimeUrls.map(async (url) => (await inject(t, "GET", url)).json<OvertimePrintData>().approvalRoles)),
  };
}

describe("결재칸 API", () => {
  it("처음에는 담당·팀장·센터장·대표 (새 직원 기본 = 담당·센터장, 시간외근무 = 대표 빼고)", async () => {
    const t = await createTestApp();
    expect((await list(t)).map((r) => [r.name, r.employeeDefault, r.overtime, r.employeeCount])).toEqual([
      ["담당", true, true, 0],
      ["팀장", false, true, 0],
      ["센터장", true, true, 0],
      ["대표", false, false, 0],
    ]);
  });

  it("추가한 칸을 직원에게 고를 수 있고 양식에는 목록 순서대로. 이름 중복·빈 이름·11자·8개 초과는 거부", async () => {
    const t = await createTestApp();
    const add = (name: string, sortOrder = 9) =>
      inject(t, "POST", "/api/approval-roles", { name, employeeDefault: false, overtime: false, sortOrder });
    const created = await add(" 부장 ", 2);
    expect(created.statusCode).toBe(201);
    expect(created.json<ApprovalRole>()).toMatchObject({ name: "부장", employeeDefault: false, overtime: false });
    expect((await add("부장")).statusCode).toBe(409);
    expect((await add("  ")).statusCode).toBe(400);
    expect((await add("가".repeat(11))).statusCode).toBe(400);

    const employee = {
      name: "홍길동",
      department: "",
      color: "#4f7cff",
      workDays: [1, 2, 3, 4, 5],
      workStart: "10:00",
      workEnd: "19:00",
      emergencyContact: "",
      approvalRoles: ["센터장", "부장", "담당", "부장"],
      category: "",
    };
    const e = (await inject(t, "POST", "/api/employees", employee)).json<Employee>();
    expect(e.approvalRoles).toEqual(["담당", "부장", "센터장"]);
    const unknown = await inject(t, "PUT", `/api/employees/${e.id}`, { ...employee, approvalRoles: ["담당", "국장"] });
    expect(unknown.statusCode).toBe(400);
    expect(unknown.json().error).toContain("'국장'");

    for (const name of ["국장", "이사", "이사장"]) expect((await add(name)).statusCode).toBe(201);
    expect((await add("원장")).statusCode).toBe(409);
    expect(summaries(t)).toEqual(["부장", "국장", "이사", "이사장"].map((n) => `결재칸 추가: ${n}`));
  });

  it("이름을 바꾸면 직원의 결재칸(영구 삭제된 직원 포함)과 이미 만든 문서의 출력에도 반영", async () => {
    const t = await createTestApp();
    const a = insertEmployee(t.db, { name: "가람", isSocialServiceAgent: true });
    const b = insertEmployee(t.db, { name: "나래" });
    const gone = insertEmployee(t.db, { name: "", active: false });
    setRoles(t, b, ["담당", "팀장"]);
    execute(t.db, "UPDATE employees SET deleted = 1 WHERE id = ?", [gone]);
    const docs = await documents(t, a);
    expect(await docs.leave()).toEqual(["담당", "센터장"]);
    expect(await docs.overtime()).toEqual(Array(2).fill(["담당", "팀장", "센터장"]));

    expect((await change(t, "센터장", { name: "팀장" })).statusCode).toBe(409);
    const renamed = await change(t, "센터장", { name: "원장" });
    expect(renamed.json<ApprovalRole>()).toMatchObject({ name: "원장", employeeDefault: true, employeeCount: 1 });
    expect([a, b, gone].map((id) => rolesOf(t, id))).toEqual([
      ["담당", "원장"],
      ["담당", "팀장"],
      ["담당", "원장"],
    ]);
    expect(await docs.leave()).toEqual(["담당", "원장"]);
    expect(await docs.overtime()).toEqual(Array(2).fill(["담당", "팀장", "원장"]));
    expect(summaries(t)).toEqual(["결재칸 수정: 원장 (이름 센터장 → 원장 (직원 1명 함께 변경))"]);
  });

  it("순서를 바꾸면 직원에게 저장된 순서와 양식의 순서도 바뀜, 목록이 다르면 409", async () => {
    const t = await createTestApp();
    const a = insertEmployee(t.db, { isSocialServiceAgent: true });
    const docs = await documents(t, a);
    const ids = (await list(t)).map((r) => r.id).reverse();
    const res = await inject(t, "PUT", "/api/approval-roles/order", { ids });
    expect(res.json<ApprovalRole[]>().map((r) => r.name)).toEqual(["대표", "센터장", "팀장", "담당"]);
    expect(rolesOf(t, a)).toEqual(["센터장", "담당"]);
    expect(await docs.leave()).toEqual(["센터장", "담당"]);
    expect(await docs.overtime()).toEqual(Array(2).fill(["센터장", "팀장", "담당"]));
    expect(summaries(t)).toEqual(["결재칸 순서 변경"]);
    expect((await inject(t, "PUT", "/api/approval-roles/order", { ids: ids.slice(1) })).statusCode).toBe(409);
  });

  it("삭제하면 고른 직원에게서도 빠짐. 그 칸 하나뿐인 직원이 있으면 409 (영구 삭제된 직원은 그대로 둠)", async () => {
    const t = await createTestApp();
    const a = insertEmployee(t.db, { name: "가람" });
    const b = insertEmployee(t.db, { name: "나래", active: false });
    const gone = insertEmployee(t.db, { name: "", active: false });
    setRoles(t, b, ["센터장"]);
    setRoles(t, gone, ["센터장"]);
    execute(t.db, "UPDATE employees SET deleted = 1 WHERE id = ?", [gone]);
    const id = await idOf(t, "센터장");
    const blocked = await inject(t, "DELETE", `/api/approval-roles/${id}`);
    expect(blocked.statusCode).toBe(409);
    expect(blocked.json().error).toContain("(나래)");
    expect(rolesOf(t, a)).toEqual(["담당", "센터장"]);

    setRoles(t, b, ["담당", "센터장", "대표"]);
    expect((await inject(t, "DELETE", `/api/approval-roles/${id}`)).statusCode).toBe(204);
    expect([a, b, gone].map((e) => rolesOf(t, e))).toEqual([["담당"], ["담당", "대표"], ["센터장"]]);
    expect(summaries(t)).toEqual(["결재칸 삭제: 센터장 (직원 2명의 결재칸에서도 뺌)"]);
    expect((await inject(t, "DELETE", `/api/approval-roles/${id}`)).statusCode).toBe(404);
  });

  it("시간외근무 신청서에 나올 칸을 켜고 끔. 마지막 하나는 끄거나 삭제할 수 없음", async () => {
    const t = await createTestApp();
    const docs = await documents(t, insertEmployee(t.db, { isSocialServiceAgent: true }));
    expect((await change(t, "대표", { overtime: true })).statusCode).toBe(200);
    expect((await change(t, "담당", { overtime: false })).statusCode).toBe(200);
    expect(await docs.overtime()).toEqual(Array(2).fill(["팀장", "센터장", "대표"]));
    // 휴가원은 직원이 고른 칸 그대로
    expect(await docs.leave()).toEqual(["담당", "센터장"]);
    await change(t, "팀장", { overtime: false });
    await change(t, "센터장", { overtime: false });
    const last = await change(t, "대표", { overtime: false });
    expect(last.statusCode).toBe(409);
    expect(last.json().error).toContain("하나는 있어야");
    expect((await inject(t, "DELETE", `/api/approval-roles/${await idOf(t, "대표")}`)).statusCode).toBe(409);
    expect(await docs.overtime()).toEqual(Array(2).fill(["대표"]));
  });

  it("관리자만", async () => {
    const t = await createTestApp();
    const cookie = loginCookie(t.db, insertMember(t.db, { loginId: "user1", employeeId: insertEmployee(t.db) }));
    for (const method of ["GET", "POST"] as const) {
      const res = await t.app.inject({ method, url: "/api/approval-roles", headers: { cookie }, payload: method === "POST" ? {} : undefined });
      expect(res.statusCode).toBe(403);
    }
  });
});
