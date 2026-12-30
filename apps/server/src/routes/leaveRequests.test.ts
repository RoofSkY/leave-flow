import {
  needsReprint,
  type BalanceRow,
  type LeavePreview,
  type LeavePrintData,
  type LeaveRequest,
  type LeaveSaveResult,
} from "@leave-flow/shared";
import { describe, expect, it } from "vitest";
import { execute, queryAll, queryOne } from "../db/index.ts";
import { ZERO_MINUTES_MESSAGE } from "../services/leaveRequests.ts";
import {
  createTestApp,
  insertCategory,
  insertDepartment,
  insertEmployee,
  insertGrant,
  insertHoliday,
  insertLeaveType,
  updatedAtOf,
} from "../testing.ts";

async function setup() {
  const t = await createTestApp();
  const emp = insertEmployee(t.db, { name: "홍길동", department: "아동사업부" });
  const annual = insertLeaveType(t.db, { name: "연차", sortOrder: 1 });
  const sick = insertLeaveType(t.db, { name: "병가", sortOrder: 2 });
  insertGrant(t.db, { employeeId: emp, leaveTypeId: annual, grantDate: "2026-01-01", minutes: 15 * 480 });

  const body = (items: { leaveTypeId: number; startAt: string; endAt: string }[], extra: object = {}) => ({
    employeeId: emp,
    items,
    reason: "개인 사유",
    emergencyContact: "010-1234-5678",
    handoverNote: "",
    ...extra,
  });
  const create = async (items: { leaveTypeId: number; startAt: string; endAt: string }[], extra: object = {}) =>
    t.app.inject({ method: "POST", url: "/api/leave-requests", payload: body(items, extra) });
  /** 수정 저장: 지금 저장된 수정 일시를 baseUpdatedAt 으로 (payload 로 바꿀 수 있음) */
  const put = (id: number, payload: object) =>
    t.app.inject({
      method: "PUT",
      url: `/api/leave-requests/${id}`,
      payload: { baseUpdatedAt: updatedAtOf(t.db, "leave_requests", id), ...payload },
    });
  /** 제출일만 수정 (지금 저장된 수정 일시를 baseUpdatedAt 으로) */
  const setAppliedOn = (id: number, appliedOn: string) =>
    t.app.inject({
      method: "PUT",
      url: `/api/leave-requests/${id}/applied-on`,
      payload: { appliedOn, baseUpdatedAt: updatedAtOf(t.db, "leave_requests", id) },
    });
  const createOk = async (items: { leaveTypeId: number; startAt: string; endAt: string }[]) => {
    const res = await create(items);
    expect(res.statusCode).toBe(201);
    return res.json<LeaveSaveResult>();
  };
  const audits = (action: string) =>
    queryAll<{ summary: string; employee_id: number; entity_id: number }>(
      t.db,
      "SELECT * FROM audit_logs WHERE entity = 'leave_request' AND action = ?",
      [action],
    );
  return { ...t, emp, annual, sick, body, create, put, setAppliedOn, createOk, audits };
}

