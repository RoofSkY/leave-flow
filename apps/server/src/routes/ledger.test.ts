import { describe, expect, it } from "vitest";
import type { EmployeeLedger, LedgerEntry } from "@leave-flow/shared";
import { execute, type Db } from "../db/index.ts";
import { createTestApp, insertEmployee, insertGrant, insertLeaveType } from "../testing.ts";

/** 신청 상태 휴가원 + 항목 하나 (날짜별 사용 {"2026-05-04": 480}) */
function insertLeave(
  db: Db,
  employeeId: number,
  leaveTypeId: number,
  byDate: Record<string, number>,
  opts: { reason?: string; noDeduct?: boolean } = {},
): number {
  const dates = Object.keys(byDate).sort();
  const byYear: Record<string, number> = {};
  for (const [d, m] of Object.entries(byDate)) byYear[d.slice(0, 4)] = (byYear[d.slice(0, 4)] ?? 0) + m;
  const total = Object.values(byDate).reduce((s, m) => s + m, 0);
  const rid = execute(
    db,
    `INSERT INTO leave_requests (employee_id, employee_name, department, applied_on, work_days, work_start, work_end,
       reason, no_deduct, status, created_at, updated_at)
     VALUES (?, 'x', '', '2026-01-01', '[1,2,3,4,5]', '10:00', '19:00', ?, ?, 'active', 'x', 'x')`,
    [employeeId, opts.reason ?? "", opts.noDeduct ? 1 : 0],
  ).lastInsertRowid;
  execute(
    db,
    `INSERT INTO leave_request_items (request_id, leave_type_id, start_at, end_at, minutes, minutes_by_year, minutes_by_date)
     VALUES (?, ?, ?, ?, ?, ?, ?)`,
    [rid, leaveTypeId, `${dates[0]}T10:00`, `${dates.at(-1)}T19:00`, total, JSON.stringify(byYear), JSON.stringify(byDate)],
  );
  return rid;
}

function insertTypeWith(db: Db, name: string, mode: "expire_date" | "grant_period", extra: { month?: number; day?: number; validMonths?: number }) {
  return execute(
    db,
    `INSERT INTO leave_types (name, deducts, balance_mode, expire_month, expire_day, valid_months, sort_order, created_at, updated_at)
     VALUES (?, 1, ?, ?, ?, ?, 9, 'x', 'x')`,
    [name, mode, extra.month ?? null, extra.day ?? null, extra.validMonths ?? null],
  ).lastInsertRowid;
}

const get = async (app: Awaited<ReturnType<typeof createTestApp>>["app"], qs: string) => {
  const res = await app.inject({ method: "GET", url: `/api/balances/ledger${qs}` });
  return { status: res.statusCode, body: res.json() as EmployeeLedger };
};

/** 종류마다 누계 끝값 = 그 해 잔여 (잔여 계산과 같은 규칙인지) */
function expectRunningMatchesBalances(ledger: EmployeeLedger) {
  for (const t of ledger.types) {
    if (t.carryMinutes === null) continue;
    const counted = ledger.entries.filter((e) => e.leaveTypeId === t.leaveTypeId && e.balanceAfter !== null);
    const last = counted.at(-1)?.balanceAfter ?? t.carryMinutes;
    expect(last).toBe(ledger.balances.find((b) => b.leaveTypeId === t.leaveTypeId)!.remainingMinutes);
  }
}

const brief = (e: LedgerEntry) => [e.date, e.kind, e.grantedMinutes, e.usedMinutes, e.excluded, e.balanceAfter];

