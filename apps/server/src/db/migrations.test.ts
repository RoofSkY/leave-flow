import { mkdtempSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { formatPeriod } from "@leave-flow/shared";
import { describe, expect, it } from "vitest";
import { getLeaveRequest } from "../services/queries.ts";
import { insertEmployee, insertGrant, insertLeaveType } from "../testing.ts";
import { execute, openDatabase, queryAll } from "./index.ts";

describe("마이그레이션 v13 members_by_admin", () => {
  it("가입 신청(수락 전)과 접속 코드를 지우고, admin 계정을 표시하고, 가입 수락·거절 기록은 계정 추가·삭제로", () => {
    const file = path.join(mkdtempSync(path.join(os.tmpdir(), "leave-flow-migration-")), "leave-flow.db");
    let db = openDatabase(file);
    const hong = insertEmployee(db, { name: "홍길동" });
    const kim = insertEmployee(db, { name: "김철수" });

    // v12 까지만 적용된 DB처럼 만든 뒤 다시 열어 v13 을 적용
    db.exec(`ALTER TABLE members DROP COLUMN is_super;
      ALTER TABLE members ADD COLUMN status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('pending', 'active'));
      ALTER TABLE members ADD COLUMN signup_contact TEXT NOT NULL DEFAULT '';`);
    const member = (loginId: string, employeeId: number, status: string) =>
      execute(
        db,
        `INSERT INTO members (login_id, password_hash, employee_id, status, created_at, updated_at)
         VALUES (?, 'none', ?, ?, '2026-12-18 09:00:00', '2026-12-18 09:00:00')`,
        [loginId, employeeId, status],
      );
    member("hong", hong, "active");
    member("kim", kim, "pending");
    execute(db, "INSERT INTO settings (key, value) VALUES ('auth.accessCode', '\"1234\"'), ('auth.secret', '\"x\"')");
    for (const action of ["approve", "reject"]) {
      execute(
        db,
        "INSERT INTO audit_logs (at, ip, entity, action, summary) VALUES ('2026-12-18 09:00:00', '', 'member', ?, '')",
        [action],
      );
    }
    execute(db, "DELETE FROM schema_migrations WHERE version = 13");
    db.close();
    db = openDatabase(file);
    try {
      expect(queryAll(db, "SELECT login_id, is_super FROM members ORDER BY id")).toEqual([
        { login_id: "admin", is_super: 1 },
        { login_id: "hong", is_super: 0 },
      ]);
      expect(queryAll(db, "SELECT key FROM settings WHERE key LIKE 'auth.%'")).toEqual([]);
      expect(queryAll(db, "SELECT action FROM audit_logs WHERE entity = 'member' ORDER BY id")).toEqual([
        { action: "create" },
        { action: "delete" },
      ]);
    } finally {
      db.close();
    }
  });
});

describe("마이그레이션 v11 print_snapshot", () => {
  it("출력한 휴가원의 숫자를 지금 계산 그대로 저장 (사용 시간은 바꾸지 않음), 그 뒤 숫자가 바뀌면 휴가현황 바뀜", () => {
    const file = path.join(mkdtempSync(path.join(os.tmpdir(), "leave-flow-migration-")), "leave-flow.db");
    let db = openDatabase(file);
    const hong = insertEmployee(db, { name: "홍길동" }); // 10:00~19:00
    const annual = insertLeaveType(db, { name: "연차" });
    insertGrant(db, { employeeId: hong, leaveTypeId: annual, grantDate: "2026-01-01", minutes: 15 * 480 });
    const request = (printed: boolean) =>
      execute(
        db,
        `INSERT INTO leave_requests (employee_id, employee_name, department, applied_on, work_days, work_start, work_end,
           last_printed_at, created_at, updated_at)
         VALUES (?, '홍길동', '', '2026-10-01', '[1,2,3,4,5]', '10:00', '19:00', ?, '2026-10-01 09:00:00', '2026-10-01 09:00:00')`,
        [hong, printed ? "2026-10-01 10:00:00" : null],
      ).lastInsertRowid;
    const item = (requestId: number, startAt: string, endAt: string, minutes: number) =>
      execute(
        db,
        `INSERT INTO leave_request_items (request_id, leave_type_id, start_at, end_at, minutes, minutes_by_year, minutes_by_date)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
        [requestId, annual, startAt, endAt, minutes, JSON.stringify({ "2026": minutes }), JSON.stringify({ [startAt.slice(0, 10)]: minutes })],
      );
    const a = request(true);
    item(a, "2026-10-05T15:00", "2026-10-05T19:00", 240);
    const b = request(true);
    item(b, "2026-10-08T10:00", "2026-10-08T19:00", 480);
    const c = request(false);
    item(c, "2026-10-09T10:00", "2026-10-09T12:00", 120);

    // v10 까지만 적용된 DB처럼 만든 뒤 다시 열어 v11 을 적용
    db.exec("ALTER TABLE leave_requests DROP COLUMN print_snapshot");
    execute(db, "DELETE FROM schema_migrations WHERE version = 11");
    db.close();
    db = openDatabase(file);
    try {
      expect(queryAll(db, "SELECT minutes FROM leave_request_items ORDER BY id").map((r) => r.minutes)).toEqual([240, 480, 120]);
      expect(queryAll(db, "SELECT id FROM leave_requests WHERE print_snapshot IS NOT NULL").map((r) => r.id)).toEqual([a, b]);
      expect(getLeaveRequest(db, a)).toMatchObject({ printChanged: false, updatedAt: "2026-10-01 09:00:00" });
      expect(getLeaveRequest(db, b)?.printChanged).toBe(false);
      expect(queryAll(db, "SELECT id FROM audit_logs")).toEqual([]);
      // 먼저 낸 a를 취소하면 b 양식의 휴가현황 숫자가 달라짐
      execute(db, "UPDATE leave_requests SET status = 'cancelled' WHERE id = ?", [a]);
      expect(getLeaveRequest(db, b)?.printChanged).toBe(true);
    } finally {
      db.close();
    }
  });
});

describe("마이그레이션 v10 lookup_indexes", () => {
  it("휴가 종류 사용 여부·직원별 대상·끝나지 않은 휴가원 조회가 인덱스를 씀", () => {
    const db = openDatabase(":memory:");
    const plan = (sql: string) =>
      queryAll<{ detail: string }>(db, `EXPLAIN QUERY PLAN ${sql}`, ["1"])
        .map((r) => r.detail)
        .join(" / ");
    expect(plan("SELECT 1 FROM leave_request_items WHERE leave_type_id = ?")).toContain("leave_request_items_type");
    expect(plan("SELECT 1 FROM leave_grants WHERE leave_type_id = ?")).toContain("leave_grants_type");
    expect(plan("SELECT 1 FROM opening_balances WHERE leave_type_id = ?")).toContain("opening_balances_type");
    expect(plan("SELECT leave_type_id FROM leave_type_employees WHERE employee_id = ?")).toContain(
      "leave_type_employees_employee",
    );
    expect(plan("SELECT 1 FROM overtime_targets WHERE employee_id = ?")).toContain("overtime_targets_employee");
    expect(plan("SELECT request_id FROM leave_request_items WHERE end_at >= ?")).toContain("leave_request_items_end");
    db.close();
  });
});

describe("마이그레이션 v5 reset_auto_holidays", () => {
  it("올해 이후의 자동 등록 공휴일만 지우고 변경 이력을 남김", () => {
    const file = path.join(mkdtempSync(path.join(os.tmpdir(), "leave-flow-migration-")), "leave-flow.db");
    const year = new Date().getFullYear();
    let db = openDatabase(file);
    const add = (date: string, name: string, kind: string, source: string, active = 1) =>
      execute(
        db,
        "INSERT INTO holidays (date, name, kind, source, active, created_at) VALUES (?, ?, ?, ?, ?, '2026-01-01 00:00:00')",
        [date, name, kind, source, active],
      );
    add(`${year}-02-17`, "설날", "public", "auto");
    add(`${year + 1}-02-06`, "설날", "public", "auto");
    add(`${year}-03-02`, "대체공휴일", "public", "auto", 0);
    add(`${year - 1}-01-01`, "새해첫날", "public", "auto");
    add(`${year}-05-01`, "근로자의 날", "public", "manual");
    add(`${year}-10-20`, "체육대회", "center", "manual");
    // v4 까지만 적용된 DB처럼 만든 뒤 다시 열어 v5 를 적용
    execute(db, "DELETE FROM schema_migrations WHERE version = 5");
    db.close();
    db = openDatabase(file);
    try {
      expect(queryAll(db, "SELECT date, source, active FROM holidays ORDER BY date").map((r) => ({ ...r }))).toEqual([
        { date: `${year - 1}-01-01`, source: "auto", active: 1 },
        { date: `${year}-03-02`, source: "auto", active: 0 },
        { date: `${year}-05-01`, source: "manual", active: 1 },
        { date: `${year}-10-20`, source: "manual", active: 1 },
      ]);
      expect(queryAll(db, "SELECT entity, action, summary FROM audit_logs").map((r) => ({ ...r }))).toEqual([
        { entity: "holiday", action: "delete", summary: "예전 자동 등록 공휴일 2건 삭제 (구글 캘린더에서 다시 가져옴)" },
      ]);
    } finally {
      db.close();
    }
  });

  it("지울 공휴일이 없으면 변경 이력도 남기지 않음 (v5)", () => {
    const file = path.join(mkdtempSync(path.join(os.tmpdir(), "leave-flow-migration-")), "leave-flow.db");
    let db = openDatabase(file);
    execute(db, "DELETE FROM schema_migrations WHERE version = 5");
    db.close();
    db = openDatabase(file);
    try {
      expect(queryAll(db, "SELECT version FROM schema_migrations WHERE version = 5")).toHaveLength(1);
      expect(queryAll(db, "SELECT id FROM audit_logs")).toEqual([]);
    } finally {
      db.close();
    }
  });
});

describe("마이그레이션 v8 overtime_grant_date_work_date", () => {
  it("일반 시간외근무 적립의 부여일만 근무일로 옮김 (요원·시상·직접 부여는 그대로)", () => {
    const file = path.join(mkdtempSync(path.join(os.tmpdir(), "leave-flow-migration-")), "leave-flow.db");
    let db = openDatabase(file);
    const emp = Number(
      execute(db, "INSERT INTO employees (name, created_at, updated_at) VALUES ('홍길동', 'x', 'x')").lastInsertRowid,
    );
    const type = Number(
      execute(
        db,
        "INSERT INTO leave_types (name, balance_mode, created_at, updated_at) VALUES ('대체휴가', 'cumulative', 'x', 'x')",
      ).lastInsertRowid,
    );
    const overtime = (kind: string, workStartAt: string | null, submittedOn: string | null, paidOn: string | null) =>
      Number(
        execute(
          db,
          `INSERT INTO overtime_requests (kind, work_start_at, work_end_at, minutes, category, submitted_on, paid_on,
             created_at, updated_at) VALUES (?, ?, ?, 120, 'special_work', ?, ?, 'x', 'x')`,
          [kind, workStartAt, workStartAt, submittedOn, paidOn],
        ).lastInsertRowid,
      );
    const grant = (date: string, source: string, overtimeId: number | null) =>
      execute(
        db,
        `INSERT INTO leave_grants (employee_id, leave_type_id, grant_date, minutes, note, source, overtime_request_id,
           created_at, updated_at) VALUES (?, ?, ?, 120, '', ?, ?, 'x', 'x')`,
        [emp, type, date, source, overtimeId],
      );
    grant("2026-11-27", "overtime", overtime("general", "2026-11-26T19:00", "2026-11-27", null));
    grant("2026-11-30", "overtime", overtime("general", "2025-12-23T19:00", "2026-11-30", null));
    grant("2026-10-15", "overtime", overtime("soldier", null, null, "2026-10-15"));
    grant("2026-01-01", "manual", null);
    // v7 까지만 적용된 DB처럼 만든 뒤 다시 열어 v8 을 적용
    execute(db, "DELETE FROM schema_migrations WHERE version = 8");
    db.close();
    db = openDatabase(file);
    try {
      expect(queryAll(db, "SELECT grant_date, source FROM leave_grants ORDER BY id").map((r) => ({ ...r }))).toEqual([
        { grant_date: "2026-11-26", source: "overtime" },
        { grant_date: "2025-12-23", source: "overtime" },
        { grant_date: "2026-10-15", source: "overtime" },
        { grant_date: "2026-01-01", source: "manual" },
      ]);
    } finally {
      db.close();
    }
  });
});

describe("마이그레이션 v9 overtime_accrue_on_save", () => {
  it("적립되지 않은 신청 상태 일반 신청서를 근무일로 적립 (취소·이미 적립·영구 삭제된 직원은 그대로), 변경 이력 1줄", () => {
    const file = path.join(mkdtempSync(path.join(os.tmpdir(), "leave-flow-migration-")), "leave-flow.db");
    let db = openDatabase(file);
    const employee = (name: string, deleted = 0) =>
      Number(
        execute(db, "INSERT INTO employees (name, deleted, created_at, updated_at) VALUES (?, ?, 'x', 'x')", [name, deleted])
          .lastInsertRowid,
      );
    const hong = employee("홍길동");
    const kim = employee("김철수");
    const gone = employee("삭제됨", 1);
    const type = Number(
      execute(
        db,
        "INSERT INTO leave_types (name, balance_mode, created_at, updated_at) VALUES ('대체휴가', 'cumulative', 'x', 'x')",
      ).lastInsertRowid,
    );
    const overtime = (start: string, end: string, status: string, targets: [number, number][]) => {
      const id = Number(
        execute(
          db,
          `INSERT INTO overtime_requests (kind, work_start_at, work_end_at, minutes, category, status, created_at, updated_at)
           VALUES ('general', ?, ?, 120, 'special_work', ?, 'x', 'x')`,
          [start, end, status],
        ).lastInsertRowid,
      );
      targets.forEach(([employeeId, minutes], i) =>
        execute(
          db,
          `INSERT INTO overtime_targets (overtime_request_id, employee_id, employee_name, minutes, sort_order, leave_type_id)
           VALUES (?, ?, 'x', ?, ?, ?)`,
          [id, employeeId, minutes, i, type],
        ),
      );
      return id;
    };
    const pending = overtime("2026-11-26T19:00", "2026-11-26T21:00", "active", [[kim, 120], [gone, 120], [hong, 120]]);
    const overnight = overtime("2025-12-31T22:00", "2026-01-01T01:00", "active", [[hong, 180]]);
    overtime("2026-11-20T19:00", "2026-11-20T20:00", "cancelled", [[hong, 60]]);
    const accrued = overtime("2026-11-10T10:00", "2026-11-10T12:00", "active", [[hong, 120]]);
    execute(
      db,
      `INSERT INTO leave_grants (employee_id, leave_type_id, grant_date, minutes, note, source, overtime_request_id, created_at, updated_at)
       VALUES (?, ?, '2026-11-10', 120, '기존', 'overtime', ?, 'x', 'x')`,
      [hong, type, accrued],
    );
    // v8 까지만 적용된 DB처럼 만든 뒤 다시 열어 v9 를 적용
    execute(db, "DELETE FROM schema_migrations WHERE version = 9");
    db.close();
    db = openDatabase(file);
    try {
      const rows = queryAll(
        db,
        "SELECT employee_id, grant_date, minutes, note, overtime_request_id FROM leave_grants ORDER BY id",
      ).map((r) => ({ ...r }));
      expect(rows).toEqual([
        { employee_id: hong, grant_date: "2026-11-10", minutes: 120, note: "기존", overtime_request_id: accrued },
        {
          employee_id: kim,
          grant_date: "2026-11-26",
          minutes: 120,
          note: `시간외근무 ${formatPeriod("2026-11-26T19:00", "2026-11-26T21:00")}`,
          overtime_request_id: pending,
        },
        {
          employee_id: hong,
          grant_date: "2026-11-26",
          minutes: 120,
          note: `시간외근무 ${formatPeriod("2026-11-26T19:00", "2026-11-26T21:00")}`,
          overtime_request_id: pending,
        },
        {
          employee_id: hong,
          grant_date: "2025-12-31",
          minutes: 180,
          note: `시간외근무 ${formatPeriod("2025-12-31T22:00", "2026-01-01T01:00")}`,
          overtime_request_id: overnight,
        },
      ]);
      expect(queryAll(db, "SELECT entity, action, summary FROM audit_logs").map((r) => ({ ...r }))).toEqual([
        { entity: "overtime_request", action: "accrue", summary: "미제출 시간외근무 신청서 2건 적립 (적립 시점을 저장할 때로 바꿈)" },
      ]);
    } finally {
      db.close();
    }
  });
});