describe("휴가원 작성", () => {
  it("저장: 신청 시점 값 보관, 사용 시간 계산, 항목 순서, 변경 이력", async () => {
    const s = await setup();
    const { request, warnings } = await s.createOk([
      { leaveTypeId: s.sick, startAt: "2026-10-01T14:00", endAt: "2026-10-02T19:00" },
      { leaveTypeId: s.annual, startAt: "2026-09-29T10:00", endAt: "2026-09-29T15:00" },
    ]);
    // 병가는 부여가 없음 → 잔여 초과 경고 (저장은 됨)
    expect(warnings).toEqual([
      { code: "over_balance", message: "병가 잔여가 부족합니다. (제출일 2026.10.19. 기준 신청 후 잔여 -1일 5시간)" },
    ]);
    expect(request).toMatchObject({
      employeeId: s.emp,
      employeeName: "홍길동",
      department: "아동사업부",
      appliedOn: "2026-10-19",
      workDays: [1, 2, 3, 4, 5],
      workStart: "10:00",
      workEnd: "19:00",
      reason: "개인 사유",
      emergencyContact: "010-1234-5678",
      status: "active",
      cancelledAt: null,
      totalMinutes: 780 + 240,
    });
    // 입력 순서 유지
    expect(request.items.map((i) => [i.leaveTypeName, i.minutes])).toEqual([
      ["병가", 5 * 60 + 8 * 60],
      ["연차", 4 * 60],
    ]);
    expect(request.items[0]!.minutesByYear).toEqual({ "2026": 780 });
    const log = s.audits("create");
    expect(log).toHaveLength(1);
    expect(log[0]).toMatchObject({ employee_id: s.emp, entity_id: request.id });
    expect(log[0]!.summary).toContain("홍길동 휴가원 작성");

    const balances = (await s.app.inject({ url: `/api/balances?employeeId=${s.emp}&year=2026` })).json();
    expect(balances[0]).toMatchObject({ leaveTypeId: s.annual, usedMinutes: 240, remainingMinutes: 15 * 480 - 240 });
  });

  it("공휴일·휴무일은 사용 시간에서 제외, 0분이면 400", async () => {
    const s = await setup();
    insertHoliday(s.db, { date: "2026-10-05", name: "센터 휴무", kind: "center" });
    const res = await s.create([{ leaveTypeId: s.annual, startAt: "2026-10-05T10:00", endAt: "2026-10-05T19:00" }]);
    expect(res.statusCode).toBe(400);
    expect(res.json().error).toBe(ZERO_MINUTES_MESSAGE);

    const lunch = await s.create([{ leaveTypeId: s.annual, startAt: "2026-10-06T12:00", endAt: "2026-10-06T13:00" }]);
    expect(lunch.statusCode).toBe(400);
    expect(lunch.json().error).toBe(ZERO_MINUTES_MESSAGE);

    const { request } = await s.createOk([
      { leaveTypeId: s.annual, startAt: "2026-10-02T10:00", endAt: "2026-10-06T19:00" },
    ]);
    // 10/2(금) + 10/6(화) — 10/3·4 주말, 10/5 휴무
    expect(request.items[0]!.minutes).toBe(960);
    expect(s.audits("create")).toHaveLength(1);
  });

  it("직접 입력한 사용 시간: 그 값으로 저장(0일 포함), 연도별은 계산값 비율로 나눔, 복구해도 유지, 10분 단위가 아니면 400", async () => {
    const s = await setup();
    // 12/31(목)·1/1(금)·1/4(월) = 계산 3일(1440분) → 600분을 200분씩
    const item = { leaveTypeId: s.annual, startAt: "2026-12-31T10:00", endAt: "2027-01-04T19:00" };
    const preview = await s.app.inject({
      method: "POST",
      url: "/api/leave-requests/preview",
      payload: { employeeId: s.emp, items: [{ ...item, manualMinutes: 600 }] },
    });
    expect(preview.json<LeavePreview>().items[0]).toMatchObject({
      minutes: 600,
      computedMinutes: 1440,
      minutesByYear: { "2026": 200, "2027": 400 },
    });
    const { request } = await s.createOk([{ ...item, manualMinutes: 600 } as typeof item]);
    expect(request.items[0]).toMatchObject({ minutes: 600, manualMinutes: 600, minutesByYear: { "2026": 200, "2027": 400 } });
    expect(request.totalMinutes).toBe(600);

    // 휴무일만 고른 항목도 직접 입력하면 저장 (시작일에 모두)
    insertHoliday(s.db, { date: "2026-10-05", name: "센터 휴무", kind: "center" });
    const closed = { leaveTypeId: s.annual, startAt: "2026-10-05T10:00", endAt: "2026-10-05T19:00", manualMinutes: 240 };
    const { request: onHoliday } = await s.createOk([closed as typeof item]);
    expect(onHoliday.items[0]).toMatchObject({ minutes: 240, minutesByYear: { "2026": 240 } });

    // 취소 → 공휴일 추가 → 복구해도 직접 입력한 합계 그대로
    await s.app.inject({ method: "POST", url: `/api/leave-requests/${request.id}/cancel` });
    insertHoliday(s.db, { date: "2027-01-01", name: "신정" });
    const restored = await s.app.inject({ method: "POST", url: `/api/leave-requests/${request.id}/restore` });
    expect(restored.json<LeaveSaveResult>().request.items[0]).toMatchObject({
      minutes: 600,
      manualMinutes: 600,
      minutesByYear: { "2026": 300, "2027": 300 },
    });

    // 0일도 됨 (연도별 사용 없음)
    const zero = { leaveTypeId: s.annual, startAt: "2026-10-07T10:00", endAt: "2026-10-07T19:00", manualMinutes: 0 };
    const { request: none } = await s.createOk([zero as typeof item]);
    expect(none.items[0]).toMatchObject({ minutes: 0, manualMinutes: 0, minutesByYear: {} });
    // 출력의 금회사용은 0일(빈칸 아님), 안 쓴 종류는 빈칸
    const print = (await s.app.inject({ url: `/api/leave-requests/${none.id}/print-data` })).json<LeavePrintData>();
    expect(print.balanceTable.find((b) => b.leaveTypeId === s.annual)?.currentMinutes).toBe(0);
    expect(print.balanceTable.find((b) => b.leaveTypeId === s.sick)?.currentMinutes).toBeNull();

    const bad = await s.create([{ ...item, manualMinutes: 15 } as typeof item]);
    expect(bad.statusCode).toBe(400);
    const negative = await s.create([{ ...item, manualMinutes: -10 } as typeof item]);
    expect(negative.statusCode).toBe(400);
  });

  it("근무 일정 검사: 근무 요일·근무시간·10분 단위 (여러 항목이면 몇 번째인지)", async () => {
    const s = await setup();
    const cases: [string, string, string][] = [
      ["2026-10-03T10:00", "2026-10-03T19:00", "시작일이 근무 요일이 아닙니다."],
      ["2026-10-01T09:00", "2026-10-01T19:00", "시작 시각이 근무시간 밖입니다."],
      ["2026-10-01T10:05", "2026-10-01T19:00", "휴가는 10분 단위로 입력해야 합니다."],
      ["2026-10-01T15:00", "2026-10-01T10:00", "종료일시는 시작일시보다 뒤여야 합니다."],
    ];
    for (const [startAt, endAt, message] of cases) {
      const res = await s.create([{ leaveTypeId: s.annual, startAt, endAt }]);
      expect(res.statusCode).toBe(400);
      expect(res.json().error).toBe(message);
    }
    const multi = await s.create([
      { leaveTypeId: s.annual, startAt: "2026-10-01T10:00", endAt: "2026-10-01T19:00" },
      { leaveTypeId: s.annual, startAt: "2026-10-04T10:00", endAt: "2026-10-04T19:00" },
    ]);
    expect(multi.statusCode).toBe(400);
    expect(multi.json().error).toBe("2번째 항목: 시작일이 근무 요일이 아닙니다.");
    expect(queryAll(s.db, "SELECT * FROM leave_requests")).toEqual([]);
    expect(s.audits("create")).toEqual([]);
  });

  it("직원 근무시간에 따른 반차 경계(10분 단위가 아님)도 허용", async () => {
    const s = await setup();
    const short = insertEmployee(s.db, { name: "김단축", workStart: "13:00", workEnd: "18:10" });
    const res = await s.app.inject({
      method: "POST",
      url: "/api/leave-requests",
      payload: {
        ...s.body([{ leaveTypeId: s.annual, startAt: "2026-10-01T13:00", endAt: "2026-10-01T15:35" }]),
        employeeId: short,
      },
    });
    expect(res.statusCode).toBe(201);
    expect(res.json().request.items[0].minutes).toBe(155);
  });

  it("직원·종류 검사: 없는 직원 404, 비활성 직원·종류 400, 항목 없음 400", async () => {
    const s = await setup();
    const inactiveEmp = insertEmployee(s.db, { name: "퇴사자", active: false });
    const oldType = insertLeaveType(s.db, { name: "옛 휴가", active: false });
    const item = { leaveTypeId: s.annual, startAt: "2026-10-01T10:00", endAt: "2026-10-01T19:00" };

    expect((await s.create([item], { employeeId: 999 })).statusCode).toBe(404);
    const inactive = await s.create([item], { employeeId: inactiveEmp });
    expect(inactive.statusCode).toBe(400);
    expect(inactive.json().error).toContain("비활성 직원");
    const badType = await s.create([{ ...item, leaveTypeId: oldType }]);
    expect(badType.statusCode).toBe(400);
    expect(badType.json().error).toContain("옛 휴가");
    expect((await s.create([{ ...item, leaveTypeId: 999 }])).statusCode).toBe(400);
    const empty = await s.create([]);
    expect(empty.statusCode).toBe(400);
    expect(empty.json().error).toBe("휴가 항목을 하나 이상 추가하세요.");
  });

  it("휴가사유·비상연락처는 필수: 비었거나 공백뿐이면 400 (수정도)", async () => {
    const s = await setup();
    const item = { leaveTypeId: s.annual, startAt: "2026-10-01T10:00", endAt: "2026-10-01T19:00" };
    for (const [extra, message] of [
      [{ reason: "" }, "휴가사유를 입력하세요."],
      [{ reason: "   " }, "휴가사유를 입력하세요."],
      [{ emergencyContact: "" }, "비상연락처를 입력하세요."],
      [{ emergencyContact: " " }, "비상연락처를 입력하세요."],
    ] as const) {
      const res = await s.create([item], extra);
      expect(res.statusCode).toBe(400);
      expect(res.json().error).toBe(message);
    }
    expect(queryAll(s.db, "SELECT * FROM leave_requests")).toEqual([]);

    const { request } = await s.createOk([item]);
    const put = await s.put(request.id, s.body([item], { reason: "", emergencyContact: "" }));
    expect(put.statusCode).toBe(400);
    expect(queryAll(s.db, "SELECT reason, emergency_contact FROM leave_requests")).toEqual([
      { reason: "개인 사유", emergency_contact: "010-1234-5678" },
    ]);
  });

  it("경고: 잔여 초과 (저장은 됨)", async () => {
    const s = await setup();
    const special = insertLeaveType(s.db, { name: "특별휴가", sortOrder: 3 });
    insertGrant(s.db, { employeeId: s.emp, leaveTypeId: special, grantDate: "2026-01-01", minutes: 480 });

    const { request, warnings } = await s.createOk([
      { leaveTypeId: special, startAt: "2026-10-01T15:00", endAt: "2026-10-02T19:00" },
    ]);
    expect(request.id).toBeGreaterThan(0);
    expect(warnings.map((w) => w.code)).toEqual(["over_balance"]);
    expect(warnings[0]!.message).toContain("특별휴가");
    expect(warnings[0]!.message).toContain("-4시간");
  });

  it("기간이 겹치면 저장 안 됨: 기존 휴가(다른 종류·미차감 포함), 같은 휴가원 항목끼리. 수정은 자기 휴가원과 비교 안 함", async () => {
    const s = await setup();
    const { request: sick } = await s.createOk([
      { leaveTypeId: s.sick, startAt: "2026-10-01T10:00", endAt: "2026-10-01T19:00" },
    ]);

    // 기존 휴가와 겹침 (다른 종류여도)
    const clash = await s.create([{ leaveTypeId: s.annual, startAt: "2026-10-01T15:00", endAt: "2026-10-02T19:00" }]);
    expect(clash.statusCode).toBe(400);
    expect(clash.json().error).toBe("같은 기간에 이미 신청한 휴가가 있습니다. (병가 2026.10.01. 10:00 ~ 19:00)");

    // 항목끼리 겹침: 뒤 항목에 앞 항목 번호로 알림
    const items = await s.create([
      { leaveTypeId: s.annual, startAt: "2026-10-05T10:00", endAt: "2026-10-05T19:00" },
      { leaveTypeId: s.annual, startAt: "2026-10-06T10:00", endAt: "2026-10-06T15:00" },
      { leaveTypeId: s.annual, startAt: "2026-10-05T10:00", endAt: "2026-10-05T15:00" },
    ]);
    expect(items.statusCode).toBe(400);
    expect(items.json().error).toBe("3번째 항목: 1번째 항목과 기간이 겹칩니다.");
    expect(queryAll(s.db, "SELECT id FROM leave_requests")).toHaveLength(1);

    // 맞닿기만 하면(끝 = 시작) 겹침 아님
    await s.createOk([{ leaveTypeId: s.annual, startAt: "2026-10-02T10:00", endAt: "2026-10-02T15:00" }]);
    await s.createOk([{ leaveTypeId: s.annual, startAt: "2026-10-02T15:00", endAt: "2026-10-02T19:00" }]);

    // 미차감 휴가원과도 겹치면 안 됨
    const free = await s.create(
      [{ leaveTypeId: s.annual, startAt: "2026-10-07T10:00", endAt: "2026-10-07T19:00" }],
      { noDeduct: true },
    );
    expect(free.statusCode).toBe(201);
    expect((await s.create([{ leaveTypeId: s.annual, startAt: "2026-10-07T10:00", endAt: "2026-10-07T12:00" }])).statusCode).toBe(400);

    // 수정: 자기 휴가원과는 비교하지 않음, 다른 휴가원과 겹치면 안 됨
    const self = await s.put(sick.id, s.body([{ leaveTypeId: s.sick, startAt: "2026-10-01T10:00", endAt: "2026-10-01T15:00" }]));
    expect(self.statusCode).toBe(200);
    const moved = await s.put(sick.id, s.body([{ leaveTypeId: s.sick, startAt: "2026-10-02T10:00", endAt: "2026-10-02T12:00" }]));
    expect(moved.statusCode).toBe(400);
    expect(moved.json().error).toBe("같은 기간에 이미 신청한 휴가가 있습니다. (연차 2026.10.02. 10:00 ~ 15:00)");

    // 취소된 휴가원과는 겹쳐도 됨
    await s.app.inject({ method: "POST", url: `/api/leave-requests/${sick.id}/cancel` });
    await s.createOk([{ leaveTypeId: s.annual, startAt: "2026-10-01T10:00", endAt: "2026-10-01T19:00" }]);
  });

  it("잔여 초과 경고(제출일 기준): 누적 종류는 먼저 낸 다음 해 휴가도 누적에 넣음, 제출일 뒤 부여는 넣지 않음", async () => {
    const s = await setup();
    const substitute = insertLeaveType(s.db, { name: "대체휴가", balanceMode: "cumulative", sortOrder: 3 });
    insertGrant(s.db, { employeeId: s.emp, leaveTypeId: substitute, grantDate: "2026-01-01", minutes: 480 });
    // 다음 해 대체휴가 8h를 미리 냄: 누적 잔여 8h 안이라 경고 없음 (해를 넘겨도 휴가현황에 듦)
    const next = await s.createOk([{ leaveTypeId: substitute, startAt: "2027-01-05T10:00", endAt: "2027-01-05T19:00" }]);
    expect(next.warnings).toEqual([]);

    // 그 뒤에 낸 올해 대체휴가 8h: 먼저 낸 다음 해 휴가까지 누적에 들어 -8h
    const item = { leaveTypeId: substitute, startAt: "2026-10-20T10:00", endAt: "2026-10-20T19:00" };
    const preview = await s.app.inject({
      method: "POST",
      url: "/api/leave-requests/preview",
      payload: { employeeId: s.emp, items: [item] },
    });
    const expected = [
      { code: "over_balance", message: "대체휴가 잔여가 부족합니다. (제출일 2026.10.19. 기준 신청 후 잔여 -1일)" },
    ];
    expect(preview.json<LeavePreview>().warnings).toEqual(expected);
    const { request, warnings } = await s.createOk([item]);
    expect(warnings).toEqual(expected);
    const balances = (await s.app.inject({ url: `/api/balances?employeeId=${s.emp}&year=2027` })).json<
      { leaveTypeId: number; remainingMinutes: number }[]
    >();
    expect(balances.find((b) => b.leaveTypeId === substitute)?.remainingMinutes).toBe(-480);

    // 제출일 뒤에 받는 부여는 넣지 않음 (수정해도 그대로 부족), 제출일을 그 뒤로 고치면 들어감
    insertGrant(s.db, { employeeId: s.emp, leaveTypeId: substitute, grantDate: "2027-01-02", minutes: 480 });
    const put = await s.put(request.id, s.body([item]));
    expect(put.json<LeaveSaveResult>().warnings).toEqual(expected);
    const moved = await s.setAppliedOn(request.id, "2027-01-02");
    expect(moved.json<LeaveSaveResult>().warnings).toEqual([]);
  });

  it("누적 종류: 다음 해 기존 잔여를 나중에 넣어도 먼저 낸 양식의 다음 해 사용은 누적에 그대로", async () => {
    const s = await setup();
    const substitute = insertLeaveType(s.db, { name: "대체휴가", balanceMode: "cumulative", sortOrder: 3 });
    insertGrant(s.db, { employeeId: s.emp, leaveTypeId: substitute, grantDate: "2026-11-02", minutes: 1440 });
    s.setToday("2026-12-17");
    const { request } = await s.createOk([{ leaveTypeId: substitute, startAt: "2027-01-05T10:00", endAt: "2027-01-05T19:00" }]);
    const row = async () =>
      (await s.app.inject({ url: `/api/leave-requests/${request.id}/print-data` }))
        .json<LeavePrintData>()
        .balanceTable.find((b) => b.leaveTypeId === substitute);
    const expected = { grantedMinutes: 1440, currentMinutes: 480, usedMinutes: 480, remainingMinutes: 960 };
    expect(await row()).toMatchObject(expected);
    // 2027 기존 잔여: 기준일자 01-31, 총 3일, 잔여 2일 (01-05 사용이 기존 사용에 듦)
    s.setToday("2027-02-01");
    const opening = await s.app.inject({
      method: "PUT",
      url: "/api/opening-balances",
      payload: {
        employeeId: s.emp,
        leaveTypeId: substitute,
        year: 2027,
        baseDate: "2027-01-31",
        totalGrantedMinutes: 1440,
        remainingMinutes: 960,
      },
    });
    expect(opening.statusCode).toBe(200);
    expect(await row()).toMatchObject(expected);
  });

  it("잔여 초과 경고: 소진 종류도 누적처럼 먼저 낸 다음 해 휴가까지 셈", async () => {
    const s = await setup();
    const special = insertLeaveType(s.db, { name: "경조휴가", balanceMode: "used_up", sortOrder: 3 });
    insertGrant(s.db, { employeeId: s.emp, leaveTypeId: special, grantDate: "2026-01-01", minutes: 480 });
    const next = await s.createOk([{ leaveTypeId: special, startAt: "2027-01-05T10:00", endAt: "2027-01-05T19:00" }]);
    expect(next.warnings).toEqual([]);
    const now = await s.createOk([{ leaveTypeId: special, startAt: "2026-10-20T10:00", endAt: "2026-10-20T19:00" }]);
    expect(now.warnings).toEqual([
      { code: "over_balance", message: "경조휴가 잔여가 부족합니다. (제출일 2026.10.19. 기준 신청 후 잔여 -1일)" },
    ]);
  });

  it("휴가현황 밖 경고: 연도별 종류를 제출일과 다른 해에 쓰면 (금회사용 빈칸) 저장은 됨", async () => {
    const s = await setup();
    const res = await s.createOk([{ leaveTypeId: s.annual, startAt: "2027-01-06T10:00", endAt: "2027-01-06T19:00" }]);
    expect(res.warnings).toEqual([
      {
        code: "outside_balance_table",
        message: "이번 연차 사용이 제출일 2026.10.19. 기준 휴가현황에 들지 않습니다. 제출일과 휴가 날짜를 확인하세요.",
      },
    ]);
    const print = (await s.app.inject({ url: `/api/leave-requests/${res.request.id}/print-data` })).json<LeavePrintData>();
    expect(print.year).toBe(2026);
    expect(print.balanceTable.find((r) => r.leaveTypeId === s.annual)).toMatchObject({ currentMinutes: null, usedMinutes: 0 });

    // 해를 걸친 휴가는 제출일 연도에 든 몫만 금회, 나머지는 경고 (12/31 + 1/4)
    insertHoliday(s.db, { date: "2027-01-01", name: "1월1일" });
    const cross = await s.createOk([{ leaveTypeId: s.annual, startAt: "2026-12-31T10:00", endAt: "2027-01-04T19:00" }]);
    expect(cross.warnings.map((w) => w.message)).toEqual([
      "이번 연차 사용 중 1일은 제출일 2026.10.19. 기준 휴가현황에 들지 않습니다. 제출일과 휴가 날짜를 확인하세요.",
    ]);
    const crossPrint = (await s.app.inject({ url: `/api/leave-requests/${cross.request.id}/print-data` })).json<LeavePrintData>();
    expect(crossPrint.balanceTable.find((r) => r.leaveTypeId === s.annual)).toMatchObject({ currentMinutes: 480 });

    // 올해 휴가는 경고 없음
    const now = await s.createOk([{ leaveTypeId: s.annual, startAt: "2026-10-21T10:00", endAt: "2026-10-21T19:00" }]);
    expect(now.warnings).toEqual([]);
  });

  it("작성 창에서 고른 제출일로 저장, 경고·양식도 그 제출일 기준 (형식이 틀리면 400)", async () => {
    const s = await setup();
    insertGrant(s.db, { employeeId: s.emp, leaveTypeId: s.annual, grantDate: "2025-01-01", minutes: 480 });
    const items = [{ leaveTypeId: s.annual, startAt: "2025-12-29T10:00", endAt: "2025-12-30T19:00" }];
    const res = await s.create(items, { appliedOn: "2025-12-20" });
    expect(res.statusCode).toBe(201);
    const { request, warnings } = res.json<LeaveSaveResult>();
    expect(request.appliedOn).toBe("2025-12-20");
    // 오늘(2026-10-19)이 아니라 고른 제출일의 해(2025) 휴가현황 → 휴가현황 밖이 아니라 잔여 부족
    expect(warnings).toEqual([
      { code: "over_balance", message: "연차 잔여가 부족합니다. (제출일 2025.12.20. 기준 신청 후 잔여 -1일)" },
    ]);
    const print = (await s.app.inject({ url: `/api/leave-requests/${request.id}/print-data` })).json<LeavePrintData>();
    expect(print).toMatchObject({ submitDate: "2025-12-20", year: 2025 });
    expect(print.balanceTable.find((r) => r.leaveTypeId === s.annual)).toMatchObject({
      grantedMinutes: 480,
      currentMinutes: 960,
      usedMinutes: 960,
      remainingMinutes: -480,
    });
    expect(s.audits("create")[0]!.summary).toContain("홍길동 휴가원 작성");

    expect((await s.create(items, { appliedOn: "2025-12-2" })).statusCode).toBe(400);
  });

  it("목록: 상태·직원·기간 필터, 첫 항목 시작 내림차순", async () => {
    const s = await setup();
    const other = insertEmployee(s.db, { name: "김철수" });
    const a = (await s.createOk([{ leaveTypeId: s.annual, startAt: "2026-10-01T10:00", endAt: "2026-10-01T19:00" }]))
      .request;
    const b = (await s.createOk([{ leaveTypeId: s.annual, startAt: "2026-11-02T10:00", endAt: "2026-11-02T19:00" }]))
      .request;
    const c = (
      await s.app.inject({
        method: "POST",
        url: "/api/leave-requests",
        payload: {
          ...s.body([{ leaveTypeId: s.annual, startAt: "2026-10-20T10:00", endAt: "2026-10-22T19:00" }]),
          employeeId: other,
        },
      })
    ).json<LeaveSaveResult>().request;
    await s.app.inject({ method: "POST", url: `/api/leave-requests/${b.id}/cancel` });

    const ids = async (q: string) =>
      (await s.app.inject({ url: `/api/leave-requests${q}` })).json<LeaveRequest[]>().map((r) => r.id);
    expect(await ids("")).toEqual([c.id, a.id]);
    expect(await ids("?status=all")).toEqual([b.id, c.id, a.id]);
    expect(await ids("?status=cancelled")).toEqual([b.id]);
    expect(await ids(`?employeeId=${s.emp}&status=all`)).toEqual([b.id, a.id]);
    expect(await ids("?from=2026-10-21&to=2026-10-31")).toEqual([c.id]);
    expect(await ids("?from=2026-10-01&to=2026-10-01")).toEqual([a.id]);
    expect((await s.app.inject({ url: "/api/leave-requests?status=x" })).statusCode).toBe(400);
    expect((await s.app.inject({ url: "/api/leave-requests?from=2026-13-01" })).statusCode).toBe(400);
  });

  it("목록: 직원의 지금 소속·구분으로 거르기, limit/offset 으로 나눠 불러오기", async () => {
    const s = await setup();
    const other = insertEmployee(s.db, { name: "김철수", department: "지역센터", category: "정규직" });
    const mine = async (date: string) =>
      (await s.createOk([{ leaveTypeId: s.annual, startAt: `${date}T10:00`, endAt: `${date}T19:00` }])).request.id;
    const a = await mine("2026-10-01");
    const b = await mine("2026-10-02");
    const c = (
      await s.app.inject({
        method: "POST",
        url: "/api/leave-requests",
        payload: {
          ...s.body([{ leaveTypeId: s.annual, startAt: "2026-10-05T10:00", endAt: "2026-10-05T19:00" }]),
          employeeId: other,
        },
      })
    ).json<LeaveSaveResult>().request.id;

    const ids = async (q: string) =>
      (await s.app.inject({ url: `/api/leave-requests${q}` })).json<LeaveRequest[]>().map((r) => r.id);
    expect(await ids(`?department=${encodeURIComponent("아동사업부")}`)).toEqual([b, a]);
    expect(await ids(`?category=${encodeURIComponent("정규직")}`)).toEqual([c]);
    // 휴가원 작성 뒤 소속이 바뀌면 지금 소속으로
    execute(s.db, "UPDATE employees SET department = '지역센터' WHERE id = ?", [s.emp]);
    expect(await ids(`?department=${encodeURIComponent("지역센터")}`)).toEqual([c, b, a]);
    expect(await ids("?limit=2")).toEqual([c, b]);
    expect(await ids("?limit=2&offset=2")).toEqual([a]);
    expect(await ids("?limit=2&offset=3")).toEqual([]);
    // 휴가 종류: 그 종류 항목이 하나라도 있는 휴가원
    const d = await s.createOk([
      { leaveTypeId: s.annual, startAt: "2026-10-06T10:00", endAt: "2026-10-06T19:00" },
      { leaveTypeId: s.sick, startAt: "2026-10-07T10:00", endAt: "2026-10-07T19:00" },
    ]);
    expect(await ids(`?leaveTypeId=${s.sick}`)).toEqual([d.request.id]);
    expect(await ids(`?leaveTypeId=${s.annual}`)).toEqual([d.request.id, c, b, a]);
    expect((await s.app.inject({ url: "/api/leave-requests?limit=0" })).statusCode).toBe(400);
    expect((await s.app.inject({ url: "/api/leave-requests?limit=2&offset=-1" })).statusCode).toBe(400);
  });

  it("상세: 없으면 404", async () => {
    const s = await setup();
    const res = await s.app.inject({ url: "/api/leave-requests/999" });
    expect(res.statusCode).toBe(404);
    expect(res.json().error).toBe("휴가원을 찾을 수 없습니다.");
  });
});