describe("GET /api/balances/ledger", () => {
  it("연도별: 기존 잔여 기준일자까지는 입력에 포함, 미차감은 빼고 날짜순 누계. 누적: 지난해까지 잔여부터", async () => {
    const { app, db } = await createTestApp();
    const hong = insertEmployee(db, { name: "홍길동" });
    const annual = insertLeaveType(db, { name: "연차", sortOrder: 1 });
    const comp = insertLeaveType(db, { name: "대체", balanceMode: "cumulative", sortOrder: 2 });

    insertGrant(db, { employeeId: hong, leaveTypeId: annual, grantDate: "2026-01-01", minutes: 7200 });
    execute(
      db,
      `INSERT INTO opening_balances (employee_id, leave_type_id, year, base_date, total_granted_minutes, remaining_minutes,
         used_minutes, created_at, updated_at) VALUES (?, ?, 2026, '2026-03-31', 7200, 6240, 960, 'x', 'x')`,
      [hong, annual],
    );
    insertLeave(db, hong, annual, { "2026-02-10": 480 });
    const may = insertLeave(db, hong, annual, { "2026-05-04": 480 }, { reason: "개인일정" });
    insertLeave(db, hong, annual, { "2026-06-01": 480 }, { noDeduct: true });
    insertGrant(db, { employeeId: hong, leaveTypeId: annual, grantDate: "2026-07-01", minutes: 480, note: "포상" });
    insertLeave(db, hong, annual, { "2025-12-30": 480 }); // 지난해 → 빠짐

    insertGrant(db, { employeeId: hong, leaveTypeId: comp, grantDate: "2025-06-01", minutes: 180 });
    insertLeave(db, hong, comp, { "2025-08-01": 60 });
    insertGrant(db, { employeeId: hong, leaveTypeId: comp, grantDate: "2026-02-01", minutes: 120 });
    insertLeave(db, hong, comp, { "2026-04-01": 300 });

    const { status, body } = await get(app, `?employeeId=${hong}&year=2026`);
    expect(status).toBe(200);
    expect(body.employee.name).toBe("홍길동");
    expect(body.types).toEqual([
      { leaveTypeId: annual, from: "2026-01-01", to: "2026-12-31", carryMinutes: 0 },
      { leaveTypeId: comp, from: "2026-01-01", to: "2026-12-31", carryMinutes: 120 },
    ]);
    expect(body.entries.filter((e) => e.leaveTypeId === annual).map(brief)).toEqual([
      ["2026-01-01", "grant", 7200, 0, "covered", null],
      ["2026-02-10", "leave", 0, 480, "covered", null],
      ["2026-03-31", "opening", 7200, 960, null, 6240],
      ["2026-05-04", "leave", 0, 480, null, 5760],
      ["2026-06-01", "leave", 0, 480, "no_deduct", null],
      ["2026-07-01", "grant", 480, 0, null, 6240],
    ]);
    expect(body.entries.find((e) => e.requestId === may)).toMatchObject({
      note: "개인일정",
      startAt: "2026-05-04T10:00",
      endAt: "2026-05-04T19:00",
    });
    expect(body.entries.filter((e) => e.leaveTypeId === comp).map(brief)).toEqual([
      ["2026-02-01", "grant", 120, 0, null, 240],
      ["2026-04-01", "leave", 0, 300, null, -60],
    ]);
    // 종류를 섞어도 날짜순
    expect(body.entries.map((e) => e.date)).toEqual([...body.entries.map((e) => e.date)].sort());
    expectRunningMatchesBalances(body);
  });

  it("정한 날짜 소멸은 그 해 시작 기간, 부여 후 기간 소멸은 누계 없이 소멸일", async () => {
    const { app, db } = await createTestApp();
    const kim = insertEmployee(db, { name: "김요원" });
    const fixed = insertTypeWith(db, "연가", "expire_date", { month: 2, day: 28 });
    const lot = insertTypeWith(db, "대체(6개월)", "grant_period", { validMonths: 6 });
    insertGrant(db, { employeeId: kim, leaveTypeId: fixed, grantDate: "2026-03-01", minutes: 4800 });
    insertLeave(db, kim, fixed, { "2026-02-10": 480 }); // 앞 기간
    insertLeave(db, kim, fixed, { "2027-01-05": 480 }); // 다음 해지만 같은 기간
    insertGrant(db, { employeeId: kim, leaveTypeId: lot, grantDate: "2026-01-10", minutes: 300 });
    insertLeave(db, kim, lot, { "2026-02-02": 60 });

    const { body } = await get(app, `?employeeId=${kim}&year=2026`);
    expect(body.types.find((t) => t.leaveTypeId === fixed)).toEqual({
      leaveTypeId: fixed,
      from: "2026-03-01",
      to: "2027-02-28",
      carryMinutes: 0,
    });
    expect(body.entries.filter((e) => e.leaveTypeId === fixed).map(brief)).toEqual([
      ["2026-03-01", "grant", 4800, 0, null, 4800],
      ["2027-01-05", "leave", 0, 480, null, 4320],
    ]);
    expect(body.types.find((t) => t.leaveTypeId === lot)!.carryMinutes).toBeNull();
    const lotRows = body.entries.filter((e) => e.leaveTypeId === lot);
    expect(lotRows.map(brief)).toEqual([
      ["2026-01-10", "grant", 300, 0, null, null],
      ["2026-02-02", "leave", 0, 60, null, null],
    ]);
    expect(lotRows[0]!.expiresOn).toBe("2026-07-09");
    expectRunningMatchesBalances(body);
  });

  it("직원이 없으면 400·404", async () => {
    const { app } = await createTestApp();
    expect((await get(app, "")).status).toBe(400);
    expect((await get(app, "?employeeId=999")).status).toBe(404);
  });
});

