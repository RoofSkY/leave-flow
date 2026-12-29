import type { LeaveTypeRuleChange } from "@leave-flow/shared";
import { describe, expect, it } from "vitest";
import { execute, queryAll, type Db } from "../db/index.ts";
import {
  createTestApp,
  insertCategory,
  insertDepartment,
  insertEmployee,
  insertGrant,
  insertLeaveType,
  insertMember,
  loginCookie,
} from "../testing.ts";

const body = (over: Record<string, unknown> = {}) => ({
  name: "연차",
  deducts: true,
  balanceMode: "yearly",
  sortOrder: 1,
  ...over,
});

const audits = (db: Db) =>
  queryAll<{ action: string; summary: string }>(db, "SELECT * FROM audit_logs WHERE entity = 'leave_type' ORDER BY id");

describe("휴가 종류 API", () => {
  it("처음에는 비어 있음 → 추가 201 + 변경 이력", async () => {
    const { app, db } = await createTestApp();
    expect((await app.inject({ method: "GET", url: "/api/leave-types" })).json()).toEqual([]);
    const res = await app.inject({
      method: "POST",
      url: "/api/leave-types",
      payload: body({ name: " 대체휴가 ", balanceMode: "cumulative" }),
    });
    expect(res.statusCode).toBe(201);
    expect(res.json()).toMatchObject({
      name: "대체휴가",
      deducts: true,
      balanceMode: "cumulative",
      active: true,
      inUse: false,
    });
    expect(audits(db)).toMatchObject([{ action: "create" }]);
  });

  it("목록: 표시 순서·id 순, 비활성은 includeInactive=1 에서만", async () => {
    const { app, db } = await createTestApp();
    insertLeaveType(db, { name: "병가", sortOrder: 2 });
    insertLeaveType(db, { name: "연차", sortOrder: 1 });
    insertLeaveType(db, { name: "공가", sortOrder: 2, active: false });
    const names = async (url: string) =>
      (await app.inject({ method: "GET", url })).json().map((t: { name: string }) => t.name);
    expect(await names("/api/leave-types")).toEqual(["연차", "병가"]);
    expect(await names("/api/leave-types?includeInactive=1")).toEqual(["연차", "병가", "공가"]);
  });

  it("활성 종류끼리 이름 중복 → 409 (비활성과는 허용)", async () => {
    const { app, db } = await createTestApp();
    insertLeaveType(db, { name: "연차" });
    const old = insertLeaveType(db, { name: "병가", active: false });
    expect((await app.inject({ method: "POST", url: "/api/leave-types", payload: body() })).statusCode).toBe(409);
    const sick = await app.inject({ method: "POST", url: "/api/leave-types", payload: body({ name: "병가" }) });
    expect(sick.statusCode).toBe(201);
    // 같은 이름의 활성 종류가 있으면 비활성 종류를 되살릴 수 없음
    expect((await app.inject({ method: "POST", url: `/api/leave-types/${old}/activate` })).statusCode).toBe(409);
    // 수정으로 다른 활성 종류 이름과 같게 → 409
    const res = await app.inject({ method: "PUT", url: `/api/leave-types/${sick.json().id}`, payload: body() });
    expect(res.statusCode).toBe(409);
  });

  it("소진: 차감하는 종류만", async () => {
    const { app } = await createTestApp();
    const created = await app.inject({ method: "POST", url: "/api/leave-types", payload: body({ balanceMode: "used_up" }) });
    expect(created.statusCode).toBe(201);
    expect(created.json()).toMatchObject({ balanceMode: "used_up", deducts: true });
    const res = await app.inject({
      method: "POST",
      url: "/api/leave-types",
      payload: body({ name: "경조휴가", balanceMode: "used_up", deducts: false }),
    });
    expect(res.statusCode).toBe(400);
    expect(JSON.stringify(res.json())).toContain("소진은 잔여에서 차감하는 종류만 고를 수 있습니다.");
  });

  it("잔여가 없으면 숨김: 소진은 생략하면 켜짐, 다른 방식도 켤 수 있음(차감 안 하면 꺼짐), 기록이 있어도 바꿀 수 있음", async () => {
    const { app, db } = await createTestApp();
    const post = async (over: Record<string, unknown>) =>
      (await app.inject({ method: "POST", url: "/api/leave-types", payload: body(over) })).json();
    const usedUp = await post({ name: "경조휴가", balanceMode: "used_up" });
    expect(usedUp.hideWhenEmpty).toBe(true);
    expect((await post({ name: "포상휴가", balanceMode: "used_up", hideWhenEmpty: false })).hideWhenEmpty).toBe(false);
    expect((await post({ name: "연차", hideWhenEmpty: true })).hideWhenEmpty).toBe(true);
    expect((await post({ name: "연차2" })).hideWhenEmpty).toBe(false);
    expect((await post({ name: "공가", deducts: false, hideWhenEmpty: true })).hideWhenEmpty).toBe(false);

    insertGrant(db, { employeeId: insertEmployee(db), leaveTypeId: usedUp.id, grantDate: "2026-01-01", minutes: 480 });
    const res = await app.inject({
      method: "PUT",
      url: `/api/leave-types/${usedUp.id}`,
      payload: body({ name: "경조휴가", balanceMode: "used_up", hideWhenEmpty: false }),
    });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({ inUse: true, hideWhenEmpty: false });
  });

  it("특정 날짜 후 숨김: 저장·수정(기록이 있어도), 날짜 형식 검사, 생략하면 null", async () => {
    const { app, db } = await createTestApp();
    const post = (over: Record<string, unknown>) =>
      app.inject({ method: "POST", url: "/api/leave-types", payload: body(over) });
    expect((await post({ name: "연차" })).json().hideAfterDate).toBeNull();
    const first = (await post({ name: "1년차 연가", hideAfterDate: "2026-12-31" })).json();
    expect(first.hideAfterDate).toBe("2026-12-31");
    expect((await post({ name: "틀린 날짜", hideAfterDate: "2026-13-01" })).statusCode).toBe(400);

    insertGrant(db, { employeeId: insertEmployee(db), leaveTypeId: first.id, grantDate: "2026-01-01", minutes: 480 });
    const res = await app.inject({
      method: "PUT",
      url: `/api/leave-types/${first.id}`,
      payload: body({ name: "1년차 연가", hideAfterDate: null }),
    });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({ inUse: true, hideAfterDate: null });
  });

  it("첫 부여 후 기간 숨김: 저장·수정, 1~120개월만, 생략하면 null", async () => {
    const { app } = await createTestApp();
    const post = (over: Record<string, unknown>) =>
      app.inject({ method: "POST", url: "/api/leave-types", payload: body(over) });
    expect((await post({ name: "연차" })).json().hideAfterMonths).toBeNull();
    const first = (await post({ name: "1년차 연가", hideAfterMonths: 11 })).json();
    expect(first.hideAfterMonths).toBe(11);
    expect((await post({ name: "0개월", hideAfterMonths: 0 })).statusCode).toBe(400);
    expect((await post({ name: "121개월", hideAfterMonths: 121 })).statusCode).toBe(400);
    const res = await app.inject({
      method: "PUT",
      url: `/api/leave-types/${first.id}`,
      payload: body({ name: "1년차 연가", hideAfterMonths: null }),
    });
    expect(res.json().hideAfterMonths).toBeNull();
  });

  it("수정: 기록 없으면 잔여 방식 변경 가능", async () => {
    const { app } = await createTestApp();
    const created = (await app.inject({ method: "POST", url: "/api/leave-types", payload: body() })).json();
    const res = await app.inject({
      method: "PUT",
      url: `/api/leave-types/${created.id}`,
      payload: body({ name: "연가", balanceMode: "cumulative", deducts: false, sortOrder: 5 }),
    });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({ name: "연가", balanceMode: "cumulative", deducts: false, sortOrder: 5 });
    expect((await app.inject({ method: "PUT", url: "/api/leave-types/999", payload: body() })).statusCode).toBe(404);
  });

  it("inUse(부여·사용·기존잔여 기록)면 확인 없이 잔여 방식 변경 409, 이름·차감·순서는 가능", async () => {
    const { app, db } = await createTestApp();
    const emp = insertEmployee(db);
    const byGrant = insertLeaveType(db, { name: "연차" });
    insertGrant(db, { employeeId: emp, leaveTypeId: byGrant, grantDate: "2026-01-01", minutes: 480 });
    const byOpening = insertLeaveType(db, { name: "특별휴가" });
    execute(
      db,
      `INSERT INTO opening_balances (employee_id, leave_type_id, year, base_date, total_granted_minutes, remaining_minutes,
         used_minutes, created_at, updated_at) VALUES (?, ?, 2026, '2026-10-01', 2400, 960, 1440, 'x', 'x')`,
      [emp, byOpening],
    );
    const byUsage = insertLeaveType(db, { name: "병가" });
    const rid = execute(
      db,
      `INSERT INTO leave_requests (employee_id, employee_name, department, applied_on, work_days, work_start, work_end,
         created_at, updated_at) VALUES (?, '홍길동', '', '2026-10-01', '[1,2,3,4,5]', '10:00', '19:00', 'x', 'x')`,
      [emp],
    ).lastInsertRowid;
    execute(
      db,
      `INSERT INTO leave_request_items (request_id, leave_type_id, start_at, end_at, minutes, minutes_by_year)
       VALUES (?, ?, '2026-10-01T10:00', '2026-10-01T19:00', 480, '{"2026":480}')`,
      [rid, byUsage],
    );

    for (const [id, name] of [
      [byGrant, "연차"],
      [byOpening, "특별휴가"],
      [byUsage, "병가"],
    ] as const) {
      const get = (await app.inject({ method: "GET", url: "/api/leave-types" })).json();
      expect(get.find((t: { id: number }) => t.id === id).inUse).toBe(true);
      const res = await app.inject({
        method: "PUT",
        url: `/api/leave-types/${id}`,
        payload: body({ name, balanceMode: "cumulative" }),
      });
      expect(res.statusCode).toBe(409);
      expect(res.json().error).toContain("직원별 잔여 변화를 먼저 확인하세요.");
      const ok = await app.inject({
        method: "PUT",
        url: `/api/leave-types/${id}`,
        payload: body({ name: `${name}2`, deducts: false, sortOrder: 9 }),
      });
      expect(ok.statusCode).toBe(200);
      expect(ok.json()).toMatchObject({ name: `${name}2`, deducts: false, sortOrder: 9 });
    }
  });

  it("정한 날짜에 소멸·부여 후 기간: 필요한 값 검사, 다른 방식의 값은 비움, 기록이 생기면 확인 없이 값도 못 바꿈", async () => {
    const { app, db } = await createTestApp();
    const post = (over: Record<string, unknown>) =>
      app.inject({ method: "POST", url: "/api/leave-types", payload: body(over) });

    const fiscal = await post({ name: "특별휴가", balanceMode: "expire_date", expireMonth: 2, expireDay: 28, validMonths: 5 });
    expect(fiscal.statusCode).toBe(201);
    expect(fiscal.json()).toMatchObject({ balanceMode: "expire_date", expireMonth: 2, expireDay: 28, validMonths: null });
    const comp = await post({ name: "대체휴가", balanceMode: "grant_period", validMonths: 6 });
    expect(comp.json()).toMatchObject({ balanceMode: "grant_period", expireMonth: null, validMonths: 6 });
    const yearly = await post({ name: "연차", expireMonth: 3, expireDay: 1 });
    expect(yearly.json()).toMatchObject({ balanceMode: "yearly", expireMonth: null, expireDay: null });

    for (const bad of [
      { balanceMode: "expire_date" },
      { balanceMode: "expire_date", expireMonth: 13, expireDay: 1 },
      { balanceMode: "expire_date", expireMonth: 4, expireDay: 31 },
      { balanceMode: "grant_period" },
      { balanceMode: "grant_period", validMonths: 0 },
      { balanceMode: "grant_period", validMonths: 121 },
    ]) {
      expect((await post({ name: "x", ...bad })).statusCode).toBe(400);
    }

    insertGrant(db, { employeeId: insertEmployee(db), leaveTypeId: comp.json().id, grantDate: "2026-01-01", minutes: 60 });
    const change = await app.inject({
      method: "PUT",
      url: `/api/leave-types/${comp.json().id}`,
      payload: body({ name: "대체휴가", balanceMode: "grant_period", validMonths: 12 }),
    });
    expect(change.statusCode).toBe(409);
  });

  describe("기록이 있는 종류의 잔여 방식 바꾸기", () => {
    const HOUR = 60;
    async function setup(today: string, rule: Record<string, unknown>) {
      const t = await createTestApp();
      t.setToday(today);
      const created = await t.app.inject({ method: "POST", url: "/api/leave-types", payload: body(rule) });
      const id: number = created.json().id;
      const preview = async (over: Record<string, unknown>) => {
        const res = await t.app.inject({ method: "POST", url: `/api/leave-types/${id}/rule-preview`, payload: body(over) });
        expect(res.statusCode).toBe(200);
        return (res.json() as LeaveTypeRuleChange[]).map((c) => [
          c.employee.name,
          c.before.remainingMinutes,
          c.before.nextExpiry?.date ?? null,
          c.after.remainingMinutes,
          c.after.nextExpiry?.date ?? null,
        ]);
      };
      const put = (over: Record<string, unknown>) =>
        t.app.inject({ method: "PUT", url: `/api/leave-types/${id}`, payload: body(over) });
      return { ...t, id, preview, put };
    }

    it("미리보기: 달라지는 직원만 (소멸한 부여가 되살아남, 소멸 예정만 바뀜, 비활성 포함), 저장하지 않음", async () => {
      const s = await setup("2026-10-01", { balanceMode: "grant_period", validMonths: 6 });
      const grant = (name: string, grantDate: string, active = true) =>
        insertGrant(s.db, { employeeId: insertEmployee(s.db, { name, active }), leaveTypeId: s.id, grantDate, minutes: 8 * HOUR });
      grant("소멸함", "2026-03-10");
      grant("남아 있음", "2026-08-01");
      grant("퇴사자", "2026-03-10", false);
      grant("오래전 소멸", "2025-01-01");
      insertEmployee(s.db, { name: "기록 없음" });

      expect(await s.preview({ balanceMode: "grant_period", validMonths: 12 })).toEqual([
        ["남아 있음", 480, "2027-01-31", 480, "2027-07-31"],
        ["소멸함", 0, null, 480, "2027-03-09"],
        ["퇴사자", 0, null, 480, "2027-03-09"],
      ]);
      expect(await s.preview({ balanceMode: "grant_period", validMonths: 6 })).toEqual([]);
      const [type] = (await s.app.inject({ method: "GET", url: "/api/leave-types" })).json();
      expect(type).toMatchObject({ balanceMode: "grant_period", validMonths: 6 });
      expect(audits(s.db).map((a) => a.action)).toEqual(["create"]);
    });

    it("미리보기: 연도별 → 누적이면 지난해에 남은 양이 이어지고 소멸 예정이 없어짐", async () => {
      const s = await setup("2026-10-01", {});
      const emp = insertEmployee(s.db);
      insertGrant(s.db, { employeeId: emp, leaveTypeId: s.id, grantDate: "2025-01-01", minutes: 480 });
      insertGrant(s.db, { employeeId: emp, leaveTypeId: s.id, grantDate: "2026-01-01", minutes: 960 });
      expect(await s.preview({ balanceMode: "cumulative" })).toEqual([["홍길동", 960, "2026-12-31", 1440, null]]);
    });

    it("미리보기: 정한 날짜 소멸은 오늘이 든 기간으로 (소멸일 전이면 지난해에 시작한 기간)", async () => {
      const s = await setup("2027-01-10", { balanceMode: "expire_date", expireMonth: 2, expireDay: 28 });
      insertGrant(s.db, { employeeId: insertEmployee(s.db), leaveTypeId: s.id, grantDate: "2026-03-01", minutes: 480 });
      expect(await s.preview({ balanceMode: "expire_date", expireMonth: 3, expireDay: 31 })).toEqual([
        // 새 기간: 2025.4.1~2026.3.31 에 받은 부여라 2026.4.1~2027.3.31 에는 없음
        ["홍길동", 480, "2027-02-28", 0, null],
      ]);
      expect(await s.preview({ balanceMode: "yearly" })).toEqual([["홍길동", 480, "2027-02-28", 0, null]]);
    });

    it("확인하고 저장하면 바뀌고 미리보기와 잔여가 같음, 출력한 휴가원은 휴가현황 바뀜, 되돌리면 원래대로", async () => {
      const s = await setup("2026-10-01", { balanceMode: "grant_period", validMonths: 6 });
      const emp = insertEmployee(s.db);
      insertGrant(s.db, { employeeId: emp, leaveTypeId: s.id, grantDate: "2026-03-10", minutes: 960 });
      const leave = await s.app.inject({
        method: "POST",
        url: "/api/leave-requests",
        payload: {
          employeeId: emp,
          reason: "개인 사유",
          emergencyContact: "010-0000-0000",
          handoverNote: "",
          items: [{ leaveTypeId: s.id, startAt: "2026-10-05T10:00", endAt: "2026-10-05T19:00" }],
        },
      });
      expect(leave.statusCode).toBe(201);
      const requestId: number = leave.json().request.id;
      await s.app.inject({ method: "POST", url: `/api/leave-requests/${requestId}/print` });
      const printChanged = async () =>
        (await s.app.inject({ method: "GET", url: `/api/leave-requests/${requestId}` })).json().printChanged;
      const remaining = async () =>
        (await s.app.inject({ method: "GET", url: `/api/balances?employeeId=${emp}&year=2026` })).json()[0].remainingMinutes;
      expect(await printChanged()).toBe(false);
      expect(await remaining()).toBe(-480);

      const longer = { balanceMode: "grant_period", validMonths: 12 };
      expect(await s.preview(longer)).toEqual([["홍길동", -480, null, 480, "2027-03-09"]]);
      expect((await s.put(longer)).statusCode).toBe(409);
      expect(await remaining()).toBe(-480);

      const saved = await s.put({ ...longer, confirmRuleChange: true });
      expect(saved.statusCode).toBe(200);
      expect(saved.json()).toMatchObject({ validMonths: 12 });
      expect(await remaining()).toBe(480);
      expect(await printChanged()).toBe(true);
      expect(audits(s.db).map((a) => a.action)).toEqual(["create", "update"]);

      const back = await s.put({ balanceMode: "grant_period", validMonths: 6, confirmRuleChange: true });
      expect(back.statusCode).toBe(200);
      expect(await remaining()).toBe(-480);
      expect(await printChanged()).toBe(false);
    });

    it("미리보기도 값 검사 400, 없는 종류 404, 일반 계정 403", async () => {
      const s = await setup("2026-10-01", {});
      const url = `/api/leave-types/${s.id}/rule-preview`;
      const bad = await s.app.inject({ method: "POST", url, payload: body({ balanceMode: "grant_period" }) });
      expect(bad.statusCode).toBe(400);
      const missing = await s.app.inject({ method: "POST", url: "/api/leave-types/999/rule-preview", payload: body() });
      expect(missing.statusCode).toBe(404);
      const member = insertMember(s.db, { loginId: "kim", employeeId: insertEmployee(s.db) });
      s.db.exec("UPDATE members SET must_change_password = 0");
      const denied = await s.app.inject({
        method: "POST",
        url,
        payload: body(),
        headers: { cookie: loginCookie(s.db, member) },
      });
      expect(denied.statusCode).toBe(403);
      expect(denied.json().error).toBe("관리자만 할 수 있습니다.");
    });
  });

  it("비활성화·활성화, 이미 그 상태면 409, 이력 기록", async () => {
    const { app, db } = await createTestApp();
    const id = insertLeaveType(db);
    const off = await app.inject({ method: "POST", url: `/api/leave-types/${id}/deactivate` });
    expect(off.statusCode).toBe(200);
    expect(off.json().active).toBe(false);
    expect((await app.inject({ method: "POST", url: `/api/leave-types/${id}/deactivate` })).statusCode).toBe(409);
    expect((await app.inject({ method: "POST", url: `/api/leave-types/${id}/activate` })).json().active).toBe(true);
    expect((await app.inject({ method: "POST", url: `/api/leave-types/${id}/activate` })).statusCode).toBe(409);
    expect((await app.inject({ method: "POST", url: "/api/leave-types/999/deactivate" })).statusCode).toBe(404);
    expect(audits(db).map((l) => l.action)).toEqual(["deactivate", "activate"]);
  });

  it("순서 바꾸기: 비활성 포함 전부를 1부터 다시 매김, 영구 삭제된 종류는 그대로, 목록이 다르면 409", async () => {
    const { app, db } = await createTestApp();
    const annual = insertLeaveType(db, { name: "연차", sortOrder: 1 });
    const sick = insertLeaveType(db, { name: "병가", sortOrder: 1 });
    const off = insertLeaveType(db, { name: "공가", sortOrder: 5, active: false });
    const gone = insertLeaveType(db, { name: "옛휴가", sortOrder: 7, active: false });
    execute(db, "UPDATE leave_types SET deleted = 1 WHERE id = ?", [gone]);
    const order = (ids: number[]) => app.inject({ method: "PUT", url: "/api/leave-types/order", payload: { ids } });

    const res = await order([off, sick, annual]);
    expect(res.statusCode).toBe(200);
    expect(res.json().map((t: { name: string; sortOrder: number }) => [t.name, t.sortOrder])).toEqual([
      ["공가", 1],
      ["병가", 2],
      ["연차", 3],
    ]);
    expect(queryAll(db, "SELECT sort_order FROM leave_types WHERE id = ?", [gone])).toEqual([{ sort_order: 7 }]);
    expect(audits(db)).toMatchObject([{ action: "update", summary: "휴가 종류 순서 변경" }]);

    // 순서가 그대로면 이력 없음
    expect((await order([off, sick, annual])).statusCode).toBe(200);
    expect(audits(db)).toHaveLength(1);

    // 빠진 종류·겹친 id·영구 삭제된 종류·없는 종류 → 409, 빈 목록 → 400
    for (const ids of [[off, sick], [off, sick, sick], [off, sick, annual, gone], [off, sick, 999]]) {
      expect((await order(ids)).statusCode).toBe(409);
    }
    expect((await order([])).statusCode).toBe(400);
  });

  it("적용 대상: 소속·구분·직원 저장, 전체로 되돌리기, 입력 검사", async () => {
    const { app, db } = await createTestApp();
    insertDepartment(db, "아동사업부", 1);
    insertDepartment(db, "가족사업부", 2);
    const a = insertEmployee(db, { name: "가" });
    const b = insertEmployee(db, { name: "나" });
    insertCategory(db, "사회복무요원", true);
    insertCategory(db, "계약직");
    const target = (over: object = {}) => ({ departments: [], categories: [], employeeIds: [], ...over });
    const res = await app.inject({
      method: "POST",
      url: "/api/leave-types",
      payload: body({ target: target({ departments: ["아동사업부"], categories: ["계약직", "사회복무요원"], employeeIds: [b, a] }) }),
    });
    expect(res.statusCode).toBe(201);
    // 직원은 오름차순
    expect(res.json().target).toEqual({
      departments: ["아동사업부"],
      categories: ["계약직", "사회복무요원"],
      employeeIds: [a, b],
    });
    const id = res.json().id;
    // 생략하면 전체 직원
    const other = await app.inject({ method: "POST", url: "/api/leave-types", payload: body({ name: "병가" }) });
    expect(other.json().target).toBeNull();
    // 소속만 골라도 됨
    const dept = await app.inject({
      method: "PUT",
      url: `/api/leave-types/${id}`,
      payload: body({ target: { departments: ["가족사업부"] } }),
    });
    expect(dept.json().target).toEqual({ departments: ["가족사업부"], categories: [], employeeIds: [] });
    const all = await app.inject({ method: "PUT", url: `/api/leave-types/${id}`, payload: body({ target: null }) });
    expect(all.json().target).toBeNull();
    expect(queryAll(db, "SELECT * FROM leave_type_employees")).toEqual([]);
    for (const bad of [
      target(),
      target({ employeeIds: [a, a] }),
      target({ employeeIds: [999] }),
      target({ departments: ["없는소속"] }),
      target({ categories: ["없는구분"] }),
    ]) {
      const r = await app.inject({ method: "PUT", url: `/api/leave-types/${id}`, payload: body({ target: bad }) });
      expect(r.statusCode).toBe(400);
    }
    // 실패한 수정은 반영 안 됨
    expect((await app.inject({ method: "GET", url: "/api/leave-types" })).json()[0].target).toBeNull();
  });

  it("입력 오류 400", async () => {
    const { app } = await createTestApp();
    for (const payload of [body({ name: "" }), body({ balanceMode: "x" }), body({ sortOrder: -1 })]) {
      expect((await app.inject({ method: "POST", url: "/api/leave-types", payload })).statusCode).toBe(400);
    }
  });
});