describe("휴가원 수정", () => {
  it("직원 근무 일정이 바뀌어도 수정은 휴가원에 저장된 일정으로 (성명·소속·제출일·근무 일정 유지), 새 휴가원은 바뀐 일정으로", async () => {
    const s = await setup();
    const { request } = await s.createOk([
      { leaveTypeId: s.annual, startAt: "2026-10-26T10:00", endAt: "2026-10-26T19:00" },
    ]);
    execute(
      s.db,
      "UPDATE employees SET name = '홍길순', department = '지원사업부', work_start = '09:00', work_end = '18:00', work_days = '[1,2,3]'",
    );
    s.setToday("2026-10-21");
    // 저장된 일정(월~금 10:00~19:00)으로 검사: 바뀐 일정의 09:00은 근무시간 밖
    const outside = await s.put(
      request.id,
      s.body([{ leaveTypeId: s.annual, startAt: "2026-10-26T09:00", endAt: "2026-10-26T18:00" }]),
    );
    expect(outside.statusCode).toBe(400);
    expect(outside.json().error).toContain("근무시간 밖");
    const res = await s.put(
      request.id,
      s.body(
        [
          // 목요일: 바뀐 일정(월·화·수)에서는 근무 요일이 아니지만 저장된 일정으로는 근무일
          { leaveTypeId: s.sick, startAt: "2026-10-29T10:00", endAt: "2026-10-29T15:00" },
          { leaveTypeId: s.annual, startAt: "2026-10-26T10:00", endAt: "2026-10-26T19:00" },
        ],
        { reason: "병원" },
      ),
    );
    expect(res.statusCode).toBe(200);
    const updated = res.json<LeaveSaveResult>().request;
    expect(updated).toMatchObject({
      employeeName: "홍길동",
      department: "아동사업부",
      appliedOn: "2026-10-19",
      workDays: [1, 2, 3, 4, 5],
      workStart: "10:00",
      workEnd: "19:00",
      reason: "병원",
    });
    expect(updated.items.map((i) => [i.leaveTypeName, i.minutes])).toEqual([
      ["병가", 240],
      ["연차", 480],
    ]);
    expect(queryAll(s.db, "SELECT * FROM leave_request_items")).toHaveLength(2);
    const log = s.audits("update");
    expect(log).toHaveLength(1);
    expect(log[0]!.employee_id).toBe(s.emp);

    // 수정 중 미리보기도 저장된 일정으로
    const preview = await s.app.inject({
      method: "POST",
      url: "/api/leave-requests/preview",
      payload: {
        employeeId: s.emp,
        excludeRequestId: request.id,
        items: [{ leaveTypeId: s.sick, startAt: "2026-10-29T10:00", endAt: "2026-10-29T15:00" }],
      },
    });
    expect(preview.json<LeavePreview>().items[0]).toMatchObject({ minutes: 240, error: null });

    // 새 휴가원은 바뀐 일정으로
    const fresh = await s.createOk([{ leaveTypeId: s.annual, startAt: "2026-11-02T09:00", endAt: "2026-11-02T18:00" }]);
    expect(fresh.request).toMatchObject({ workDays: [1, 2, 3], workStart: "09:00", workEnd: "18:00", totalMinutes: 480 });
  });

  it("제출일도 함께 고칠 수 있음 (변경 이력에 남김, 경고도 바뀐 제출일 기준), 보내지 않으면 그대로", async () => {
    const s = await setup();
    const item = { leaveTypeId: s.annual, startAt: "2026-10-26T10:00", endAt: "2026-10-26T19:00" };
    const { request } = await s.createOk([item]);

    const moved = await s.put(request.id, s.body([item], { appliedOn: "2027-01-04" }));
    expect(moved.statusCode).toBe(200);
    const saved = moved.json<LeaveSaveResult>();
    expect(saved.request.appliedOn).toBe("2027-01-04");
    // 연도별 종류의 2026년 휴가는 2027년 제출일의 휴가현황에 들지 않음
    expect(saved.warnings.map((w) => w.code)).toEqual(["outside_balance_table"]);
    expect(s.audits("update")[0]!.summary).toContain("홍길동 휴가원 수정");
    expect(s.audits("update")[0]!.summary).toContain(", 제출일 2026.10.19. → 2027.01.04.");

    const kept = await s.put(request.id, s.body([item], { reason: "병원" }));
    expect(kept.json<LeaveSaveResult>().request).toMatchObject({ appliedOn: "2027-01-04", reason: "병원" });
    expect(s.audits("update")[1]!.summary).not.toContain("제출일");
  });

  it("이미 있던 비활성 종류는 허용, 새로 넣는 비활성 종류는 400", async () => {
    const s = await setup();
    const { request } = await s.createOk([
      { leaveTypeId: s.sick, startAt: "2026-10-26T10:00", endAt: "2026-10-26T19:00" },
    ]);
    const old = insertLeaveType(s.db, { name: "옛 휴가", active: false });
    execute(s.db, "UPDATE leave_types SET active = 0 WHERE id = ?", [s.sick]);
    const put = (items: object[]) => s.put(request.id, s.body(items as never));
    expect(
      (await put([{ leaveTypeId: s.sick, startAt: "2026-10-27T10:00", endAt: "2026-10-27T19:00" }])).statusCode,
    ).toBe(200);
    expect(
      (await put([{ leaveTypeId: old, startAt: "2026-10-27T10:00", endAt: "2026-10-27T19:00" }])).statusCode,
    ).toBe(400);
  });

  it("취소된 휴가원 수정 409, 직원 변경 400, 없으면 404", async () => {
    const s = await setup();
    const other = insertEmployee(s.db, { name: "김철수" });
    const item = { leaveTypeId: s.annual, startAt: "2026-10-26T10:00", endAt: "2026-10-26T19:00" };
    const { request } = await s.createOk([item]);
    const put = (id: number, extra: object = {}) => s.put(id, s.body([item], extra));
    expect((await put(request.id, { employeeId: other })).statusCode).toBe(400);
    expect((await put(999)).statusCode).toBe(404);
    await s.app.inject({ method: "POST", url: `/api/leave-requests/${request.id}/cancel` });
    const res = await put(request.id);
    expect(res.statusCode).toBe(409);
    expect(s.audits("update")).toEqual([]);
  });

  it("수정 시 경고는 자기 자신과 겹침으로 보지 않음", async () => {
    const s = await setup();
    const item = { leaveTypeId: s.annual, startAt: "2026-10-26T10:00", endAt: "2026-10-26T19:00" };
    const { request } = await s.createOk([item]);
    const res = await s.put(request.id, s.body([item]));
    expect(res.json<LeaveSaveResult>().warnings).toEqual([]);
  });

  it("수정 창을 연 뒤 다른 사람이 먼저 저장했으면 409 (덮어쓰지 않음), 수정 시작 시점이 없으면 400", async () => {
    const s = await setup();
    const item = { leaveTypeId: s.annual, startAt: "2026-10-26T10:00", endAt: "2026-10-26T19:00" };
    const { request } = await s.createOk([item]);
    s.setToday("2026-10-20");
    // 두 사람이 같은 휴가원(request.updatedAt)을 열어 두고 차례로 저장
    const first = await s.put(request.id, { ...s.body([item], { reason: "먼저 저장" }), baseUpdatedAt: request.updatedAt });
    expect(first.statusCode).toBe(200);
    const second = await s.put(request.id, { ...s.body([item], { reason: "나중 저장" }), baseUpdatedAt: request.updatedAt });
    expect(second.statusCode).toBe(409);
    expect(second.json().error).toContain("다른 사람이 이 휴가원을 먼저 수정했습니다.");
    expect(queryOne(s.db, "SELECT reason FROM leave_requests")).toEqual({ reason: "먼저 저장" });
    expect(s.audits("update")).toHaveLength(1);

    const noBase = await s.app.inject({ method: "PUT", url: `/api/leave-requests/${request.id}`, payload: s.body([item]) });
    expect(noBase.statusCode).toBe(400);
  });

  it("출력 뒤 수정·복구하면 다시 출력 필요 (다시 출력하면 풀림, 공휴일 재계산은 해당 없음)", async () => {
    const s = await setup();
    const item = { leaveTypeId: s.annual, startAt: "2026-10-26T10:00", endAt: "2026-10-27T19:00" };
    const { request } = await s.createOk([item]);
    const get = async () => (await s.app.inject({ url: `/api/leave-requests/${request.id}` })).json<LeaveRequest>();
    const print = () => s.app.inject({ method: "POST", url: `/api/leave-requests/${request.id}/print` });
    await print();
    expect(needsReprint(await get())).toBe(false);

    s.setToday("2026-10-20");
    expect((await s.put(request.id, s.body([item], { reason: "바꾼 사유" }))).statusCode).toBe(200);
    expect(needsReprint(await get())).toBe(true);
    await print();
    expect(needsReprint(await get())).toBe(false);

    // 공휴일 추가로 사용 시간만 다시 계산됨 → 수정 일시는 그대로
    s.setToday("2026-10-21");
    const holiday = await s.app.inject({
      method: "POST",
      url: "/api/holidays",
      payload: { date: "2026-10-27", name: "임시공휴일", kind: "public" },
    });
    expect(holiday.statusCode).toBe(201);
    const recalculated = await get();
    expect(recalculated.totalMinutes).toBe(480);
    expect(needsReprint(recalculated)).toBe(false);

    s.setToday("2026-10-22");
    await s.app.inject({ method: "POST", url: `/api/leave-requests/${request.id}/cancel` });
    await s.app.inject({ method: "POST", url: `/api/leave-requests/${request.id}/restore` });
    expect(needsReprint(await get())).toBe(true);
  });

  it("출력 뒤 양식 숫자가 바뀌면 printChanged (먼저 낸 휴가원 취소·공휴일 재계산), 다시 출력하면 풀림, 이 휴가원을 고치면 다시 출력 필요로만", async () => {
    const s = await setup();
    const first = (await s.createOk([{ leaveTypeId: s.annual, startAt: "2026-10-26T10:00", endAt: "2026-10-26T19:00" }]))
      .request;
    const item = { leaveTypeId: s.annual, startAt: "2026-10-28T10:00", endAt: "2026-10-29T19:00" };
    const later = (await s.createOk([item])).request;
    const get = async () => (await s.app.inject({ url: `/api/leave-requests/${later.id}` })).json<LeaveRequest>();
    const print = () => s.app.inject({ method: "POST", url: `/api/leave-requests/${later.id}/print` });
    expect((await print()).json<LeavePrintData>().request.printChanged).toBe(false);
    expect((await get()).printChanged).toBe(false);

    // 먼저 낸 휴가원을 취소 → 뒤에 낸 출력본의 누적사용·잔여가 바뀜 (그 휴가원은 고치지 않음)
    await s.app.inject({ method: "POST", url: `/api/leave-requests/${first.id}/cancel` });
    const changed = await get();
    expect(changed.printChanged).toBe(true);
    expect(needsReprint(changed)).toBe(false);
    const list = (await s.app.inject({ url: "/api/leave-requests" })).json<LeaveRequest[]>();
    expect(list.find((r) => r.id === later.id)?.printChanged).toBe(true);
    await print();
    expect((await get()).printChanged).toBe(false);

    // 공휴일 추가로 이 휴가원의 사용 시간이 다시 계산됨 (수정 일시는 그대로)
    await s.app.inject({
      method: "POST",
      url: "/api/holidays",
      payload: { date: "2026-10-29", name: "임시공휴일", kind: "public" },
    });
    const recalculated = await get();
    expect(recalculated).toMatchObject({ totalMinutes: 480, printChanged: true });
    expect(needsReprint(recalculated)).toBe(false);

    // 출력 뒤 이 휴가원을 고치면 "다시 출력 필요"로만 알림
    s.setToday("2026-10-20");
    expect((await s.put(later.id, s.body([item], { reason: "바꾼 사유" }))).statusCode).toBe(200);
    const edited = await get();
    expect(needsReprint(edited)).toBe(true);
    expect(edited.printChanged).toBe(false);
  });

  it("알림 삭제: 수정됨·휴가현황 바뀜이 풀리고 출력·수정 일시는 그대로, 이력에 남고 그 뒤에 또 바뀌면 다시 알림", async () => {
    const s = await setup();
    const first = (await s.createOk([{ leaveTypeId: s.annual, startAt: "2026-10-26T10:00", endAt: "2026-10-26T19:00" }]))
      .request;
    const item = { leaveTypeId: s.annual, startAt: "2026-10-28T10:00", endAt: "2026-10-28T19:00" };
    const { id } = (await s.createOk([item])).request;
    const get = async () => (await s.app.inject({ url: `/api/leave-requests/${id}` })).json<LeaveRequest>();
    const clear = (baseUpdatedAt: string) =>
      s.app.inject({ method: "POST", url: `/api/leave-requests/${id}/clear-notice`, payload: { baseUpdatedAt } });
    await s.app.inject({ method: "POST", url: `/api/leave-requests/${id}/print` });

    // 알림이 없으면 아무것도 바꾸지 않음
    expect((await clear((await get()).updatedAt)).json<LeaveRequest>().noticeClearedAt).toBeNull();
    expect(s.audits("clear_notice")).toHaveLength(0);

    // 수정됨
    s.setToday("2026-10-20");
    expect((await s.put(id, s.body([item], { reason: "바꾼 사유" }))).statusCode).toBe(200);
    const edited = await get();
    expect(needsReprint(edited)).toBe(true);
    expect((await clear("2020-01-01 00:00:00")).statusCode).toBe(409); // 그 사이 다른 사람이 고침
    expect((await s.app.inject({ method: "POST", url: `/api/leave-requests/${id}/clear-notice` })).statusCode).toBe(400);
    s.setToday("2026-10-21");
    const cleared = (await clear(edited.updatedAt)).json<LeaveRequest>();
    expect(needsReprint(cleared)).toBe(false);
    expect(cleared).toMatchObject({
      printChanged: false,
      lastPrintedAt: edited.lastPrintedAt,
      updatedAt: edited.updatedAt,
    });
    expect(s.audits("clear_notice")).toHaveLength(1);

    // 휴가현황 바뀜: 먼저 낸 휴가원 취소
    await s.app.inject({ method: "POST", url: `/api/leave-requests/${first.id}/cancel` });
    const changed = await get();
    expect(changed.printChanged).toBe(true);
    expect((await clear(changed.updatedAt)).json<LeaveRequest>().printChanged).toBe(false);
    expect((await get()).printChanged).toBe(false);
    expect(s.audits("clear_notice")).toHaveLength(2);

    // 또 바뀌면 다시 알림
    await s.app.inject({ method: "POST", url: `/api/leave-requests/${first.id}/restore` });
    expect((await get()).printChanged).toBe(true);
    s.setToday("2026-10-22");
    expect((await s.put(id, s.body([item], { reason: "또 바꾼 사유" }))).statusCode).toBe(200);
    expect(needsReprint(await get())).toBe(true);
  });
});

