import type { LeaveRequest, LeaveSaveResult, MyNotices, Notices, OvertimeRequest } from "@leave-flow/shared";
import { describe, expect, it } from "vitest";
import { execute } from "../db/index.ts";
import { SYSTEM_KEYS, setValue } from "../services/settings.ts";
import {
  createTestApp,
  insertEmployee,
  insertGrant,
  insertLeaveType,
  insertMember,
  loginCookie,
  updatedAtOf,
} from "../testing.ts";

async function setup() {
  const t = await createTestApp();
  const hong = insertEmployee(t.db, { name: "홍길동" });
  const kim = insertEmployee(t.db, { name: "김철수" });
  const annual = insertLeaveType(t.db, { name: "연차", sortOrder: 1 });
  const comp = insertLeaveType(t.db, { name: "대체휴가", balanceMode: "cumulative", sortOrder: 2 });
  for (const e of [hong, kim]) insertGrant(t.db, { employeeId: e, leaveTypeId: annual, grantDate: "2026-01-01", minutes: 15 * 480 });
  const hongCookie = loginCookie(t.db, insertMember(t.db, { loginId: "hong", employeeId: hong }));

  const post = async <T>(url: string, payload: object = {}) => {
    const res = await t.app.inject({ method: "POST", url, payload });
    expect(res.statusCode, `${url} ${res.body}`).toBeLessThan(300);
    return res.json<T>();
  };
  const leaveBody = (employeeId: number, leaveTypeId: number, date: string) => ({
    employeeId,
    items: [{ leaveTypeId, startAt: `${date}T10:00`, endAt: `${date}T19:00` }],
    reason: "개인 사유",
    emergencyContact: "010-1234-5678",
    handoverNote: "",
  });
  const leave = async (employeeId: number, date: string, leaveTypeId = annual) =>
    (await post<LeaveSaveResult>("/api/leave-requests", leaveBody(employeeId, leaveTypeId, date))).request.id;
  const overtime = async (employeeIds: number[], date: string, submittedOn?: string) =>
    (
      await post<OvertimeRequest>("/api/overtime", {
        kind: "general",
        targets: employeeIds.map((employeeId) => ({ employeeId, leaveTypeId: comp, minutes: 120 })),
        workStartAt: `${date}T19:00`,
        workEndAt: `${date}T21:00`,
        cumulativeNote: "",
        category: "special_work",
        categoryOther: "",
        workDetails: "행사 준비",
        submittedOn,
      })
    ).id;
  const mine = async (cookie = hongCookie) => (await t.app.inject({ url: "/api/notices", headers: { cookie } })).json<MyNotices>();
  const everyone = async () => (await t.app.inject({ url: "/api/notices/all" })).json<Notices>();
  const ids = (rows: { id: number }[]) => rows.map((r) => r.id);
  /** 알림 삭제 (cookie 가 없으면 admin) */
  const clear = (kind: "leave-requests" | "overtime", docId: number, cookie?: string) =>
    t.app.inject({
      method: "POST",
      url: `/api/${kind}/${docId}/clear-notice`,
      payload: { baseUpdatedAt: updatedAtOf(t.db, kind === "overtime" ? "overtime_requests" : "leave_requests", docId) },
      headers: cookie ? { cookie } : {},
    });
  return { ...t, clear, hong, kim, annual, comp, hongCookie, post, leaveBody, leave, overtime, mine, everyone, ids };
}