describe("GET /api/balances/ledger 경계", () => {
  it("기존 잔여 기준일자에 걸친 휴가는 기준일자 뒤 첫날로 놓여 기존 잔여 줄 다음에 셈", async () => {
    const { app, db } = await createTestApp();
    const hong = insertEmployee(db, { name: "홍길동" });
    const annual = insertLeaveType(db, { name: "연차" });
    insertGrant(db, { employeeId: hong, leaveTypeId: annual, grantDate: "2026-01-01", minutes: 7200 });
    execute(
      db,
      `INSERT INTO opening_balances (employee_id, leave_type_id, year, base_date, total_granted_minutes, remaining_minutes,
         used_minutes, created_at, updated_at) VALUES (?, ?, 2026, '2026-03-05', 7200, 6240, 960, 'x', 'x')`,
      [hong, annual],
    );
    insertLeave(db, hong, annual, { "2026-03-04": 480, "2026-03-05": 480, "2026-03-06": 480 });
    const { body } = await get(app, `?employeeId=${hong}&year=2026`);
    expect(body.entries.map(brief)).toEqual([
      ["2026-01-01", "grant", 7200, 0, "covered", null],
      ["2026-03-05", "opening", 7200, 960, null, 6240],
      ["2026-03-06", "leave", 0, 480, null, 5760],
    ]);
    expectRunningMatchesBalances(body);
  });

  it("부여 후 기간 소멸: 그 해에 쓸 수 있는 지난해 부여와 그 부여에서 쓴 지난해 휴가도 보임", async () => {
    const { app, db } = await createTestApp();
    const kim = insertEmployee(db, { name: "김요원" });
    const lot = insertTypeWith(db, "연가(24개월)", "grant_period", { validMonths: 24 });
    insertGrant(db, { employeeId: kim, leaveTypeId: lot, grantDate: "2025-09-01", minutes: 7200 });
    insertGrant(db, { employeeId: kim, leaveTypeId: lot, grantDate: "2023-01-02", minutes: 480 }); // 2024-12-31 에 소멸 → 안 보임
    insertLeave(db, kim, lot, { "2025-10-01": 480 });
    insertLeave(db, kim, lot, { "2026-02-02": 480 });
    const { body } = await get(app, `?employeeId=${kim}&year=2026`);
    // 오늘(2026-10-19)에 살아 있는 부여의 소멸일 2027-08-31 까지
    expect(body.types).toEqual([{ leaveTypeId: lot, from: "2025-09-01", to: "2027-08-31", carryMinutes: null }]);
    expect(body.entries.map(brief)).toEqual([
      ["2025-09-01", "grant", 7200, 0, null, null],
      ["2025-10-01", "leave", 0, 480, null, null],
      ["2026-02-02", "leave", 0, 480, null, null],
    ]);
    expect(body.entries[0]!.expiresOn).toBe("2027-08-31");
    expect(body.balances[0]).toMatchObject({ grantedMinutes: 7200, usedMinutes: 960, remainingMinutes: 6240 });
  });
});