describe("휴가원 취소·복구", () => {
  it("취소: 상태만 바꾸고 잔여 복구, 두 번 취소 409", async () => {
    const s = await setup();
    const { request } = await s.createOk([
      { leaveTypeId: s.annual, startAt: "2026-10-26T10:00", endAt: "2026-10-26T19:00" },
    ]);
    const res = await s.app.inject({ method: "POST", url: `/api/leave-requests/${request.id}/cancel` });
    expect(res.statusCode).toBe(200);
    expect(res.json<LeaveSaveResult>()).toMatchObject({
      request: { status: "cancelled", cancelledAt: "2026-10-19 09:00:00" },
      warnings: [],
    });
    expect(queryAll(s.db, "SELECT * FROM leave_request_items")).toHaveLength(1);
    const balances = (await s.app.inject({ url: `/api/balances?employeeId=${s.emp}&year=2026` })).json();
    expect(balances[0].usedMinutes).toBe(0);
    expect(s.audits("cancel")[0]!.summary).toBe("홍길동 휴가원 취소 (연차 2026.10.26. 10:00 ~ 19:00)");

    const again = await s.app.inject({ method: "POST", url: `/api/leave-requests/${request.id}/cancel` });
    expect(again.statusCode).toBe(409);
    expect((await s.app.inject({ method: "POST", url: "/api/leave-requests/999/cancel" })).statusCode).toBe(404);
  });

  it("복구: 저장된 근무 일정 + 현재 공휴일로 재계산, 경고 포함. 그사이 같은 기간에 낸 휴가가 있으면 복구 안 됨", async () => {
    const s = await setup();
    const { request } = await s.createOk([
      { leaveTypeId: s.annual, startAt: "2026-10-26T10:00", endAt: "2026-10-27T19:00" },
      { leaveTypeId: s.sick, startAt: "2026-10-28T10:00", endAt: "2026-10-28T19:00" },
    ]);
    await s.app.inject({ method: "POST", url: `/api/leave-requests/${request.id}/cancel` });
    // 취소 뒤 직원 근무시간 변경 + 휴무일 추가 + 같은 기간 다른 휴가 신청
    execute(s.db, "UPDATE employees SET work_start = '09:00', work_end = '18:00'");
    insertHoliday(s.db, { date: "2026-10-27", name: "임시공휴일" });
    insertHoliday(s.db, { date: "2026-10-28", name: "센터 휴무", kind: "center" });
    const { request: other } = await s.createOk([
      { leaveTypeId: s.annual, startAt: "2026-10-26T09:00", endAt: "2026-10-26T12:00" },
    ]);

    const blocked = await s.app.inject({ method: "POST", url: `/api/leave-requests/${request.id}/restore` });
    expect(blocked.statusCode).toBe(409);
    expect(blocked.json().error).toBe(
      "같은 기간에 이미 신청한 휴가가 있습니다. (연차 2026.10.26. 09:00 ~ 12:00) 그 휴가를 취소하거나 고친 뒤 복구하세요.",
    );
    expect(s.audits("restore")).toHaveLength(0);
    await s.app.inject({ method: "POST", url: `/api/leave-requests/${other.id}/cancel` });

    const res = await s.app.inject({ method: "POST", url: `/api/leave-requests/${request.id}/restore` });
    expect(res.statusCode).toBe(200);
    const { request: restored, warnings } = res.json<LeaveSaveResult>();
    expect(restored).toMatchObject({ status: "active", cancelledAt: null, workStart: "10:00", workEnd: "19:00" });
    expect(restored.items.map((i) => i.minutes)).toEqual([480, 0]);
    expect(warnings.map((w) => w.code)).toEqual(["zero_minutes"]);
    expect(s.audits("restore")).toHaveLength(1);

    const again = await s.app.inject({ method: "POST", url: `/api/leave-requests/${request.id}/restore` });
    expect(again.statusCode).toBe(409);
  });
});

describe("휴가원 취소·복구: 경고", () => {
  it("복구 경고의 일수는 휴가원에 저장된 근무시간 기준 (그 사이 직원 근무시간이 바뀌어도)", async () => {
    const s = await setup();
    const { request } = await s.createOk([{ leaveTypeId: s.sick, startAt: "2026-11-10T10:00", endAt: "2026-11-10T19:00" }]);
    await s.app.inject({ method: "POST", url: `/api/leave-requests/${request.id}/cancel` });
    execute(s.db, "UPDATE employees SET work_start = '13:00', work_end = '18:00' WHERE id = ?", [s.emp]);
    const res = await s.app.inject({ method: "POST", url: `/api/leave-requests/${request.id}/restore` });
    expect(res.json<LeaveSaveResult>().warnings.map((w) => w.message)).toEqual([
      "병가 잔여가 부족합니다. (제출일 2026.10.19. 기준 신청 후 잔여 -1일)",
    ]);
  });
});

describe("휴가원 미리보기", () => {
  it("항목끼리 겹침은 뒤 항목의 오류, 번호는 화면 번호(itemNos)를 따름 (덜 채운 항목을 빼고 보낼 때)", async () => {
    const s = await setup();
    const item = { leaveTypeId: s.annual, startAt: "2026-11-10T10:00", endAt: "2026-11-10T19:00" };
    const res = await s.app.inject({
      method: "POST",
      url: "/api/leave-requests/preview",
      payload: { employeeId: s.emp, items: [item, item], itemNos: [2, 3] },
    });
    const preview = res.json<LeavePreview>();
    expect(preview.items.map((i) => i.error)).toEqual([null, "2번째 항목과 기간이 겹칩니다."]);
    // 오류 항목은 잔여 계산에서 빠짐 (겹친 시간을 두 번 빼지 않음)
    expect(preview.balancesAfter[0]!.usedMinutes - preview.balancesBefore[0]!.usedMinutes).toBe(480);
  });

  it("정한 날짜 소멸·부여 후 기간: 제출일이 든 기간·제출일에 쓸 수 있는 부여로 보고, 사라진 양은 쓸 수 없어 경고", async () => {
    const s = await setup();
    const fiscal = insertLeaveType(s.db, { name: "특별", sortOrder: 3 });
    const comp = insertLeaveType(s.db, { name: "보상", sortOrder: 4 });
    execute(s.db, "UPDATE leave_types SET balance_mode = 'expire_date', expire_month = 9, expire_day = 30 WHERE id = ?", [fiscal]);
    execute(s.db, "UPDATE leave_types SET balance_mode = 'grant_period', valid_months = 3 WHERE id = ?", [comp]);
    // 특별: 2025.10.1~2026.9.30 기간에 받은 2일 → 10월에는 사라짐. 보상: 7/1 부여 → 9/30까지
    insertGrant(s.db, { employeeId: s.emp, leaveTypeId: fiscal, grantDate: "2026-09-01", minutes: 960 });
    insertGrant(s.db, { employeeId: s.emp, leaveTypeId: comp, grantDate: "2026-07-01", minutes: 480 });

    const res = await s.app.inject({
      method: "POST",
      url: "/api/leave-requests/preview",
      payload: {
        employeeId: s.emp,
        items: [
          { leaveTypeId: fiscal, startAt: "2026-10-20T10:00", endAt: "2026-10-20T19:00" },
          { leaveTypeId: comp, startAt: "2026-10-21T10:00", endAt: "2026-10-21T19:00" },
        ],
      },
    });
    expect(res.statusCode).toBe(200);
    const preview = res.json<LeavePreview>();
    const before = (id: number) => preview.balancesBefore.find((b) => b.leaveTypeId === id);
    expect(before(fiscal)).toMatchObject({ periodStart: "2026-10-01", periodEnd: "2027-09-30", grantedMinutes: 0 });
    expect(before(comp)).toMatchObject({ grantedMinutes: 0 });
    const messages = preview.warnings.filter((w) => w.code === "over_balance").map((w) => w.message);
    expect(messages).toEqual([
      "특별 잔여가 부족합니다. (제출일 2026.10.19. 기준 신청 후 잔여 -1일)",
      "보상 잔여가 부족합니다. (제출일 2026.10.19. 기준 신청 후 잔여 -1일)",
    ]);

    // 9월에 내면(제출일 = 작성한 날) 둘 다 쓸 수 있음
    s.setToday("2026-09-25");
    const sept = await s.app.inject({
      method: "POST",
      url: "/api/leave-requests/preview",
      payload: {
        employeeId: s.emp,
        items: [
          { leaveTypeId: fiscal, startAt: "2026-09-28T10:00", endAt: "2026-09-28T19:00" },
          { leaveTypeId: comp, startAt: "2026-09-29T10:00", endAt: "2026-09-29T19:00" },
        ],
      },
    });
    expect(sept.json<LeavePreview>()).toMatchObject({ appliedOn: "2026-09-25", warnings: [] });

    // 잔여 API (오늘 2026-10-19): 보상은 오늘 쓸 수 있는 양 0
    s.setToday("2026-10-19");
    const bal = await s.app.inject({ method: "GET", url: `/api/balances?employeeId=${s.emp}&year=2026` });
    expect(bal.json().find((b: { leaveTypeId: number }) => b.leaveTypeId === comp)).toMatchObject({
      grantedMinutes: 0,
      remainingMinutes: 0,
    });
  });

  it("항목 오류는 항목별로, 종류별 합계, 반영 전·후 잔여, 경고", async () => {
    const s = await setup();
    insertLeaveType(s.db, { name: "안 쓰는 종류", active: false });
    const res = await s.app.inject({
      method: "POST",
      url: "/api/leave-requests/preview",
      payload: {
        employeeId: s.emp,
        items: [
          { leaveTypeId: s.annual, startAt: "2026-10-26T10:00", endAt: "2026-10-26T19:00" },
          { leaveTypeId: s.annual, startAt: "2026-10-31T10:00", endAt: "2026-10-31T19:00" },
          { leaveTypeId: s.annual, startAt: "2026-10-27T10:00", endAt: "2026-10-27T15:00" },
          { leaveTypeId: s.sick, startAt: "2026-10-27T12:00", endAt: "2026-10-27T13:00" },
        ],
      },
    });
    expect(res.statusCode).toBe(200);
    const p = res.json<LeavePreview>();
    expect(p.items.map((i) => [i.minutes, i.error])).toEqual([
      [480, null],
      [0, "시작일이 근무 요일이 아닙니다."],
      [240, null],
      [0, ZERO_MINUTES_MESSAGE],
    ]);
    expect(p.totalsByType).toEqual([{ leaveTypeId: s.annual, minutes: 720 }]);
    expect(p.balancesBefore.map((b) => b.name)).toEqual(["연차", "병가"]);
    expect(p.balancesBefore[0]).toMatchObject({ year: 2026, usedMinutes: 0, remainingMinutes: 7200 });
    expect(p.balancesAfter[0]).toMatchObject({ usedMinutes: 720, remainingMinutes: 6480 });
    expect(p.warnings).toEqual([]);
    // 미리보기는 저장하지 않음
    expect(queryAll(s.db, "SELECT * FROM leave_requests")).toEqual([]);
  });

  it("기존 잔여 입력 기준일자까지의 휴가는 미리보기·경고에서도 잔여에 더하지 않음 (저장 후 잔여와 같게)", async () => {
    const s = await setup();
    execute(
      s.db,
      `INSERT INTO opening_balances (employee_id, leave_type_id, year, base_date, total_granted_minutes, remaining_minutes,
         used_minutes, created_at, updated_at) VALUES (?, ?, 2026, '2026-03-01', 7200, 0, 7200, 'x', 'x')`,
      [s.emp, s.annual],
    );
    const item = { leaveTypeId: s.annual, startAt: "2026-02-02T10:00", endAt: "2026-02-02T19:00" };
    const preview = (
      await s.app.inject({
        method: "POST",
        url: "/api/leave-requests/preview",
        payload: { employeeId: s.emp, items: [item] },
      })
    ).json<LeavePreview>();
    expect(preview.balancesAfter[0]).toMatchObject({ usedMinutes: 7200, remainingMinutes: 0 });
    expect(preview.warnings).toEqual([]);
    expect((await s.createOk([item])).warnings).toEqual([]);
    const balances = (await s.app.inject({ url: `/api/balances?employeeId=${s.emp}&year=2026` })).json();
    expect(balances[0]).toMatchObject({ usedMinutes: 7200, remainingMinutes: 0 });
  });

  it("수정 중이면 그 휴가원을 빼고 계산, 항목이 없어도 제출일(새 휴가원은 오늘) 기준", async () => {
    const s = await setup();
    const { request } = await s.createOk([
      { leaveTypeId: s.annual, startAt: "2026-10-26T10:00", endAt: "2026-10-26T19:00" },
    ]);
    const preview = async (payload: object) =>
      (await s.app.inject({ method: "POST", url: "/api/leave-requests/preview", payload })).json<LeavePreview>();

    const editing = await preview({
      employeeId: s.emp,
      excludeRequestId: request.id,
      items: [{ leaveTypeId: s.annual, startAt: "2026-10-26T10:00", endAt: "2026-10-26T15:00" }],
    });
    expect(editing.appliedOn).toBe("2026-10-19");
    expect(editing.balancesBefore[0]!.usedMinutes).toBe(0);
    expect(editing.balancesAfter[0]!.usedMinutes).toBe(240);
    expect(editing.warnings).toEqual([]);

    const fresh = await preview({
      employeeId: s.emp,
      items: [{ leaveTypeId: s.annual, startAt: "2026-10-26T10:00", endAt: "2026-10-26T15:00" }],
    });
    expect(fresh.balancesBefore[0]!.usedMinutes).toBe(480);
    expect(fresh.items[0]!.error).toBe("같은 기간에 이미 신청한 휴가가 있습니다. (연차 2026.10.26. 10:00 ~ 19:00)");
    expect(fresh.warnings).toEqual([]);

    const empty = await preview({ employeeId: s.emp, items: [] });
    expect(empty.items).toEqual([]);
    expect(empty.balancesBefore[0]!.year).toBe(2026);

    const nextYear = await preview({
      employeeId: s.emp,
      items: [{ leaveTypeId: s.annual, startAt: "2027-01-04T10:00", endAt: "2027-01-04T19:00" }],
    });
    // 연도별 종류의 다음 해 휴가는 제출일(올해) 휴가현황에 들지 않음
    expect(nextYear.balancesAfter[0]).toMatchObject({ year: 2026, grantedMinutes: 7200, remainingMinutes: 7200 - 480 });
    expect(nextYear.warnings.map((w) => w.code)).toEqual(["outside_balance_table"]);

    const missing = await s.app.inject({
      method: "POST",
      url: "/api/leave-requests/preview",
      payload: { employeeId: 999, items: [] },
    });
    expect(missing.statusCode).toBe(404);
  });

  it("작성 창에서 고른 제출일 기준 (새 휴가원·수정 중 모두), 형식이 틀리면 400", async () => {
    const s = await setup();
    const { request } = await s.createOk([
      { leaveTypeId: s.annual, startAt: "2026-10-26T10:00", endAt: "2026-10-26T19:00" },
    ]);
    const preview = (payload: object) => s.app.inject({ method: "POST", url: "/api/leave-requests/preview", payload });
    const items = [{ leaveTypeId: s.annual, startAt: "2026-10-27T10:00", endAt: "2026-10-27T19:00" }];

    // 10-01 제출이면 10-19에 낸 휴가원은 아직 내지 않은 것
    const early = (await preview({ employeeId: s.emp, items, appliedOn: "2026-10-01" })).json<LeavePreview>();
    expect(early.appliedOn).toBe("2026-10-01");
    expect(early.balancesBefore[0]!.usedMinutes).toBe(0);

    // 수정 중인 휴가원의 제출일을 다음 해로 바꾸는 중이면 그 해 휴가현황
    const editing = (
      await preview({ employeeId: s.emp, items, excludeRequestId: request.id, appliedOn: "2027-01-04" })
    ).json<LeavePreview>();
    expect(editing).toMatchObject({ appliedOn: "2027-01-04", year: 2027 });
    expect(editing.warnings.map((w) => w.code)).toEqual(["outside_balance_table"]);

    expect((await preview({ employeeId: s.emp, items, appliedOn: "2026/10/01" })).statusCode).toBe(400);
  });
});