describe("알림", () => {
  it("본인 것만: 출력 안 했거나 출력한 뒤 바뀐 휴가원·시간외근무 (바뀐 것 먼저), 출력하거나 취소하면 빠짐", async () => {
    const s = await setup();
    const old = await s.leave(s.hong, "2026-09-01");
    const next = await s.leave(s.hong, "2026-11-02");
    const others = await s.leave(s.kim, "2026-11-03");
    const both = await s.overtime([s.kim, s.hong], "2026-10-12");
    const kimOnly = await s.overtime([s.kim], "2026-10-13");

    let n = await s.mine();
    expect(s.ids(n.leaveRequests)).toEqual([next, old]);
    expect(s.ids(n.overtime)).toEqual([both]);
    const all = await s.everyone();
    expect(s.ids(all.leaveRequests)).toEqual([others, next, old]);
    expect(s.ids(all.overtime)).toEqual([kimOnly, both]);

    await s.post(`/api/leave-requests/${old}/print`);
    await s.post(`/api/leave-requests/${next}/print`);
    await s.post(`/api/overtime/${both}/print`);
    n = await s.mine();
    expect([n.leaveRequests, n.overtime]).toEqual([[], []]);

    // 출력한 뒤 수정 → 출력 안 한 것보다 먼저
    const fresh = await s.leave(s.hong, "2026-12-01");
    s.setToday("2026-10-20");
    const res = await s.app.inject({
      method: "PUT",
      url: `/api/leave-requests/${old}`,
      payload: { ...s.leaveBody(s.hong, s.annual, "2026-09-02"), baseUpdatedAt: updatedAtOf(s.db, "leave_requests", old) },
    });
    expect(res.statusCode).toBe(200);
    expect(s.ids((await s.mine()).leaveRequests)).toEqual([old, fresh]);

    await s.post(`/api/leave-requests/${old}/cancel`);
    // 취소한 것은 빠지고, 뒤에 낸 휴가원(next)은 휴가현황이 바뀜
    expect(s.ids((await s.mine()).leaveRequests)).toEqual([next, fresh]);
  });

  it("출력한 뒤 휴가현황이 바뀐 휴가원도 알림", async () => {
    const s = await setup();
    const first = await s.leave(s.hong, "2026-10-26");
    const later = await s.leave(s.hong, "2026-10-28");
    await s.post(`/api/leave-requests/${first}/print`);
    await s.post(`/api/leave-requests/${later}/print`);
    await s.post(`/api/leave-requests/${first}/cancel`);
    const { leaveRequests } = await s.mine();
    expect(leaveRequests).toMatchObject([{ id: later, printChanged: true }]);
  });

  it("출력 안 함 알림 삭제: 출력 기록은 만들지 않고 알림만 사라짐, 이력에 남고 고치면 다시 알림", async () => {
    const s = await setup();
    const id = await s.leave(s.hong, "2026-09-01");
    const doc = await s.overtime([s.hong], "2026-10-12");
    const clear = <T>(kind: "leave-requests" | "overtime", docId: number) => s.clear(kind, docId, s.hongCookie).then((r) => r.json<T>());

    expect(await clear<LeaveRequest>("leave-requests", id)).toMatchObject({ lastPrintedAt: null, printChanged: false });
    expect(await clear<OvertimeRequest>("overtime", doc)).toMatchObject({ lastPrintedAt: null, submittedOn: null });
    let n = await s.mine();
    expect([n.leaveRequests, n.overtime]).toEqual([[], []]);
    const logs = (await s.app.inject({ url: "/api/audit-logs?action=clear_notice" })).json<{ rows: { summary: string }[] }>().rows;
    expect(logs).toHaveLength(2);
    for (const log of logs) expect(log.summary).toContain("'출력 안 함' 알림 삭제");

    // 견줄 종이가 없으므로 부여가 바뀌어도 휴가현황 바뀜으로 알리지 않음
    insertGrant(s.db, { employeeId: s.hong, leaveTypeId: s.annual, grantDate: "2026-02-01", minutes: 480 });
    expect((await s.mine()).leaveRequests).toEqual([]);

    s.setToday("2026-10-20");
    await s.app.inject({
      method: "PUT",
      url: `/api/leave-requests/${id}/applied-on`,
      payload: { appliedOn: "2026-09-01", baseUpdatedAt: updatedAtOf(s.db, "leave_requests", id) },
    });
    n = await s.mine();
    expect(s.ids(n.leaveRequests)).toEqual([id]);
  });

  it("출력 안 함 알림 한 번에 삭제: 출력한 뒤 바뀐 문서와 그사이 고친 문서는 남김, 남의 휴가원은 거절", async () => {
    const s = await setup();
    const changed = await s.leave(s.hong, "2026-09-01");
    await s.post(`/api/leave-requests/${changed}/print`);
    const a = await s.leave(s.hong, "2026-10-26");
    const b = await s.leave(s.hong, "2026-10-28");
    const others = await s.leave(s.kim, "2026-11-03");
    const doc = await s.overtime([s.kim, s.hong], "2026-10-12");
    const later = await s.overtime([s.hong], "2026-10-13");
    s.setToday("2026-10-20");
    const editDate = (id: number) =>
      s.app.inject({
        method: "PUT",
        url: `/api/leave-requests/${id}/applied-on`,
        payload: { appliedOn: "2026-08-01", baseUpdatedAt: updatedAtOf(s.db, "leave_requests", id) },
      });
    await editDate(changed);

    const refs = (rows: { id: number; updatedAt: string }[]) => rows.map((r) => ({ id: r.id, baseUpdatedAt: r.updatedAt }));
    const clear = (kind: "leave-requests" | "overtime", docs: object[], cookie = s.hongCookie) =>
      s.app.inject({ method: "POST", url: `/api/${kind}/clear-unprinted`, payload: { docs }, headers: { cookie } });
    const before = await s.mine();
    expect(s.ids(before.leaveRequests)).toEqual([changed, b, a]);

    // 남의 휴가원이 섞이면 아무것도 지우지 않음
    expect((await clear("leave-requests", refs((await s.everyone()).leaveRequests))).statusCode).toBe(403);
    expect((await clear("leave-requests", [])).statusCode).toBe(400);
    expect(s.ids((await s.mine()).leaveRequests)).toEqual([changed, b, a]);

    // 목록을 본 뒤에 b 를 고침 → a 만 지움
    s.setToday("2026-10-21");
    await editDate(b);
    expect((await clear("leave-requests", refs(before.leaveRequests))).json()).toEqual({ cleared: 1 });
    expect(s.ids((await s.mine()).leaveRequests)).toEqual([changed, b]);

    await s.post(`/api/overtime/${later}/cancel`);
    expect((await clear("overtime", refs(before.overtime))).json()).toEqual({ cleared: 1 });
    expect((await s.mine()).overtime).toEqual([]);
    // 관리자의 알림은 그대로
    const all = await s.everyone();
    expect(s.ids(all.overtime)).toEqual([doc]);
    expect(s.ids(all.leaveRequests)).toEqual([changed, others, b, a]);

    const logs = (await s.app.inject({ url: "/api/audit-logs?action=clear_notice" })).json<{
      rows: { entity: string; entityId: number }[];
    }>().rows;
    expect(logs.map((l) => [l.entity, l.entityId])).toEqual([
      ["overtime_request", doc],
      ["leave_request", a],
    ]);
  });

  it("알림은 삭제한 사람에게서만 사라짐: 관리자가 지우든 직원이 지우든 다른 사람의 알림은 그대로 (하나씩·한 번에)", async () => {
    const s = await setup();
    const boss = loginCookie(s.db, insertMember(s.db, { loginId: "boss", isAdmin: true }));
    const all = async (cookie: string) => (await s.app.inject({ url: "/api/notices/all", headers: { cookie } })).json<Notices>();
    const kimCookie = loginCookie(s.db, insertMember(s.db, { loginId: "kim", employeeId: s.kim }));
    const a = await s.leave(s.hong, "2026-10-26");
    const b = await s.leave(s.hong, "2026-10-28");
    const doc = await s.overtime([s.kim, s.hong], "2026-10-12");
    const later = await s.overtime([s.hong], "2026-10-13");

    expect((await s.clear("leave-requests", a)).json<LeaveRequest>().noticeClearedAt).not.toBeNull();
    expect((await s.clear("overtime", later)).json<OvertimeRequest>().noticeClearedAt).not.toBeNull();
    let mine = await s.everyone();
    expect([s.ids(mine.leaveRequests), s.ids(mine.overtime)]).toEqual([[b], [doc]]);
    const refs = (rows: { id: number; updatedAt: string }[]) => rows.map((r) => ({ id: r.id, baseUpdatedAt: r.updatedAt }));
    expect(await s.post("/api/leave-requests/clear-unprinted", { docs: refs(mine.leaveRequests) })).toEqual({ cleared: 1 });
    expect(await s.post("/api/overtime/clear-unprinted", { docs: refs(mine.overtime) })).toEqual({ cleared: 1 });
    mine = await s.everyone();
    expect([mine.leaveRequests, mine.overtime]).toEqual([[], []]);

    for (const n of [await s.mine(), await all(boss)]) {
      expect([s.ids(n.leaveRequests), s.ids(n.overtime)]).toEqual([[b, a], [later, doc]]);
    }
    expect(s.ids((await s.mine(kimCookie)).overtime)).toEqual([doc]);

    // 직원이 삭제해도 관리자와 시간외근무의 다른 대상자에게는 남음
    expect((await s.clear("leave-requests", a, s.hongCookie)).json<LeaveRequest>().noticeClearedAt).not.toBeNull();
    expect((await s.clear("overtime", doc, s.hongCookie)).json<OvertimeRequest>().noticeClearedAt).not.toBeNull();
    const hongs = await s.mine();
    expect([s.ids(hongs.leaveRequests), s.ids(hongs.overtime)]).toEqual([[b], [later]]);
    const bosses = await all(boss);
    expect([s.ids(bosses.leaveRequests), s.ids(bosses.overtime)]).toEqual([[b, a], [later, doc]]);
    expect(s.ids((await s.mine(kimCookie)).overtime)).toEqual([doc]);

    // 고치면 삭제한 관리자에게도 다시 알림
    s.setToday("2026-10-20");
    await s.app.inject({
      method: "PUT",
      url: `/api/leave-requests/${b}/applied-on`,
      payload: { appliedOn: "2026-10-20", baseUpdatedAt: updatedAtOf(s.db, "leave_requests", b) },
    });
    expect(s.ids((await s.everyone()).leaveRequests)).toEqual([b]);
  });

  it("출력한 뒤 바뀐 문서도 삭제한 사람에게서만 사라지고, 또 바뀌거나 다시 출력하면 새로 셈", async () => {
    const s = await setup();
    const first = await s.leave(s.hong, "2026-10-26");
    const middle = await s.leave(s.hong, "2026-10-27");
    const later = await s.leave(s.hong, "2026-10-28");
    for (const id of [first, middle, later]) await s.post(`/api/leave-requests/${id}/print`);
    await s.post(`/api/leave-requests/${first}/cancel`);
    const views = async () => [s.ids((await s.everyone()).leaveRequests), s.ids((await s.mine()).leaveRequests)];
    expect(await views()).toEqual([[later, middle], [later, middle]]);

    expect((await s.clear("leave-requests", later)).json<LeaveRequest>().printChanged).toBe(false);
    expect(await views()).toEqual([[middle], [later, middle]]);
    // 삭제한 뒤 숫자가 또 바뀌면 다시
    await s.post(`/api/leave-requests/${middle}/cancel`);
    expect(await views()).toEqual([[later], [later]]);
    // 직원이 삭제해도 관리자에게는 남음
    expect((await s.clear("leave-requests", later, s.hongCookie)).json<LeaveRequest>().printChanged).toBe(false);
    expect(await views()).toEqual([[later], []]);
    // 다시 출력하면 모두 풀리고, 그 뒤의 변화는 모두에게
    await s.post(`/api/leave-requests/${later}/print`);
    expect(await views()).toEqual([[], []]);
    await s.post(`/api/leave-requests/${middle}/restore`);
    expect(await views()).toEqual([[later, middle], [later, middle]]);
  });

  it("잔여 부족(먼저)과 60일 안 소멸", async () => {
    const s = await setup();
    const typeIds = (n: Notices) => n.balances.map((b) => [b.employee.id, b.row.leaveTypeId]);
    // 연도별은 12월 31일 소멸 → 60일 전인 11월 1일부터
    s.setToday("2026-10-31");
    expect(typeIds(await s.mine())).toEqual([]);
    s.setToday("2026-11-01");
    expect(typeIds(await s.mine())).toEqual([[s.hong, s.annual]]);

    // 대체휴가: 부여 없이 씀 → 부족
    await s.leave(s.hong, "2026-11-03", s.comp);
    const { balances } = await s.mine();
    expect(balances.map((b) => [b.row.leaveTypeId, b.row.remainingMinutes])).toEqual([
      [s.comp, -480],
      [s.annual, 15 * 480],
    ]);
    expect(typeIds(await s.everyone())).toEqual([
      [s.hong, s.comp],
      [s.kim, s.annual],
      [s.hong, s.annual],
    ]);
  });

  it("정한 날짜 소멸은 1월 1일~소멸일에도 지금 쓰는 기간으로 봄", async () => {
    const s = await setup();
    execute(s.db, "UPDATE leave_types SET balance_mode = 'expire_date', expire_month = 2, expire_day = 28 WHERE id = ?", [s.annual]);
    s.setToday("2027-01-15");
    await s.leave(s.hong, "2027-01-20", s.comp);
    // 2026.1.1. 부여는 2025년 기간(~2026.2.28.) 것이라 지금 기간(2026.3.1.~2027.2.28.)에는 부여를 따로 넣음
    insertGrant(s.db, { employeeId: s.hong, leaveTypeId: s.annual, grantDate: "2026-03-01", minutes: 480 });
    const { balances } = await s.mine();
    expect(balances.map((b) => b.row)).toMatchObject([
      { leaveTypeId: s.comp, remainingMinutes: -480 },
      { leaveTypeId: s.annual, year: 2026, remainingMinutes: 480, nextExpiry: { date: "2027-02-28", minutes: 480 } },
    ]);
  });

  it("전체 알림과 백업 오류는 관리자만, 비활성 직원은 뺌", async () => {
    const s = await setup();
    setValue(s.db, SYSTEM_KEYS.lastBackupError, "NAS 복사 실패");
    await s.leave(s.kim, "2026-11-03");
    expect((await s.app.inject({ url: "/api/notices/all", headers: { cookie: s.hongCookie } })).statusCode).toBe(403);
    expect((await s.mine()).backupError).toBeNull();

    // admin 은 직원과 연결되지 않아 본인 알림이 없음
    const admin = (await s.app.inject({ url: "/api/notices" })).json<MyNotices>();
    expect(admin).toEqual({
      leaveRequests: [],
      overtime: [],
      balances: [],
      backupError: "NAS 복사 실패",
      dueGrants: 0,
      unseenGrants: 0,
    });

    expect((await s.everyone()).leaveRequests).toHaveLength(1);
    execute(s.db, "UPDATE employees SET active = 0 WHERE id = ?", [s.kim]);
    expect((await s.everyone()).leaveRequests).toHaveLength(0);
  });
});