describe("휴가원 출력", () => {
  it("출력 데이터: 휴가현황·체크박스(활성 전체 + 사용한 종류, 차감 안 하는 종류는 총·잔여 null)", async () => {
    const s = await setup();
    const official = insertLeaveType(s.db, { name: "공가", deducts: false, sortOrder: 0 });
    const substitute = insertLeaveType(s.db, { name: "대체휴가", balanceMode: "cumulative", sortOrder: 4 });
    insertGrant(s.db, { employeeId: s.emp, leaveTypeId: substitute, grantDate: "2025-12-01", minutes: 600 });
    insertGrant(s.db, { employeeId: s.emp, leaveTypeId: substitute, grantDate: "2026-03-01", minutes: 900 });
    execute(
      s.db,
      `INSERT INTO opening_balances (employee_id, leave_type_id, year, base_date, total_granted_minutes, remaining_minutes,
         used_minutes, created_at, updated_at) VALUES (?, ?, 2026, '2026-03-01', 7200, 6000, 1200, 'x', 'x')`,
      [s.emp, s.annual],
    );
    await s.createOk([{ leaveTypeId: s.annual, startAt: "2026-09-01T10:00", endAt: "2026-09-01T19:00" }]);
    const { request } = await s.createOk([
      { leaveTypeId: s.annual, startAt: "2026-10-26T10:00", endAt: "2026-10-26T15:00" },
      { leaveTypeId: s.sick, startAt: "2026-10-27T10:00", endAt: "2026-10-27T19:00" },
      { leaveTypeId: official, startAt: "2026-10-28T10:00", endAt: "2026-10-28T19:00" },
    ]);
    // 이번에 사용한 병가는 비활성이어도 표시, 사용하지 않은 비활성 종류는 숨김
    execute(s.db, "UPDATE leave_types SET active = 0 WHERE id = ?", [s.sick]);
    insertLeaveType(s.db, { name: "없어진 종류", active: false, sortOrder: 9 });

    // 양식 제출일자 = 휴가원의 제출일 (출력하는 날이 아님)
    s.setToday("2026-10-21");
    const res = await s.app.inject({ url: `/api/leave-requests/${request.id}/print-data` });
    expect(res.statusCode).toBe(200);
    const data = res.json<LeavePrintData>();
    expect(data.submitDate).toBe("2026-10-19");
    expect(data.year).toBe(2026);
    expect(data.approvalRoles).toEqual(["담당", "센터장"]);
    expect(data.request.id).toBe(request.id);
    expect(data.balanceTable).toEqual([
      {
        leaveTypeId: official,
        name: "공가",
        grantedMinutes: null,
        currentMinutes: 480,
        usedMinutes: 480,
        remainingMinutes: null,
      },
      {
        leaveTypeId: s.annual,
        name: "연차",
        // 기준일자(3/1) 이전 부여(1/1 15일)는 기존 잔여 입력의 총 부여량에 이미 포함
        grantedMinutes: 15 * 480,
        currentMinutes: 240,
        usedMinutes: 1200 + 480 + 240,
        remainingMinutes: 15 * 480 - 1920,
      },
      {
        leaveTypeId: s.sick,
        name: "병가",
        grantedMinutes: 0,
        currentMinutes: 480,
        usedMinutes: 480,
        remainingMinutes: -480,
      },
      {
        leaveTypeId: substitute,
        name: "대체휴가",
        grantedMinutes: 1500,
        currentMinutes: null,
        usedMinutes: 0,
        remainingMinutes: 1500,
      },
    ]);
    expect(data.checkboxes).toEqual([
      { leaveTypeId: official, name: "공가", checked: true },
      { leaveTypeId: s.annual, name: "연차", checked: true },
      { leaveTypeId: s.sick, name: "병가", checked: true },
      { leaveTypeId: substitute, name: "대체휴가", checked: false },
    ]);
    // 미리보기는 기록하지 않음
    expect(queryOne(s.db, "SELECT last_printed_at FROM leave_requests")).toEqual({ last_printed_at: null });
    expect(s.audits("print")).toEqual([]);
  });

  it("출력 데이터의 결재칸은 출력할 때의 직원 설정", async () => {
    const s = await setup();
    const { request } = await s.createOk([
      { leaveTypeId: s.annual, startAt: "2026-10-26T10:00", endAt: "2026-10-26T19:00" },
    ]);
    execute(s.db, "UPDATE employees SET approval_roles = ? WHERE id = ?", ['["담당","팀장","센터장","대표"]', s.emp]);
    const data = (await s.app.inject({ url: `/api/leave-requests/${request.id}/print-data` })).json<LeavePrintData>();
    expect(data.approvalRoles).toEqual(["담당", "팀장", "센터장", "대표"]);
  });

  it("제출일보다 뒤에 받은 부여(예: 뒤에 낸 시간외근무 적립)는 휴가 날짜와 관계없이 그 휴가원의 휴가현황에 넣지 않음", async () => {
    const s = await setup();
    const substitute = insertLeaveType(s.db, { name: "대체휴가", balanceMode: "cumulative", sortOrder: 4 });
    insertGrant(s.db, { employeeId: s.emp, leaveTypeId: substitute, grantDate: "2026-03-01", minutes: 600 });
    insertGrant(s.db, { employeeId: s.emp, leaveTypeId: substitute, grantDate: "2026-11-27", minutes: 180 });
    const substituteRow = async (appliedOn: string, date: string) => {
      s.setToday(appliedOn);
      const { request } = await s.createOk([
        { leaveTypeId: s.annual, startAt: `${date}T10:00`, endAt: `${date}T19:00` },
      ]);
      const data = (await s.app.inject({ url: `/api/leave-requests/${request.id}/print-data` })).json<LeavePrintData>();
      return data.balanceTable.find((r) => r.leaveTypeId === substitute);
    };
    // 11/25에 낸 12/1 휴가: 11/27 적립은 휴가 날짜 전이어도 넣지 않음 / 11/27에 낸 11/26 휴가(사후): 넣음
    expect(await substituteRow("2026-11-25", "2026-12-01")).toMatchObject({ grantedMinutes: 600, remainingMinutes: 600 });
    expect(await substituteRow("2026-11-27", "2026-11-26")).toMatchObject({ grantedMinutes: 780, remainingMinutes: 780 });
  });

  it("소진 종류: 잔여가 없으면 숨김(종류마다 끌 수 있음), 이 휴가원에서 쓴 종류는 보임", async () => {
    const s = await setup();
    const hidden = insertLeaveType(s.db, { name: "경조휴가", balanceMode: "used_up", sortOrder: 3 });
    const kept = insertLeaveType(s.db, { name: "포상휴가", balanceMode: "used_up", hideWhenEmpty: false, sortOrder: 4 });
    const usedNow = insertLeaveType(s.db, { name: "출산휴가", balanceMode: "used_up", sortOrder: 5 });
    insertGrant(s.db, { employeeId: s.emp, leaveTypeId: usedNow, grantDate: "2026-01-01", minutes: 480 });
    // 출산휴가는 이번에 다 써서 잔여 0
    const { request } = await s.createOk([
      { leaveTypeId: s.annual, startAt: "2026-10-26T10:00", endAt: "2026-10-26T19:00" },
      { leaveTypeId: usedNow, startAt: "2026-10-27T10:00", endAt: "2026-10-27T19:00" },
    ]);
    const printData = async () =>
      (await s.app.inject({ url: `/api/leave-requests/${request.id}/print-data` })).json<LeavePrintData>();

    let data = await printData();
    // 병가는 잔여 0이어도 소진이 아니라 보임
    expect(data.checkboxes.map((c) => c.leaveTypeId)).toEqual([s.annual, s.sick, kept, usedNow]);
    expect(data.balanceTable.map((r) => r.leaveTypeId)).toEqual([s.annual, s.sick, kept, usedNow]);
    expect(data.balanceTable.at(-1)).toMatchObject({ currentMinutes: 480, remainingMinutes: 0 });

    // 다시 부여하면 다시 보임
    insertGrant(s.db, { employeeId: s.emp, leaveTypeId: hidden, grantDate: "2026-10-01", minutes: 480 });
    data = await printData();
    expect(data.checkboxes.map((c) => c.leaveTypeId)).toEqual([s.annual, s.sick, hidden, kept, usedNow]);
  });

  it("숨김 옵션: 연도별도 남은 양이 없으면 숨김, 특정 날짜 후 숨김은 제출일 기준, 이 휴가원에서 쓴 종류는 보임", async () => {
    const s = await setup();
    // 연도별 + 남은 양이 없으면 숨김: 부여받지 않았으므로 숨김
    const emptyYearly = insertLeaveType(s.db, { name: "포상휴가", hideWhenEmpty: true, sortOrder: 3 });
    // 제출일(10-26) 전에 끝남 → 숨김, 그날까지 → 보임 (휴가 날짜 10-28과 무관)
    const ended = insertLeaveType(s.db, { name: "1년차 연가", hideAfterDate: "2026-10-25", sortOrder: 4 });
    const lastDay = insertLeaveType(s.db, { name: "특별휴가", hideAfterDate: "2026-10-26", sortOrder: 5 });
    // 이 휴가원에서 쓴 종류는 날짜가 지나도 보임
    const usedEnded = insertLeaveType(s.db, { name: "보상휴가", hideAfterDate: "2026-10-01", sortOrder: 6 });
    s.setToday("2026-10-26");
    const { request } = await s.createOk([
      { leaveTypeId: s.annual, startAt: "2026-10-28T10:00", endAt: "2026-10-28T19:00" },
      { leaveTypeId: usedEnded, startAt: "2026-10-29T10:00", endAt: "2026-10-29T19:00" },
    ]);
    const data = (await s.app.inject({ url: `/api/leave-requests/${request.id}/print-data` })).json<LeavePrintData>();
    expect(data.checkboxes.map((c) => c.leaveTypeId)).toEqual([s.annual, s.sick, lastDay, usedEnded]);
    expect(data.balanceTable.map((r) => r.leaveTypeId)).not.toContain(emptyYearly);
    expect(data.balanceTable.map((r) => r.leaveTypeId)).not.toContain(ended);
  });

  it("첫 부여 후 기간 숨김: 첫 부여일 + N개월이 제출일 전에 지났으면 숨김, 부여받은 적 없으면 이 조건으로는 보임", async () => {
    const s = await setup();
    // 2025-11-01 첫 부여 + 12개월 → 2026-10-31까지 보임 (뒤 부여는 기준이 아님)
    const firstYear = insertLeaveType(s.db, { name: "1년차 연가", hideAfterMonths: 12, sortOrder: 3 });
    insertGrant(s.db, { employeeId: s.emp, leaveTypeId: firstYear, grantDate: "2025-11-01", minutes: 480 });
    insertGrant(s.db, { employeeId: s.emp, leaveTypeId: firstYear, grantDate: "2026-09-01", minutes: 480 });
    const never = insertLeaveType(s.db, { name: "포상휴가", hideAfterMonths: 1, sortOrder: 4 });
    const printTypes = async (date: string) => {
      s.setToday(date);
      const { request } = await s.createOk([
        { leaveTypeId: s.annual, startAt: `${date}T10:00`, endAt: `${date}T19:00` },
      ]);
      const data = (await s.app.inject({ url: `/api/leave-requests/${request.id}/print-data` })).json<LeavePrintData>();
      return data.checkboxes.map((c) => c.leaveTypeId);
    };
    expect(await printTypes("2026-10-30")).toEqual([s.annual, s.sick, firstYear, never]);
    expect(await printTypes("2026-11-02")).toEqual([s.annual, s.sick, never]);
  });

  it("출력: 최근 출력일시 + 변경 이력, 취소된 휴가원은 409", async () => {
    const s = await setup();
    const { request } = await s.createOk([
      { leaveTypeId: s.annual, startAt: "2026-10-26T10:00", endAt: "2026-10-26T19:00" },
    ]);
    const res = await s.app.inject({ method: "POST", url: `/api/leave-requests/${request.id}/print` });
    expect(res.statusCode).toBe(200);
    expect(res.json<LeavePrintData>().request.lastPrintedAt).toBe("2026-10-19 09:00:00");
    expect(s.audits("print")).toHaveLength(1);

    await s.app.inject({ method: "POST", url: `/api/leave-requests/${request.id}/cancel` });
    expect((await s.app.inject({ method: "POST", url: `/api/leave-requests/${request.id}/print` })).statusCode).toBe(409);
    expect((await s.app.inject({ url: `/api/leave-requests/${request.id}/print-data` })).statusCode).toBe(409);
    expect((await s.app.inject({ url: "/api/leave-requests/999/print-data" })).statusCode).toBe(404);
    expect(s.audits("print")).toHaveLength(1);
  });

  it("미리보기·출력의 기준일은 제출일 (항목 날짜·입력 순서·출력하는 날과 무관)", async () => {
    const s = await setup();
    // 제출일(10/19) 뒤, 휴가 날짜 전에 받은 부여는 넣지 않음
    insertGrant(s.db, { employeeId: s.emp, leaveTypeId: s.annual, grantDate: "2026-11-02", minutes: 480 });
    const items = [
      { leaveTypeId: s.annual, startAt: "2026-12-28T10:00", endAt: "2026-12-28T19:00" },
      { leaveTypeId: s.annual, startAt: "2026-11-30T10:00", endAt: "2026-11-30T19:00" },
    ];
    const preview = (
      await s.app.inject({ method: "POST", url: "/api/leave-requests/preview", payload: { employeeId: s.emp, items } })
    ).json<LeavePreview>();
    expect(preview).toMatchObject({ appliedOn: "2026-10-19", year: 2026 });
    expect(preview.balancesBefore.find((b) => b.leaveTypeId === s.annual)).toMatchObject({ grantedMinutes: 7200 });

    const { request } = await s.createOk(items);
    expect(request.items.map((i) => i.startAt)).toEqual(["2026-12-28T10:00", "2026-11-30T10:00"]); // 저장은 입력 순서
    s.setToday("2026-12-30");
    const data = (await s.app.inject({ url: `/api/leave-requests/${request.id}/print-data` })).json<LeavePrintData>();
    expect(data).toMatchObject({ submitDate: "2026-10-19", year: 2026 });
    expect(data.balanceTable.find((b) => b.leaveTypeId === s.annual)).toMatchObject({
      grantedMinutes: 7200,
      currentMinutes: 960,
      usedMinutes: 960,
      remainingMinutes: 6240,
    });
  });

  it("정한 날짜 소멸·부여 후 기간: 금회사용 = 그 줄 누적사용에 든 이 휴가원 몫 (기간·부여 경계를 걸쳐도 금회 ≤ 누적)", async () => {
    const s = await setup();
    const fiscal = insertLeaveType(s.db, { name: "특별", sortOrder: 3 });
    const comp = insertLeaveType(s.db, { name: "보상", sortOrder: 4 });
    execute(s.db, "UPDATE leave_types SET balance_mode = 'expire_date', expire_month = 2, expire_day = 28 WHERE id = ?", [fiscal]);
    execute(s.db, "UPDATE leave_types SET balance_mode = 'grant_period', valid_months = 6 WHERE id = ?", [comp]);
    // 특별: 기간 = 3/1~다음 해 2/28. 보상: 3/1 부여는 8/31까지, 9/1 부여는 그 뒤
    for (const grantDate of ["2026-03-01", "2027-03-01"]) {
      insertGrant(s.db, { employeeId: s.emp, leaveTypeId: fiscal, grantDate, minutes: 15 * 480 });
    }
    for (const grantDate of ["2026-03-01", "2026-09-01"]) {
      insertGrant(s.db, { employeeId: s.emp, leaveTypeId: comp, grantDate, minutes: 5 * 480 });
    }
    // 휴가 시작일에 낸 휴가원
    const printedRow = async (leaveTypeId: number, startAt: string, endAt: string) => {
      s.setToday(startAt.slice(0, 10));
      const { request } = await s.createOk([{ leaveTypeId, startAt, endAt }]);
      return (await s.app.inject({ url: `/api/leave-requests/${request.id}/print-data` }))
        .json<LeavePrintData>()
        .balanceTable.find((b) => b.leaveTypeId === leaveTypeId);
    };

    // 해를 넘겨도 같은 기간(2026 기간)이면 5일 모두 금회
    expect(await printedRow(fiscal, "2026-12-30T10:00", "2027-01-05T19:00")).toMatchObject({
      grantedMinutes: 7200,
      currentMinutes: 2400,
      usedMinutes: 2400,
      remainingMinutes: 4800,
    });
    // 기간 경계(2/28)를 걸치면 이 기간 몫(2/25·2/26)만 금회
    expect(await printedRow(fiscal, "2027-02-25T10:00", "2027-03-03T19:00")).toMatchObject({
      currentMinutes: 960,
      usedMinutes: 2400 + 960,
      remainingMinutes: 7200 - 3360,
    });
    // 부여 경계: 8/27에 낸 8/27~9/3 → 3/1 부여(8/31까지)에서 3일만 금회. 9/1부터는 제출일에 쓸 수 있는 부여가
    // 모두 소멸한 뒤라 휴가현황 밖 (9/1 부여는 제출일에 아직 없음 → 휴가현황 밖 경고)
    expect(await printedRow(comp, "2026-08-27T10:00", "2026-09-03T19:00")).toMatchObject({
      grantedMinutes: 2400,
      currentMinutes: 1440,
      usedMinutes: 1440,
      remainingMinutes: 960,
    });
  });

  it("금회사용은 그 휴가원 몫: 날짜가 이른 휴가원을 나중에 내도(부여 후 기간, 먼저 낸 뒤 날짜 휴가는 누적에 듦), 기존 잔여 기준일자 이전이어도(정한 날짜 소멸)", async () => {
    const s = await setup();
    const comp = insertLeaveType(s.db, { name: "보상", sortOrder: 3 });
    const fiscal = insertLeaveType(s.db, { name: "특별", sortOrder: 4 });
    execute(s.db, "UPDATE leave_types SET balance_mode = 'grant_period', valid_months = 6 WHERE id = ?", [comp]);
    execute(s.db, "UPDATE leave_types SET balance_mode = 'expire_date', expire_month = 2, expire_day = 28 WHERE id = ?", [fiscal]);
    const row = async (id: number, leaveTypeId: number) =>
      (await s.app.inject({ url: `/api/leave-requests/${id}/print-data` }))
        .json<LeavePrintData>()
        .balanceTable.find((b) => b.leaveTypeId === leaveTypeId);

    // 보상: 10/1 2일, 10/5 3일. 10/30에 11/9·11/16을, 10/31에 11/2를 1일씩 냄
    // → 11/2는 날짜가 가장 이르므로 먼저 소멸하는 10/1 부여에서 1일을 씀. 누적에는 먼저 낸 11/9·11/16도 듦
    insertGrant(s.db, { employeeId: s.emp, leaveTypeId: comp, grantDate: "2026-10-01", minutes: 960 });
    insertGrant(s.db, { employeeId: s.emp, leaveTypeId: comp, grantDate: "2026-10-05", minutes: 1440 });
    s.setToday("2026-10-30");
    for (const date of ["2026-11-09", "2026-11-16"]) {
      await s.createOk([{ leaveTypeId: comp, startAt: `${date}T10:00`, endAt: `${date}T19:00` }]);
    }
    s.setToday("2026-10-31");
    const nov2 = await s.createOk([{ leaveTypeId: comp, startAt: "2026-11-02T10:00", endAt: "2026-11-02T19:00" }]);
    expect(await row(nov2.request.id, comp)).toMatchObject({
      grantedMinutes: 2400,
      currentMinutes: 480,
      usedMinutes: 1440,
      remainingMinutes: 960,
    });

    // 기존 잔여(기준일자 5/31)보다 앞선 4/9·4/10 휴가: 누적은 기존 사용량 그대로, 금회는 연도별·정한 날짜 소멸 모두 1일
    for (const leaveTypeId of [s.annual, fiscal]) {
      execute(
        s.db,
        `INSERT INTO opening_balances (employee_id, leave_type_id, year, base_date, total_granted_minutes, remaining_minutes,
           used_minutes, created_at, updated_at) VALUES (?, ?, 2026, '2026-05-31', 7200, 5280, 1920, 'x', 'x')`,
        [s.emp, leaveTypeId],
      );
    }
    const april = await s.createOk([
      { leaveTypeId: s.annual, startAt: "2026-04-09T10:00", endAt: "2026-04-09T19:00" },
      { leaveTypeId: fiscal, startAt: "2026-04-10T10:00", endAt: "2026-04-10T19:00" },
    ]);
    const expected = { grantedMinutes: 7200, currentMinutes: 480, usedMinutes: 1920, remainingMinutes: 5280 };
    expect(await row(april.request.id, s.annual)).toMatchObject(expected);
    expect(await row(april.request.id, fiscal)).toMatchObject(expected);
  });

  it("영구 삭제한 휴가 종류: 총휴가일·잔여일은 빈칸, 누적사용 = 이 휴가원까지 낸 사용 (금회 ≤ 누적)", async () => {
    const s = await setup();
    insertGrant(s.db, { employeeId: s.emp, leaveTypeId: s.sick, grantDate: "2026-01-01", minutes: 1440 });
    const day = (date: string) => [{ leaveTypeId: s.sick, startAt: `${date}T10:00`, endAt: `${date}T19:00` }];
    const first = await s.createOk(day("2026-10-26"));
    const second = await s.createOk(day("2026-10-27"));
    expect((await s.app.inject({ method: "POST", url: `/api/leave-types/${s.sick}/deactivate` })).statusCode).toBe(200);
    const purge = await s.app.inject({
      method: "POST",
      url: `/api/leave-types/${s.sick}/delete`,
      payload: { confirmName: "병가" },
    });
    expect(purge.statusCode).toBe(204);
    const row = async (id: number) =>
      (await s.app.inject({ url: `/api/leave-requests/${id}/print-data` }))
        .json<LeavePrintData>()
        .balanceTable.find((b) => b.leaveTypeId === s.sick);
    expect(await row(first.request.id)).toMatchObject({
      grantedMinutes: null,
      currentMinutes: 480,
      usedMinutes: 480,
      remainingMinutes: null,
    });
    expect(await row(second.request.id)).toMatchObject({ currentMinutes: 480, usedMinutes: 960 });
  });

  it("부여 후 기간: 제출일 뒤에 받는 부여로 갚을 양도 부족 (경고·출력)", async () => {
    const s = await setup();
    const comp = insertLeaveType(s.db, { name: "보상", sortOrder: 3 });
    execute(s.db, "UPDATE leave_types SET balance_mode = 'grant_period', valid_months = 6 WHERE id = ?", [comp]);
    // 9/1 5시간, 12/1 1일 부여. 10/19에 11/10 하루를 내면 제출일에 쓸 수 있는 5시간보다 3시간 모자람 (12/1 부여는 아직 없음)
    insertGrant(s.db, { employeeId: s.emp, leaveTypeId: comp, grantDate: "2026-09-01", minutes: 300 });
    insertGrant(s.db, { employeeId: s.emp, leaveTypeId: comp, grantDate: "2026-12-01", minutes: 480 });
    const { request, warnings } = await s.createOk([
      { leaveTypeId: comp, startAt: "2026-11-10T10:00", endAt: "2026-11-10T19:00" },
    ]);
    expect(warnings.map((w) => w.message)).toEqual(["보상 잔여가 부족합니다. (제출일 2026.10.19. 기준 신청 후 잔여 -3시간)"]);
    const data = (await s.app.inject({ url: `/api/leave-requests/${request.id}/print-data` })).json<LeavePrintData>();
    expect(data.balanceTable.find((b) => b.leaveTypeId === comp)).toMatchObject({
      grantedMinutes: 300,
      currentMinutes: 480,
      usedMinutes: 480,
      remainingMinutes: -180,
    });
  });
});

describe("휴가원 양식의 사용 = 그 휴가원까지 낸 휴가원 (낸 순서 = 제출일, 번호)", () => {
  it("22일 휴가원을 낸 뒤 18일 휴가원을 내도 22일 양식은 그대로, 18일 양식에는 먼저 낸 22일이 듦, 잔여 현황은 전체", async () => {
    const s = await setup();
    const day = (date: string, leaveTypeId = s.annual) => [
      { leaveTypeId, startAt: `${date}T10:00`, endAt: `${date}T19:00` },
    ];
    const printed = async (id: number, leaveTypeId = s.annual) =>
      (await s.app.inject({ url: `/api/leave-requests/${id}/print-data` }))
        .json<LeavePrintData>()
        .balanceTable.find((b) => b.leaveTypeId === leaveTypeId);
    const preview = async (excludeRequestId: number, items: object[]) =>
      (
        await s.app.inject({
          method: "POST",
          url: "/api/leave-requests/preview",
          payload: { employeeId: s.emp, excludeRequestId, items },
        })
      ).json<LeavePreview>();

    // 11/2에 11/23 휴가원, 11/5에 11/18 휴가원을 1일씩 냄
    s.setToday("2026-11-02");
    const nov23 = (await s.createOk(day("2026-11-23"))).request;
    const original = await printed(nov23.id);
    expect(original).toMatchObject({ currentMinutes: 480, usedMinutes: 480, remainingMinutes: 15 * 480 - 480 });
    s.setToday("2026-11-05");
    const nov18 = (await s.createOk(day("2026-11-18"))).request;
    // 이미 낸 23일 양식은 날짜가 앞선 18일 휴가원이 뒤에 들어와도 그대로
    expect(await printed(nov23.id)).toEqual(original);
    // 18일 양식에는 먼저 낸 23일 휴가도 듦
    expect(await printed(nov18.id)).toMatchObject({ currentMinutes: 480, usedMinutes: 960, remainingMinutes: 15 * 480 - 960 });
    // 같은 날 낸 휴가원은 작성 순서
    const nov24 = (await s.createOk(day("2026-11-24"))).request;
    expect(await printed(nov24.id)).toMatchObject({ usedMinutes: 1440 });
    expect(await printed(nov18.id)).toMatchObject({ usedMinutes: 960 });

    // 수정 미리보기도 출력과 같게: 그 휴가원의 제출일 기준, 먼저 낸 휴가원 + 이번 신청
    const editing = await preview(nov23.id, day("2026-11-23"));
    expect(editing.appliedOn).toBe("2026-11-02");
    expect(editing.balancesBefore.find((b) => b.leaveTypeId === s.annual)?.usedMinutes).toBe(0);
    expect(editing.balancesAfter.find((b) => b.leaveTypeId === s.annual)?.usedMinutes).toBe(480);

    // 잔여 현황은 지금 전체
    const balances = (await s.app.inject({ url: `/api/balances?employeeId=${s.emp}&year=2026` })).json<BalanceRow[]>();
    expect(balances.find((b) => b.leaveTypeId === s.annual)?.usedMinutes).toBe(1440);

    // 제출일을 고치면 낸 순서가 바뀜: 18일 휴가원을 11/1에 낸 것으로 → 23일 양식에 18일이 듦
    expect((await s.setAppliedOn(nov18.id, "2026-11-01")).statusCode).toBe(200);
    expect(await printed(nov18.id)).toMatchObject({ usedMinutes: 480 });
    expect(await printed(nov23.id)).toMatchObject({ usedMinutes: 960 });

    // 잔여 초과 경고도 낸 순서: 뒤에 낸 휴가원 때문에 앞 휴가원이 부족해지지 않음 (수정·복구도)
    const special = insertLeaveType(s.db, { name: "특별휴가", sortOrder: 3 });
    insertGrant(s.db, { employeeId: s.emp, leaveTypeId: special, grantDate: "2026-01-01", minutes: 480 });
    const first = await s.createOk(day("2026-11-17", special));
    const second = await s.createOk(day("2026-11-10", special));
    expect(first.warnings).toEqual([]);
    expect(second.warnings.map((w) => w.code)).toEqual(["over_balance"]);
    expect(await printed(first.request.id, special)).toMatchObject({ remainingMinutes: 0 });
    expect(await printed(second.request.id, special)).toMatchObject({ remainingMinutes: -480 });
    expect((await preview(first.request.id, day("2026-11-17", special))).warnings).toEqual([]);
    expect((await s.put(first.request.id, s.body(day("2026-11-17", special)))).json<LeaveSaveResult>().warnings).toEqual(
      [],
    );
    expect(
      (await s.put(second.request.id, s.body(day("2026-11-10", special)))).json<LeaveSaveResult>().warnings.map((w) => w.code),
    ).toEqual(["over_balance"]);

    await s.app.inject({ method: "POST", url: `/api/leave-requests/${first.request.id}/cancel` });
    expect(await printed(second.request.id, special)).toMatchObject({ remainingMinutes: 0 });
    const restored = await s.app.inject({ method: "POST", url: `/api/leave-requests/${first.request.id}/restore` });
    expect(restored.json<LeaveSaveResult>().warnings).toEqual([]);
    expect(await printed(second.request.id, special)).toMatchObject({ remainingMinutes: -480 });
  });

  it("옛 휴가원을 순서와 다르게 다시 입력해도 제출일을 실제 날짜로 고치면 그때의 휴가현황 (부여 후 기간·누적)", async () => {
    const s = await setup();
    const day = (date: string, leaveTypeId: number) => [{ leaveTypeId, startAt: `${date}T10:00`, endAt: `${date}T19:00` }];
    // 1년차 연가: 2025-07-25 15일 부여 (12개월), 월별 특별휴가: 누적 2일 부여, 대체휴가: 누적
    const firstYear = insertLeaveType(s.db, { name: "1년차 연가", sortOrder: 3 });
    execute(s.db, "UPDATE leave_types SET balance_mode = 'grant_period', valid_months = 12 WHERE id = ?", [firstYear]);
    insertGrant(s.db, { employeeId: s.emp, leaveTypeId: firstYear, grantDate: "2025-07-25", minutes: 15 * 480 });
    const monthly = insertLeaveType(s.db, { name: "월별 특별휴가", sortOrder: 4, balanceMode: "cumulative" });
    insertGrant(s.db, { employeeId: s.emp, leaveTypeId: monthly, grantDate: "2025-09-01", minutes: 960 });
    const comp = insertLeaveType(s.db, { name: "대체휴가", sortOrder: 5, balanceMode: "cumulative" });
    insertGrant(s.db, { employeeId: s.emp, leaveTypeId: comp, grantDate: "2025-11-12", minutes: 780 });

    // 지난 기록을 오늘(10/19) 날짜 순서와 다르게 입력: 12-15 휴가원을 맨 마지막에 냄. 제출일은 휴가 날짜로 고침
    const entered: [string, LeaveSaveResult][] = [];
    for (const [date, typeId] of [
      ["2025-09-19", firstYear],
      ["2025-09-26", monthly],
      ["2025-12-29", monthly],
      ["2026-04-23", firstYear],
      ["2026-04-27", firstYear],
    ] as const) {
      entered.push([date, await s.createOk(day(date, typeId))]);
    }
    const dec15 = await s.createOk([{ leaveTypeId: comp, startAt: "2025-12-15T10:00", endAt: "2025-12-15T12:00" }]);
    entered.push(["2025-12-15", dec15]);
    for (const [date, r] of entered) expect((await s.setAppliedOn(r.request.id, date)).statusCode).toBe(200);

    const data = (await s.app.inject({ url: `/api/leave-requests/${dec15.request.id}/print-data` })).json<LeavePrintData>();
    expect(data).toMatchObject({ submitDate: "2025-12-15", year: 2025 });
    const row = (id: number) => data.balanceTable.find((r) => r.leaveTypeId === id);
    expect(row(firstYear)).toMatchObject({ grantedMinutes: 7200, usedMinutes: 480, remainingMinutes: 6720 });
    expect(row(monthly)).toMatchObject({ grantedMinutes: 960, usedMinutes: 480, remainingMinutes: 480 });
    expect(row(comp)).toMatchObject({ grantedMinutes: 780, currentMinutes: 120, usedMinutes: 120, remainingMinutes: 660 });
  });

  it("부여 후 기간·누적도 뒤에 낸 휴가원 때문에 앞 휴가원 경고가 생기지 않음", async () => {
    const s = await setup();
    s.setToday("2026-11-02");
    const day = (date: string, leaveTypeId: number) => [{ leaveTypeId, startAt: `${date}T10:00`, endAt: `${date}T19:00` }];
    const codes = (r: { json: <T>() => T }) => r.json<LeaveSaveResult>().warnings.map((w) => w.code);

    // 부여 후 기간: 1일 부여, A(11/10)·B(11/17) 순서로 1일씩 → A는 경고 없음, B는 부족
    const comp = insertLeaveType(s.db, { name: "보상", sortOrder: 3 });
    execute(s.db, "UPDATE leave_types SET balance_mode = 'grant_period', valid_months = 6 WHERE id = ?", [comp]);
    insertGrant(s.db, { employeeId: s.emp, leaveTypeId: comp, grantDate: "2026-11-01", minutes: 480 });
    const a = await s.createOk(day("2026-11-10", comp));
    const b = await s.createOk(day("2026-11-17", comp));
    expect(codes(await s.put(a.request.id, s.body(day("2026-11-10", comp))))).toEqual([]);
    expect(codes(await s.put(b.request.id, s.body(day("2026-11-17", comp))))).toEqual(["over_balance"]);

    // 누적: 1일 부여, A(2026)·B(2027) 순서로 1일씩 → A 수정 때 경고 없음, B는 해를 넘겨도 부족
    const carry = insertLeaveType(s.db, { name: "대체", sortOrder: 4, balanceMode: "cumulative" });
    insertGrant(s.db, { employeeId: s.emp, leaveTypeId: carry, grantDate: "2026-10-01", minutes: 480 });
    const c = await s.createOk(day("2026-12-01", carry));
    const d = await s.createOk(day("2027-01-05", carry));
    expect(codes(await s.put(c.request.id, s.body(day("2026-12-01", carry))))).toEqual([]);
    expect(codes(await s.put(d.request.id, s.body(day("2027-01-05", carry))))).toEqual(["over_balance"]);
  });

  it("잔여 API date·requestId: 그 날짜에 내는 휴가원 기준 (그날까지 낸 휴가원·받은 부여, requestId 휴가원은 빼고 그 순서까지)", async () => {
    const s = await setup();
    const day = (date: string) => [{ leaveTypeId: s.annual, startAt: `${date}T10:00`, endAt: `${date}T19:00` }];
    s.setToday("2026-11-02");
    const a = (await s.createOk(day("2026-11-23"))).request;
    s.setToday("2026-11-05");
    const b = (await s.createOk(day("2026-11-18"))).request;
    insertGrant(s.db, { employeeId: s.emp, leaveTypeId: s.annual, grantDate: "2026-11-04", minutes: 480 });
    const annualAt = async (q: string) =>
      (await s.app.inject({ url: `/api/balances?employeeId=${s.emp}&${q}` }))
        .json<BalanceRow[]>()
        .find((r) => r.leaveTypeId === s.annual);
    expect(await annualAt("date=2026-11-03")).toMatchObject({ grantedMinutes: 7200, usedMinutes: 480 });
    expect(await annualAt("date=2026-11-05")).toMatchObject({ grantedMinutes: 7680, usedMinutes: 960 });
    expect(await annualAt(`date=2026-11-05&requestId=${b.id}`)).toMatchObject({ usedMinutes: 480 });
    expect(await annualAt(`date=2026-11-02&requestId=${a.id}`)).toMatchObject({ usedMinutes: 0 });
  });
});

describe("휴가원 제출일 수정", () => {
  it("제출일만 바꿈 (항목·근무 일정 그대로), 변경 이력, 출력했으면 다시 출력 필요, 바뀐 기준의 경고", async () => {
    const s = await setup();
    const { request } = await s.createOk([{ leaveTypeId: s.annual, startAt: "2026-10-26T10:00", endAt: "2026-10-26T19:00" }]);
    await s.app.inject({ method: "POST", url: `/api/leave-requests/${request.id}/print` });
    execute(s.db, "UPDATE employees SET work_start = '13:00', work_end = '18:00' WHERE id = ?", [s.emp]);
    s.setToday("2026-10-20");

    // 다음 해로 옮기면 이 연차는 그 해 휴가현황에 들지 않음 → 경고
    const res = await s.setAppliedOn(request.id, "2027-01-04");
    expect(res.statusCode).toBe(200);
    const saved = res.json<LeaveSaveResult>();
    expect(saved.request).toMatchObject({ appliedOn: "2027-01-04", workStart: "10:00", workEnd: "19:00" });
    expect(saved.request.items.map((i) => [i.startAt, i.minutes])).toEqual([["2026-10-26T10:00", 480]]);
    expect(saved.warnings.map((w) => w.code)).toEqual(["outside_balance_table"]);
    expect(needsReprint(saved.request)).toBe(true);
    const log = s.audits("update");
    expect(log).toHaveLength(1);
    expect(log[0]!.summary).toContain("홍길동 휴가원 제출일 수정");
    expect(log[0]!.summary).toContain("2026.10.19. → 2027.01.04.");
    const data = (await s.app.inject({ url: `/api/leave-requests/${request.id}/print-data` })).json<LeavePrintData>();
    expect(data).toMatchObject({ submitDate: "2027-01-04", year: 2027 });

    // 같은 날짜면 바꾸지 않음, 날짜 형식 400
    expect((await s.setAppliedOn(request.id, "2027-01-04")).json<LeaveSaveResult>().warnings).toEqual([]);
    expect(s.audits("update")).toHaveLength(1);
    expect((await s.setAppliedOn(request.id, "2027-1-4")).statusCode).toBe(400);
  });

  it("창을 연 뒤 다른 사람이 먼저 고쳤으면 409, 없으면 404, 영구 삭제된 직원의 휴가원도 제출일은 고침 (다른 수정은 409)", async () => {
    const s = await setup();
    const { request } = await s.createOk([{ leaveTypeId: s.annual, startAt: "2026-10-26T10:00", endAt: "2026-10-26T19:00" }]);
    const stale = await s.app.inject({
      method: "PUT",
      url: `/api/leave-requests/${request.id}/applied-on`,
      payload: { appliedOn: "2026-10-01", baseUpdatedAt: "2000-01-01 00:00:00" },
    });
    expect(stale.statusCode).toBe(409);
    const missing = await s.app.inject({
      method: "PUT",
      url: "/api/leave-requests/999/applied-on",
      payload: { appliedOn: "2026-10-01", baseUpdatedAt: "x" },
    });
    expect(missing.statusCode).toBe(404);
    execute(s.db, "UPDATE employees SET deleted = 1, active = 0 WHERE id = ?", [s.emp]);
    const kept = await s.setAppliedOn(request.id, "2026-10-01");
    expect(kept.statusCode).toBe(200);
    expect(kept.json<LeaveSaveResult>().request).toMatchObject({ appliedOn: "2026-10-01", employeeDeleted: true });
    const item = { leaveTypeId: s.annual, startAt: "2026-10-26T10:00", endAt: "2026-10-26T19:00" };
    expect((await s.put(request.id, s.body([item]))).statusCode).toBe(409);
  });

  it("부여 후 기간: 같은 날짜를 쓴 두 휴가원의 낸 순서를 제출일로 바꿔도 금회는 그 휴가원 몫 (SQL 결과 순서와 무관)", async () => {
    // 01-01 4시간 부여(06-30 소멸), 04-01 5일 부여(09-30 소멸). 06-20에 A(06-30 오전)·B(06-30 오후)를 쓰고 A의 제출일만 07-02로
    const s = await setup();
    const comp = insertLeaveType(s.db, { name: "대체", sortOrder: 3 });
    execute(s.db, "UPDATE leave_types SET balance_mode = 'grant_period', valid_months = 6 WHERE id = ?", [comp]);
    insertGrant(s.db, { employeeId: s.emp, leaveTypeId: comp, grantDate: "2026-01-01", minutes: 240 });
    insertGrant(s.db, { employeeId: s.emp, leaveTypeId: comp, grantDate: "2026-04-01", minutes: 2400 });
    s.setToday("2026-06-20");
    const a = (await s.createOk([{ leaveTypeId: comp, startAt: "2026-06-30T10:00", endAt: "2026-06-30T15:00" }])).request;
    await s.createOk([{ leaveTypeId: comp, startAt: "2026-06-30T15:00", endAt: "2026-06-30T19:00" }]);
    const res = await s.setAppliedOn(a.id, "2026-07-02");
    expect(res.json<LeaveSaveResult>().warnings).toEqual([]);
    const row = async () =>
      (await s.app.inject({ url: `/api/leave-requests/${a.id}/print-data` }))
        .json<LeavePrintData>()
        .balanceTable.find((b) => b.leaveTypeId === comp);
    const expected = { grantedMinutes: 2400, currentMinutes: 240, usedMinutes: 240, remainingMinutes: 2160 };
    expect(await row()).toMatchObject(expected);
    execute(s.db, "PRAGMA reverse_unordered_selects = ON");
    expect(await row()).toMatchObject(expected);
  });
});

describe("부여 후 기간 잔여 초과 경고", () => {
  async function compSetup() {
    const s = await setup();
    const comp = insertLeaveType(s.db, { name: "보상", sortOrder: 3 });
    execute(s.db, "UPDATE leave_types SET balance_mode = 'grant_period', valid_months = 6 WHERE id = ?", [comp]);
    const day = (date: string) => [{ leaveTypeId: comp, startAt: `${date}T10:00`, endAt: `${date}T19:00` }];
    const messages = (r: LeaveSaveResult) => r.warnings.map((w) => w.message);
    return { ...s, comp, day, messages };
  }

  it("먼저 낸 다음 해 휴가원이 그 부여를 가져가면 뒤에 낸 휴가원에 경고, 부여가 소멸한 뒤 날짜는 휴가현황 밖 경고", async () => {
    // 11/1 1일 부여 (2027-04-30까지). 11/2에 2027-02-01을 먼저 내고 2026-11-20을 나중에 냄
    const s = await compSetup();
    s.setToday("2026-11-02");
    insertGrant(s.db, { employeeId: s.emp, leaveTypeId: s.comp, grantDate: "2026-11-01", minutes: 480 });
    expect(s.messages(await s.createOk(s.day("2027-02-01")))).toEqual([]);
    expect(s.messages(await s.createOk(s.day("2026-11-20")))).toEqual([
      "보상 잔여가 부족합니다. (제출일 2026.11.02. 기준 신청 후 잔여 -1일)",
    ]);

    // 제출일에 쓸 수 있는 부여가 모두 소멸한 뒤(2027-06-01)의 휴가는 그 휴가현황에 들지 않음 → 휴가현황 밖 경고,
    // 이 휴가원 때문에 다른 휴가원이 부족해지지도 않음
    const t = await compSetup();
    t.setToday("2026-11-02");
    insertGrant(t.db, { employeeId: t.emp, leaveTypeId: t.comp, grantDate: "2026-11-01", minutes: 480 });
    expect(t.messages(await t.createOk(t.day("2027-06-01")))).toEqual([
      "이번 보상 사용이 제출일 2026.11.02. 기준 휴가현황에 들지 않습니다. 제출일과 휴가 날짜를 확인하세요.",
    ]);
    expect(t.messages(await t.createOk(t.day("2026-11-20")))).toEqual([]);
  });

  it("제출일에 쓸 수 있는 부여가 소멸한 뒤의 휴가는 휴가현황 밖 (이번 휴가원은 경고, 다른 휴가원은 넣지 않음), 잔여 현황은 미리 뺌", async () => {
    const s = await compSetup();
    // 6/1 1일 부여 (11/30까지). 12/21(먼저 냄)은 그 부여가 소멸한 뒤라 휴가현황 밖, 11/10(나중에 냄)은 6/1 부여를 씀
    insertGrant(s.db, { employeeId: s.emp, leaveTypeId: s.comp, grantDate: "2026-06-01", minutes: 480 });
    expect(s.messages(await s.createOk(s.day("2026-12-21")))).toEqual([
      "이번 보상 사용이 제출일 2026.10.19. 기준 휴가현황에 들지 않습니다. 제출일과 휴가 날짜를 확인하세요.",
    ]);
    const nov10 = await s.createOk(s.day("2026-11-10"));
    expect(nov10.warnings).toEqual([]);
    const data = (await s.app.inject({ url: `/api/leave-requests/${nov10.request.id}/print-data` })).json<LeavePrintData>();
    expect(data.balanceTable.find((b) => b.leaveTypeId === s.comp)).toMatchObject({
      grantedMinutes: 480,
      currentMinutes: 480,
      usedMinutes: 480,
      remainingMinutes: 0,
    });
    // 잔여 현황(오늘 10/19)은 그 해 말까지 생길 부족을 미리 뺌
    const balances = (await s.app.inject({ url: `/api/balances?employeeId=${s.emp}&year=2026` })).json<BalanceRow[]>();
    expect(balances.find((b) => b.leaveTypeId === s.comp)).toMatchObject({ remainingMinutes: -480 });
  });

  it("제출일에 쓸 수 있는 부여가 없으면 다음 해 휴가도 휴가현황 밖이 아니라 잔여 부족", async () => {
    // 03-01 부여는 08-31에 소멸. 12-28에 2027-01-05 휴가원
    const s = await compSetup();
    insertGrant(s.db, { employeeId: s.emp, leaveTypeId: s.comp, grantDate: "2026-03-01", minutes: 480 });
    s.setToday("2026-12-28");
    const saved = await s.createOk(s.day("2027-01-05"));
    expect(s.messages(saved)).toEqual(["보상 잔여가 부족합니다. (제출일 2026.12.28. 기준 신청 후 잔여 -1일)"]);
    const data = (await s.app.inject({ url: `/api/leave-requests/${saved.request.id}/print-data` })).json<LeavePrintData>();
    expect(data.balanceTable.find((b) => b.leaveTypeId === s.comp)).toMatchObject({
      grantedMinutes: 0,
      currentMinutes: 480,
      usedMinutes: 480,
      remainingMinutes: -480,
    });
  });

  it("늦게 낸 앞 날짜 휴가가 소멸한 부여를 쓰고 먼저 낸 휴가원을 다른 부여로 밀어내면 그만큼 금회 (휴가현황 밖 경고 없음)", async () => {
    // 1개월: 11-16 부여(12-15까지), 12-01 부여(12-31까지). 12-09에 12-10(O), 12-20에 아팠던 12-08(C)을 냄
    const s = await compSetup();
    execute(s.db, "UPDATE leave_types SET valid_months = 1 WHERE id = ?", [s.comp]);
    insertGrant(s.db, { employeeId: s.emp, leaveTypeId: s.comp, grantDate: "2026-11-16", minutes: 480 });
    insertGrant(s.db, { employeeId: s.emp, leaveTypeId: s.comp, grantDate: "2026-12-01", minutes: 480 });
    const row = async (id: number) =>
      (await s.app.inject({ url: `/api/leave-requests/${id}/print-data` }))
        .json<LeavePrintData>()
        .balanceTable.find((b) => b.leaveTypeId === s.comp);
    s.setToday("2026-12-09");
    const o = await s.createOk(s.day("2026-12-10"));
    s.setToday("2026-12-20");
    const preview = await s.app.inject({
      method: "POST",
      url: "/api/leave-requests/preview",
      payload: { employeeId: s.emp, items: s.day("2026-12-08") },
    });
    expect(preview.json<LeavePreview>().warnings).toEqual([]);
    const c = await s.createOk(s.day("2026-12-08"));
    expect(c.warnings).toEqual([]);
    expect(await row(c.request.id)).toMatchObject({ grantedMinutes: 480, currentMinutes: 480, usedMinutes: 480, remainingMinutes: 0 });
    // 먼저 낸 O의 양식은 그대로
    expect(await row(o.request.id)).toMatchObject({ grantedMinutes: 960, currentMinutes: 480, usedMinutes: 480, remainingMinutes: 480 });
  });
});

describe("적용 대상 직원을 정한 휴가 종류", () => {
  async function restricted() {
    const s = await setup();
    const other = insertEmployee(s.db, { name: "김요원" });
    const special = insertLeaveType(s.db, { name: "특별휴가", sortOrder: 3 });
    execute(s.db, "INSERT INTO leave_type_employees (leave_type_id, employee_id) VALUES (?, ?)", [special, other]);
    const item = { leaveTypeId: special, startAt: "2026-10-26T10:00", endAt: "2026-10-26T19:00" };
    const balanceNames = async (employeeId: number) =>
      (await s.app.inject({ url: `/api/balances?employeeId=${employeeId}&year=2026` }))
        .json<{ name: string }[]>()
        .map((b) => b.name);
    return { ...s, other, special, item, balanceNames };
  }

  it("대상이 아닌 직원: 작성·미리보기 막힘, 잔여·양식에 안 나옴", async () => {
    const s = await restricted();
    const res = await s.create([s.item]);
    expect(res.statusCode).toBe(400);
    expect(res.json().error).toBe("이 직원에게 적용되지 않는 휴가 종류입니다. (특별휴가)");
    const preview = await s.app.inject({
      method: "POST",
      url: "/api/leave-requests/preview",
      payload: { employeeId: s.emp, items: [s.item] },
    });
    expect(preview.json<LeavePreview>().items[0]!.error).toContain("적용되지 않는");
    expect(await s.balanceNames(s.emp)).toEqual(["연차", "병가"]);
    expect(await s.balanceNames(s.other)).toEqual(["연차", "병가", "특별휴가"]);

    const { request } = await s.createOk([{ ...s.item, leaveTypeId: s.annual }]);
    const print = (await s.app.inject({ url: `/api/leave-requests/${request.id}/print-data` })).json<LeavePrintData>();
    expect(print.checkboxes.map((c) => c.name)).toEqual(["연차", "병가"]);
  });

  it("대상 직원은 작성 가능, 대상에서 빠져도 기존 기록은 보이고 그 휴가원 수정 가능", async () => {
    const s = await restricted();
    const res = await s.app.inject({
      method: "POST",
      url: "/api/leave-requests",
      payload: { ...s.body([s.item]), employeeId: s.other },
    });
    expect(res.statusCode).toBe(201);
    const id = res.json<LeaveSaveResult>().request.id;
    execute(s.db, "DELETE FROM leave_type_employees");
    execute(s.db, "INSERT INTO leave_type_employees (leave_type_id, employee_id) VALUES (?, ?)", [s.special, s.emp]);
    expect(await s.balanceNames(s.other)).toContain("특별휴가");
    // 수정 미리보기의 신청 전 잔여에도 보임 (수정 중인 휴가원이 그 기록)
    const preview = await s.app.inject({
      method: "POST",
      url: "/api/leave-requests/preview",
      payload: { employeeId: s.other, excludeRequestId: id, items: [s.item] },
    });
    expect(preview.json<LeavePreview>().balancesBefore.map((b) => b.name)).toContain("특별휴가");
    const put = await s.put(id, {
      ...s.body([{ ...s.item, startAt: "2026-10-27T10:00", endAt: "2026-10-27T19:00" }]),
      employeeId: s.other,
    });
    expect(put.statusCode).toBe(200);
  });

  it("부여·기존 잔여 입력도 대상 직원에게만 (일괄 부여는 한 명이라도 아니면 전부 취소)", async () => {
    const s = await restricted();
    const grant = (employeeIds: number[]) =>
      s.app.inject({
        method: "POST",
        url: "/api/grants/bulk",
        payload: { employeeIds, items: [{ leaveTypeId: s.special, days: 1, hours: 0 }], grantDate: "2026-10-01", note: "" },
      });
    const one = await grant([s.emp]);
    expect(one.statusCode).toBe(400);
    expect(one.json().error).toBe("특별휴가은(는) 홍길동에게 적용되지 않는 휴가 종류입니다.");
    expect((await grant([s.other, s.emp])).statusCode).toBe(400);
    expect(queryAll(s.db, "SELECT * FROM leave_grants WHERE leave_type_id = ?", [s.special])).toEqual([]);
    expect((await grant([s.other])).statusCode).toBe(201);

    const opening = await s.app.inject({
      method: "PUT",
      url: "/api/opening-balances",
      payload: {
        employeeId: s.emp,
        leaveTypeId: s.special,
        year: 2026,
        baseDate: "2026-10-01",
        totalGrantedMinutes: 480,
        remainingMinutes: 480,
      },
    });
    expect(opening.statusCode).toBe(400);
  });
});

describe("적용 대상: 소속·구분 조건", () => {
  it("소속·구분을 함께 고르면 둘 다 맞아야 대상, 새 직원·소속이 바뀐 직원에게도 바로 적용", async () => {
    const s = await setup(); // 홍길동: 아동사업부, 구분 없음
    insertDepartment(s.db, "아동사업부", 1);
    insertDepartment(s.db, "가족사업부", 2);
    const kidAgent = insertEmployee(s.db, { name: "김요원", department: "아동사업부", isSocialServiceAgent: true });
    const familyAgent = insertEmployee(s.db, { name: "박요원", department: "가족사업부", isSocialServiceAgent: true });
    const special = insertLeaveType(s.db, { name: "특별휴가", sortOrder: 3 });
    const put = await s.app.inject({
      method: "PUT",
      url: `/api/leave-types/${special}`,
      payload: {
        name: "특별휴가",
        deducts: true,
        balanceMode: "yearly",
        sortOrder: 3,
        target: { departments: ["아동사업부"], categories: ["사회복무요원"] },
      },
    });
    expect(put.statusCode).toBe(200);
    const has = async (employeeId: number) =>
      (await s.app.inject({ url: `/api/balances?employeeId=${employeeId}&year=2026` }))
        .json<{ name: string }[]>()
        .some((b) => b.name === "특별휴가");
    expect(await has(kidAgent)).toBe(true); // 아동사업부의 요원
    expect(await has(s.emp)).toBe(false); // 아동사업부지만 요원이 아님
    expect(await has(familyAgent)).toBe(false); // 요원이지만 가족사업부
    const item = { leaveTypeId: special, startAt: "2026-10-26T10:00", endAt: "2026-10-26T19:00" };
    const blocked = await s.app.inject({
      method: "POST",
      url: "/api/leave-requests",
      payload: { ...s.body([item]), employeeId: familyAgent },
    });
    expect(blocked.statusCode).toBe(400);

    // 새로 온 아동사업부 요원, 아동사업부로 옮긴 요원
    const newcomer = insertEmployee(s.db, { name: "신입요원", department: "아동사업부", isSocialServiceAgent: true });
    expect(await has(newcomer)).toBe(true);
    execute(s.db, "UPDATE employees SET department = '아동사업부' WHERE id = ?", [familyAgent]);
    expect(await has(familyAgent)).toBe(true);
  });

  it("연차(아동사업부+직원) / 연차-사회복무요원(아동사업부+사회복무요원): 표시 이름이 같아도 겹치지 않음", async () => {
    const s = await setup(); // 기존 "연차"(전체 직원)
    insertDepartment(s.db, "아동사업부", 1);
    insertCategory(s.db, "직원");
    execute(s.db, "UPDATE employees SET category = '직원' WHERE id = ?", [s.emp]);
    insertEmployee(s.db, { name: "김요원", department: "아동사업부", isSocialServiceAgent: true });
    const body = (name: string, category: string) => ({
      name,
      displayName: "연차",
      deducts: true,
      balanceMode: "yearly",
      sortOrder: 5,
      target: { departments: ["아동사업부"], categories: [category] },
    });
    // 기존 연차를 아동사업부의 직원으로 좁힘
    const staff = await s.app.inject({ method: "PUT", url: `/api/leave-types/${s.annual}`, payload: body("연차", "직원") });
    expect(staff.statusCode).toBe(200);
    const agent = await s.app.inject({
      method: "POST",
      url: "/api/leave-types",
      payload: body("연차-사회복무요원", "사회복무요원"),
    });
    expect(agent.statusCode).toBe(201);
  });

  it("소속 이름을 바꾸면 적용 대상도 함께, 적용 대상으로 쓰는 소속은 삭제 불가", async () => {
    const s = await setup();
    const dept = insertDepartment(s.db, "아동사업부", 1);
    const unused = insertDepartment(s.db, "빈소속", 2);
    const special = insertLeaveType(s.db, { name: "특별휴가", sortOrder: 3 });
    const payload = (departments: string[]) => ({
      name: "특별휴가",
      deducts: true,
      balanceMode: "yearly",
      sortOrder: 3,
      target: { departments },
    });
    await s.app.inject({ method: "PUT", url: `/api/leave-types/${special}`, payload: payload(["아동사업부", "빈소속"]) });
    const renamed = await s.app.inject({
      method: "PUT",
      url: `/api/departments/${dept}`,
      payload: { name: "아동청소년부", sortOrder: 1 },
    });
    expect(renamed.statusCode).toBe(200);
    const types = (await s.app.inject({ url: "/api/leave-types" })).json<{ name: string; target: { departments: string[] } }[]>();
    expect(types.find((t) => t.name === "특별휴가")!.target.departments).toEqual(["아동청소년부", "빈소속"]);
    // 직원 소속도 바뀌었으므로 홍길동은 계속 대상
    const balances = (await s.app.inject({ url: `/api/balances?employeeId=${s.emp}&year=2026` })).json<{ name: string }[]>();
    expect(balances.map((b) => b.name)).toContain("특별휴가");

    const del = await s.app.inject({ method: "DELETE", url: `/api/departments/${unused}` });
    expect(del.statusCode).toBe(409);
    expect(del.json().error).toContain("적용 대상으로 쓰는 휴가 종류(특별휴가)");
    await s.app.inject({ method: "PUT", url: `/api/leave-types/${special}`, payload: payload(["아동청소년부"]) });
    expect((await s.app.inject({ method: "DELETE", url: `/api/departments/${unused}` })).statusCode).toBe(204);
  });
});

describe("미차감 휴가원", () => {
  it("차감하는 종류라도 잔여·경고·미리보기·출력에서 사용으로 세지 않음, 수정으로 끄고 켤 수 있음", async () => {
    const s = await setup();
    const items = [{ leaveTypeId: s.sick, startAt: "2026-10-26T10:00", endAt: "2026-10-26T19:00" }];
    const used = async () =>
      (await s.app.inject({ url: `/api/balances?employeeId=${s.emp}&year=2026` }))
        .json<{ leaveTypeId: number; usedMinutes: number }[]>()
        .find((b) => b.leaveTypeId === s.sick)!.usedMinutes;

    // 미리보기: 신청 후 잔여 = 신청 전 잔여, 잔여 부족 경고 없음 (병가는 부여가 없음)
    const preview = (
      await s.app.inject({
        method: "POST",
        url: "/api/leave-requests/preview",
        payload: { employeeId: s.emp, items, noDeduct: true },
      })
    ).json<LeavePreview>();
    expect(preview.totalsByType).toEqual([{ leaveTypeId: s.sick, minutes: 480 }]);
    expect(preview.balancesAfter).toEqual(preview.balancesBefore);
    expect(preview.warnings).toEqual([]);

    const res = await s.create(items, { noDeduct: true });
    expect(res.statusCode).toBe(201);
    const { request, warnings } = res.json<LeaveSaveResult>();
    expect(request.noDeduct).toBe(true);
    expect(request.totalMinutes).toBe(480);
    expect(warnings).toEqual([]);
    expect(await used()).toBe(0);

    // 출력: 누적 사용에 넣지 않음, 금회사용은 사용 시간 그대로 (체크박스는 그대로)
    const print = (await s.app.inject({ url: `/api/leave-requests/${request.id}/print-data` })).json<LeavePrintData>();
    expect(print.balanceTable.find((b) => b.leaveTypeId === s.sick)).toMatchObject({ currentMinutes: 480, usedMinutes: 0 });
    expect(print.checkboxes.find((c) => c.leaveTypeId === s.sick)?.checked).toBe(true);

    // 수정으로 미차감을 끄면 차감 + 잔여 부족 경고, 값을 빼고 보내면 미차감 아님
    const off = await s.put(request.id, s.body(items));
    expect(off.statusCode).toBe(200);
    expect(off.json<LeaveSaveResult>().request.noDeduct).toBe(false);
    expect(off.json<LeaveSaveResult>().warnings.map((w) => w.code)).toEqual(["over_balance"]);
    expect(await used()).toBe(480);

    const on = await s.put(request.id, s.body(items, { noDeduct: true }));
    expect(on.json<LeaveSaveResult>().request.noDeduct).toBe(true);
    expect(await used()).toBe(0);

    // 다른 휴가원의 잔여 부족 경고에도 미차감 휴가원은 들어가지 않음
    insertGrant(s.db, { employeeId: s.emp, leaveTypeId: s.sick, grantDate: "2026-01-01", minutes: 480 });
    const other = await s.createOk([{ leaveTypeId: s.sick, startAt: "2026-10-27T10:00", endAt: "2026-10-27T19:00" }]);
    expect(other.warnings.filter((w) => w.code === "over_balance")).toEqual([]);
  });
});
