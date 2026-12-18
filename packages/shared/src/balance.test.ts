import { describe, expect, it } from "vitest";
import {
  addMonths,
  computeBalances,
  expirePeriod,
  expirePeriodYearOf,
  grantExpiryDate,
  type BalanceTypeInfo,
  type BalanceUsage,
} from "./balance.ts";

const annual: BalanceTypeInfo = { id: 1, name: "연차", deducts: true, balanceMode: "yearly", sortOrder: 1 };
const comp: BalanceTypeInfo = { id: 2, name: "대체휴가", deducts: true, balanceMode: "cumulative", sortOrder: 2 };
const official: BalanceTypeInfo = { id: 3, name: "공가", deducts: false, balanceMode: "yearly", sortOrder: 0 };

describe("computeBalances", () => {
  it("연도별: 그 해 부여·사용만 계산", () => {
    const rows = computeBalances(
      2026,
      [annual],
      [
        { leaveTypeId: 1, grantDate: "2026-01-01", minutes: 15 * 480 },
        { leaveTypeId: 1, grantDate: "2025-01-01", minutes: 15 * 480 },
      ],
      [],
      [
        { leaveTypeId: 1, minutesByYear: { "2026": 480 } },
        { leaveTypeId: 1, minutesByYear: { "2025": 960 } },
      ],
    );
    expect(rows[0]).toMatchObject({ grantedMinutes: 7200, usedMinutes: 480, remainingMinutes: 6720 });
  });

  it("누적: 그 해까지 전체 합계, 이후 연도는 제외", () => {
    const rows = computeBalances(
      2026,
      [comp],
      [
        { leaveTypeId: 2, grantDate: "2025-05-01", minutes: 600 },
        { leaveTypeId: 2, grantDate: "2026-03-01", minutes: 150 },
        { leaveTypeId: 2, grantDate: "2027-01-02", minutes: 999 },
      ],
      [],
      [{ leaveTypeId: 2, minutesByYear: { "2025": 120, "2026": 60, "2027": 30 } }],
    );
    expect(rows[0]).toMatchObject({ grantedMinutes: 750, usedMinutes: 180, remainingMinutes: 570 });
  });

  it("allYearsUsage: 누적·소진은 이후 연도 사용도 셈 (휴가원 낸 순서 기준), 연도별은 그대로", () => {
    const grants = [
      { leaveTypeId: 1, grantDate: "2026-01-01", minutes: 7200 },
      { leaveTypeId: 2, grantDate: "2025-05-01", minutes: 600 },
      { leaveTypeId: 2, grantDate: "2026-03-01", minutes: 150 },
    ];
    const usages: BalanceUsage[] = [
      { leaveTypeId: 1, minutesByYear: { "2026": 480, "2027": 960 } },
      { leaveTypeId: 2, minutesByYear: { "2025": 120, "2026": 60, "2027": 30 } },
    ];
    const rows = computeBalances(2026, [annual, comp], grants, [], usages, { allYearsUsage: true });
    expect(rows[0]).toMatchObject({ usedMinutes: 480, remainingMinutes: 6720 });
    expect(rows[1]).toMatchObject({ grantedMinutes: 750, usedMinutes: 210, remainingMinutes: 540 });
  });

  it("allYearsUsage: 기준 연도 뒤 해의 기존 잔여는 넣지 않고, 그 기준일자 전의 그 해 사용도 누적에 셈", () => {
    // 2026-12-17에 낸 2027-01-05 휴가원. 나중에 2027 기존 잔여(기준일자 01-31)를 넣어도 이 양식은 그대로
    const opening = { leaveTypeId: 2, year: 2027, baseDate: "2027-01-31", totalGrantedMinutes: 1440, usedMinutes: 480 };
    const usage = {
      leaveTypeId: 2,
      minutesByYear: { "2027": 480 },
      byDate: [{ date: "2027-01-05", minutes: 480 }],
      current: true,
    };
    const r = computeBalances(2026, [comp], [{ leaveTypeId: 2, grantDate: "2026-11-02", minutes: 1440 }], [opening], [usage], {
      date: "2026-12-17",
      allYearsUsage: true,
    })[0]!;
    expect(r).toMatchObject({ grantedMinutes: 1440, usedMinutes: 480, remainingMinutes: 960, currentMinutes: 480 });
  });

  it("소진: 누적과 같이 그 해까지 전체 합계", () => {
    const rows = computeBalances(
      2026,
      [{ ...comp, balanceMode: "used_up" }],
      [
        { leaveTypeId: 2, grantDate: "2025-05-01", minutes: 480 },
        { leaveTypeId: 2, grantDate: "2027-01-02", minutes: 999 },
      ],
      [],
      [{ leaveTypeId: 2, minutesByYear: { "2025": 120, "2026": 360, "2027": 30 } }],
    );
    expect(rows[0]).toMatchObject({
      balanceMode: "used_up",
      periodStart: null,
      grantedMinutes: 480,
      usedMinutes: 480,
      remainingMinutes: 0,
    });
  });

  it("기존 잔여량 입력: 총 부여는 부여로, 기존 사용량은 사용으로 반영", () => {
    const rows = computeBalances(
      2026,
      [annual],
      [],
      [{ leaveTypeId: 1, year: 2026, baseDate: "2026-10-01", totalGrantedMinutes: 7200, usedMinutes: 15 * 480 - 2400 }],
      [{ leaveTypeId: 1, minutesByYear: { "2026": 480 } }],
    );
    expect(rows[0]).toMatchObject({ grantedMinutes: 7200, usedMinutes: 4800 + 480, remainingMinutes: 1920 });
  });

  describe("기존 잔여량 기준일자 (2026-10-19, 그날까지의 부여·사용은 입력값에 포함)", () => {
    const opening = { leaveTypeId: 1, year: 2026, baseDate: "2026-10-19", totalGrantedMinutes: 7200, usedMinutes: 2400 };
    const usage = (byDate: { date: string; minutes: number }[]) => ({
      leaveTypeId: 1,
      minutesByYear: { "2026": byDate.reduce((sum, d) => sum + d.minutes, 0) },
      byDate,
    });

    it("기준일자 이전(당일 포함) 휴가원은 더하지 않음", () => {
      const rows = computeBalances(2026, [annual], [], [opening], [
        usage([{ date: "2026-10-05", minutes: 480 }]),
        usage([{ date: "2026-10-19", minutes: 240 }]),
      ]);
      expect(rows[0]).toMatchObject({ grantedMinutes: 7200, usedMinutes: 2400, remainingMinutes: 4800 });
    });

    it("기준일자 이후 휴가원은 더함", () => {
      const rows = computeBalances(2026, [annual], [], [opening], [usage([{ date: "2026-10-20", minutes: 480 }])]);
      expect(rows[0]).toMatchObject({ usedMinutes: 2880, remainingMinutes: 4320 });
    });

    it("기준일자에 걸친 휴가원은 기준일자 이후 날짜만 더함", () => {
      const rows = computeBalances(2026, [annual], [], [opening], [
        usage([
          { date: "2026-10-16", minutes: 480 },
          { date: "2026-10-19", minutes: 480 },
          { date: "2026-10-20", minutes: 480 },
        ]),
      ]);
      expect(rows[0]).toMatchObject({ usedMinutes: 2400 + 480 });
    });

    it("날짜별 사용이 없으면 그 해 사용 전체를 더함 (모두 기준일자 뒤인 항목)", () => {
      const rows = computeBalances(2026, [annual], [], [opening], [{ leaveTypeId: 1, minutesByYear: { "2026": 480 } }]);
      expect(rows[0]).toMatchObject({ usedMinutes: 2880 });
    });

    it("기준일자까지(당일 포함)의 부여는 총 부여량에 포함되어 더하지 않음", () => {
      const rows = computeBalances(
        2026,
        [annual],
        [
          { leaveTypeId: 1, grantDate: "2026-01-01", minutes: 15 * 480 },
          { leaveTypeId: 1, grantDate: "2026-10-19", minutes: 480 },
          { leaveTypeId: 1, grantDate: "2026-10-20", minutes: 480 },
        ],
        [opening],
        [],
      );
      expect(rows[0]).toMatchObject({ grantedMinutes: 7200 + 480, usedMinutes: 2400, remainingMinutes: 5280 });
    });

    it("기존 잔여 입력이 없는 연도의 사용·부여는 그대로 (누적 종류)", () => {
      const cumulativeOpening = { ...opening, leaveTypeId: 2, totalGrantedMinutes: 600 };
      const rows = computeBalances(
        2026,
        [comp],
        [{ leaveTypeId: 2, grantDate: "2025-05-01", minutes: 600 }],
        [cumulativeOpening],
        [
          {
            leaveTypeId: 2,
            minutesByYear: { "2025": 60, "2026": 120 },
            byDate: [
              { date: "2025-12-31", minutes: 60 },
              { date: "2026-01-02", minutes: 120 },
            ],
          },
        ],
      );
      // 2025: 부여 600·사용 60 그대로, 2026: 총 부여 10h·기존 사용 2400, 01-02 사용은 기준일자 전이라 제외
      expect(rows[0]).toMatchObject({ grantedMinutes: 600 + 600, usedMinutes: 60 + 2400 });
    });
  });

  it("기준일(휴가 날짜)을 주면 그날까지 받은 부여만 셈 (연도별·누적·소진)", () => {
    const grants = [
      { leaveTypeId: 1, grantDate: "2026-01-01", minutes: 7200 },
      { leaveTypeId: 1, grantDate: "2026-11-27", minutes: 480 },
      { leaveTypeId: 2, grantDate: "2025-05-01", minutes: 600 },
      { leaveTypeId: 2, grantDate: "2026-11-27", minutes: 180 },
    ];
    const types = [annual, comp, { ...comp, id: 5, balanceMode: "used_up" as const }];
    const usedUpGrants = [...grants, { leaveTypeId: 5, grantDate: "2026-11-27", minutes: 180 }];
    const before = computeBalances(2026, types, usedUpGrants, [], [], { date: "2026-11-26" });
    expect(before.map((r) => r.grantedMinutes)).toEqual([7200, 600, 0]);
    // 부여일 당일 휴가는 그 부여를 씀
    const on = computeBalances(2026, types, usedUpGrants, [], [], { date: "2026-11-27" });
    expect(on.map((r) => r.grantedMinutes)).toEqual([7680, 780, 180]);
    // 기준일 없이 연도만 보면 (잔여 현황) 그 해 부여 모두
    expect(computeBalances(2026, types, usedUpGrants, [], []).map((r) => r.grantedMinutes)).toEqual([7680, 780, 180]);
  });

  it("차감하지 않는 종류는 잔여 null, 표시 순서대로 정렬", () => {
    const rows = computeBalances(2026, [annual, official], [], [], [
      { leaveTypeId: 3, minutesByYear: { "2026": 480 } },
    ]);
    expect(rows.map((r) => r.leaveTypeId)).toEqual([3, 1]);
    expect(rows[0]).toMatchObject({ usedMinutes: 480, remainingMinutes: null });
  });
});

describe("정한 날짜에 소멸", () => {
  const fiscal: BalanceTypeInfo = {
    id: 4,
    name: "특별휴가",
    deducts: true,
    balanceMode: "expire_date",
    sortOrder: 1,
    expireMonth: 2,
    expireDay: 28,
  };
  const day = (date: string, minutes: number) => ({ leaveTypeId: 4, minutesByYear: {}, byDate: [{ date, minutes }] });

  it("기간: 소멸일 다음 날 시작, 기간 이름 = 시작하는 해 (2월 말일은 윤년에도 말일까지)", () => {
    expect(expirePeriod(2026, 2, 28)).toEqual({ start: "2026-03-01", end: "2027-02-28" });
    expect(expirePeriod(2027, 2, 28)).toEqual({ start: "2027-03-01", end: "2028-02-29" });
    expect(expirePeriod(2026, 12, 31)).toEqual({ start: "2026-01-01", end: "2026-12-31" });
    expect(expirePeriod(2026, 6, 30)).toEqual({ start: "2026-07-01", end: "2027-06-30" });
    expect(expirePeriod(2026, 6, 15)).toEqual({ start: "2026-06-16", end: "2027-06-15" });
    expect(expirePeriodYearOf("2027-02-10", 2, 28)).toBe(2026);
    expect(expirePeriodYearOf("2027-03-01", 2, 28)).toBe(2027);
  });

  it("그 기간의 부여·사용만, 소멸일이 지나면 남은 양은 다음 기간으로 넘어가지 않음", () => {
    const grants = [
      { leaveTypeId: 4, grantDate: "2026-03-01", minutes: 10 * 480 },
      { leaveTypeId: 4, grantDate: "2027-03-01", minutes: 10 * 480 },
    ];
    const usages = [day("2027-02-10", 480), day("2027-03-05", 960)];
    const p2026 = computeBalances(2026, [fiscal], grants, [], usages)[0]!;
    expect(p2026).toMatchObject({
      year: 2026,
      periodStart: "2026-03-01",
      periodEnd: "2027-02-28",
      grantedMinutes: 4800,
      usedMinutes: 480,
      remainingMinutes: 4320,
    });
    const p2027 = computeBalances(2027, [fiscal], grants, [], usages)[0]!;
    expect(p2027).toMatchObject({ grantedMinutes: 4800, usedMinutes: 960, remainingMinutes: 3840 });
    // 기준일을 주면 그날이 든 기간 (2027-02-10 → 2026 기간)
    expect(computeBalances(2027, [fiscal], grants, [], usages, { date: "2027-02-10" })[0]).toMatchObject({ year: 2026 });
  });

  it("기준일을 주면 그 기간 안에서도 그날까지 받은 부여만 셈", () => {
    const grants = [
      { leaveTypeId: 4, grantDate: "2026-03-01", minutes: 4800 },
      { leaveTypeId: 4, grantDate: "2026-11-27", minutes: 180 },
    ];
    expect(computeBalances(2026, [fiscal], grants, [], [], { date: "2026-11-26" })[0]).toMatchObject({ grantedMinutes: 4800 });
    expect(computeBalances(2026, [fiscal], grants, [], [], { date: "2026-11-27" })[0]).toMatchObject({ grantedMinutes: 4980 });
  });

  it("기존 잔여량: 기준일자가 든 기간에 넣고, 그 기간의 기준일자까지 부여·사용은 다시 더하지 않음", () => {
    const rows = computeBalances(
      2026,
      [fiscal],
      [
        { leaveTypeId: 4, grantDate: "2026-03-01", minutes: 4800 },
        { leaveTypeId: 4, grantDate: "2026-12-01", minutes: 480 },
      ],
      [{ leaveTypeId: 4, year: 2026, baseDate: "2026-10-01", totalGrantedMinutes: 4800, usedMinutes: 960 }],
      [day("2026-09-01", 480), day("2026-10-02", 240)],
    );
    expect(rows[0]).toMatchObject({ grantedMinutes: 4800 + 480, usedMinutes: 960 + 240 });
  });

  it("기존 잔여량이 한 기간에 둘이면 기준일자가 늦은 것만 씀 (그 시점의 잔여)", () => {
    // 소멸일 2/28 → 2025 기간 = 2025-03-01~2026-02-28. 연도 키가 다른 두 기록이 같은 기간에 듦
    const openings = [
      { leaveTypeId: 4, year: 2025, baseDate: "2025-12-31", totalGrantedMinutes: 4800, usedMinutes: 960 },
      { leaveTypeId: 4, year: 2026, baseDate: "2026-01-15", totalGrantedMinutes: 4800, usedMinutes: 1440 },
    ];
    const rows = computeBalances(2025, [fiscal], [], openings, [day("2026-01-10", 480), day("2026-01-20", 480)], {
      date: "2026-01-20",
    });
    expect(rows[0]).toMatchObject({ year: 2025, grantedMinutes: 4800, usedMinutes: 1440 + 480 });
  });

  it("출력하는 휴가원 몫(current 사용): 그 기간 날짜 몫 (기존 잔여 기준일자 이전도 연도별처럼 셈)", () => {
    const mine = (dates: string[]) => ({
      leaveTypeId: 4,
      minutesByYear: {},
      byDate: dates.map((date) => ({ date, minutes: 480 })),
      current: true,
    });
    const opening = { leaveTypeId: 4, year: 2026, baseDate: "2026-05-31", totalGrantedMinutes: 7200, usedMinutes: 1920 };
    // 기간 경계(2/28)를 걸치면 이 기간 몫만
    const cross = computeBalances(2026, [fiscal], [], [], [mine(["2027-02-26", "2027-03-02"])], { date: "2027-02-26" });
    expect(cross[0]).toMatchObject({ usedMinutes: 480, currentMinutes: 480 });
    // 기준일자(5/31) 이전 휴가는 기존 사용량에 들어 있어 누적에 다시 더하지 않지만 금회로는 보임
    const before = computeBalances(2026, [fiscal], [], [opening], [mine(["2026-04-10"])], { date: "2026-04-10" });
    expect(before[0]).toMatchObject({ usedMinutes: 1920, currentMinutes: 480 });
  });
});

describe("부여 후 기간이 지나면 소멸", () => {
  const comp6: BalanceTypeInfo = {
    id: 5,
    name: "대체휴가",
    deducts: true,
    balanceMode: "grant_period",
    sortOrder: 1,
    validMonths: 6,
  };
  const grant = (grantDate: string, minutes: number) => ({ leaveTypeId: 5, grantDate, minutes });
  const use = (date: string, minutes: number) => ({ leaveTypeId: 5, minutesByYear: {}, byDate: [{ date, minutes }] });

  it("쓸 수 있는 마지막 날 = 부여일 + 기간 − 1일 (그 달에 없는 날은 말일)", () => {
    expect(grantExpiryDate("2026-03-01", 12)).toBe("2027-02-28");
    expect(grantExpiryDate("2026-01-15", 6)).toBe("2026-07-14");
    expect(addMonths("2026-08-31", 6)).toBe("2027-02-28");
  });

  it("기준일에 쓸 수 있는 부여만 셈, 기간이 지난 부여의 남은 양은 사라짐", () => {
    const grants = [grant("2026-01-10", 300), grant("2026-05-01", 120)];
    // 01-10 부여는 07-09까지. 6월에 60분 사용
    const usages = [use("2026-06-01", 60)];
    const june = computeBalances(2026, [comp6], grants, [], usages, { date: "2026-06-15" })[0]!;
    expect(june).toMatchObject({ grantedMinutes: 420, usedMinutes: 60, remainingMinutes: 360 });
    // 7/10이면 01-10 부여(남은 240분)가 사라지고 05-01 부여 120분만 남음
    const july = computeBalances(2026, [comp6], grants, [], usages, { date: "2026-07-10" })[0]!;
    expect(july).toMatchObject({ grantedMinutes: 120, usedMinutes: 0, remainingMinutes: 120 });
  });

  it("해를 넘기는 휴가: 기준일에 쓸 수 있는 부여의 소멸일까지는 다음 해 사용도 그 부여에서 씀", () => {
    const year12: BalanceTypeInfo = { ...comp6, validMonths: 12 };
    const day = 480;
    // 12-22~12-31 7일 + 1월 10일 (휴가원 하나 = current)
    const dates = ["2026-12-22", "2026-12-23", "2026-12-24", "2026-12-28", "2026-12-29", "2026-12-30", "2026-12-31",
      "2027-01-04", "2027-01-05", "2027-01-06", "2027-01-07", "2027-01-08", "2027-01-11", "2027-01-12", "2027-01-13",
      "2027-01-14", "2027-01-15"];
    const leave = { leaveTypeId: 5, minutesByYear: {}, byDate: dates.map((date) => ({ date, minutes: day })), current: true };
    // 2026-11-30 부여 15일 (2027-11-29까지): 17일 모두 이 부여에서 → 2일 부족
    const r = computeBalances(2026, [year12], [grant("2026-11-30", 15 * day)], [], [leave], { date: "2026-12-22" })[0]!;
    expect(r).toMatchObject({ grantedMinutes: 15 * day, usedMinutes: 17 * day, remainingMinutes: -2 * day, currentMinutes: 17 * day });
    // 2026-01-07 부여 15일 (2027-01-06까지): 12월 7일 + 1월 4~6일 3일만 이 부여에서, 그 뒤는 그 날짜로 볼 때
    const old = computeBalances(2026, [year12], [grant("2026-01-07", 15 * day)], [], [leave], { date: "2026-12-22" })[0]!;
    expect(old).toMatchObject({ usedMinutes: 10 * day, remainingMinutes: 5 * day, currentMinutes: 10 * day });
  });

  it("사용은 먼저 사라질 부여부터, 모자라면 다음 부여에서 먼저 갚음", () => {
    const grants = [grant("2026-01-10", 120), grant("2026-03-01", 300)];
    const usages = [use("2026-03-10", 180)]; // 01-10 부여 120 + 03-01 부여 60
    const r = computeBalances(2026, [comp6], grants, [], usages, { date: "2026-07-10" })[0]!;
    expect(r).toMatchObject({ grantedMinutes: 300, usedMinutes: 60, remainingMinutes: 240 });

    // 부여 전에 쓴 60분은 빚 → 다음 부여에서 갚음
    const debt = computeBalances(2026, [comp6], [grant("2026-04-01", 300)], [], [use("2026-03-20", 60)], {
      date: "2026-04-02",
    })[0]!;
    expect(debt).toMatchObject({ grantedMinutes: 300, usedMinutes: 60, remainingMinutes: 240 });
    // 갚을 부여가 없으면 음수
    const short = computeBalances(2026, [comp6], [], [], [use("2026-03-20", 60)], { date: "2026-03-21" })[0]!;
    expect(short.remainingMinutes).toBe(-60);
  });

  it("기준일까지 생긴 빚은 그 뒤(같은 해) 부여에서 갚더라도 기준일 잔여에는 남음", () => {
    // 04-01 부여는 03-21에 쓸 수 없음 → 03-20에 쓴 60분은 03-21 기준 부족
    const before = computeBalances(2026, [comp6], [grant("2026-04-01", 300)], [], [use("2026-03-20", 60)], {
      date: "2026-03-21",
    })[0]!;
    expect(before).toMatchObject({ grantedMinutes: 0, usedMinutes: 60, remainingMinutes: -60 });
    // 모자란 만큼만: 09-01 300분으로 11-10의 480분 중 180분이 모자람
    const partial = computeBalances(
      2026,
      [comp6],
      [grant("2026-09-01", 300), grant("2026-12-01", 480)],
      [],
      [use("2026-11-10", 480)],
      { date: "2026-11-10" },
    )[0]!;
    expect(partial).toMatchObject({ grantedMinutes: 300, usedMinutes: 480, remainingMinutes: -180 });
    // 기준일 뒤 빚(11-20)을 기준일 뒤 부여(12-01)가 갚으면 그 둘은 상쇄 → 기준일 빚만 남음 (이중으로 세지 않음)
    const both = computeBalances(
      2026,
      [comp6],
      [grant("2026-12-01", 480)],
      [],
      [use("2026-11-10", 480), use("2026-11-20", 480)],
      { date: "2026-11-10" },
    )[0]!;
    expect(both).toMatchObject({ grantedMinutes: 0, usedMinutes: 480, remainingMinutes: -480 });
    // 잔여 현황(오늘 기준): 기준일 뒤에만 생긴 빚을 기준일 뒤 부여가 갚으면 기준일 잔여는 그대로
    // (휴가원 기준일로 볼 때는 기준일 뒤 부여를 넣지 않음)
    const later = computeBalances(
      2026,
      [comp6],
      [grant("2026-09-01", 480), grant("2026-12-20", 480)],
      [],
      [use("2026-12-10", 960)],
      { today: "2026-11-10" },
    )[0]!;
    expect(later).toMatchObject({ grantedMinutes: 480, usedMinutes: 480, remainingMinutes: 0 });
    // 기준일 뒤에 신청해 둔 휴가로 생긴 빚이 그 해 말까지 남으면 미리 뺌
    const ahead = computeBalances(2026, [comp6], [grant("2026-09-01", 480)], [], [use("2026-12-10", 960)], {
      date: "2026-11-10",
    })[0]!;
    expect(ahead).toMatchObject({ grantedMinutes: 480, usedMinutes: 960, remainingMinutes: -480 });
  });

  it("휴가 날짜로 볼 때는 그날 쓸 수 있는 부여가 모두 소멸한 뒤 생기는 부족은 넣지 않음 (잔여 현황은 미리 뺌)", () => {
    // 06-01 부여는 11-30까지. 12-21 사용은 쓸 부여가 없어 부족이지만 11-10에 쓸 수 있는 양과는 무관
    const grants = [grant("2026-06-01", 480)];
    const usages = [use("2026-12-21", 480)];
    const nov10 = computeBalances(2026, [comp6], grants, [], usages, { date: "2026-11-10" })[0]!;
    expect(nov10).toMatchObject({ grantedMinutes: 480, usedMinutes: 0, remainingMinutes: 480 });
    // 그 날짜로 보면 부족
    expect(computeBalances(2026, [comp6], grants, [], usages, { date: "2026-12-21" })[0]).toMatchObject({
      remainingMinutes: -480,
    });
    // 잔여 현황(오늘 기준)은 그 해 말까지 생길 부족을 미리 뺌
    expect(computeBalances(2026, [comp6], grants, [], usages, { today: "2026-11-10" })[0]).toMatchObject({
      usedMinutes: 480,
      remainingMinutes: 0,
    });
  });

  it("출력하는 휴가원 몫의 부족: 기준일에 쓸 수 있는 부여가 모두 소멸한 뒤면 휴가현황 밖, 쓸 수 있는 부여가 없으면 부족", () => {
    const mine = (date: string, minutes: number) => ({ ...use(date, minutes), current: true });
    // 06-01 부여는 11-30까지 → 12-21은 11-10 휴가현황 밖 (금회·사용에 넣지 않음)
    const outside = computeBalances(2026, [comp6], [grant("2026-06-01", 480)], [], [mine("2026-12-21", 480)], {
      date: "2026-11-10",
    })[0]!;
    expect(outside).toMatchObject({ grantedMinutes: 480, usedMinutes: 0, remainingMinutes: 480, currentMinutes: 0 });
    // 기준일에 쓸 수 있는 부여가 없으면 이 휴가원이 부족한 것
    const short = computeBalances(2026, [comp6], [], [], [mine("2026-11-20", 480)], { date: "2026-11-10" })[0]!;
    expect(short).toMatchObject({ grantedMinutes: 0, usedMinutes: 480, remainingMinutes: -480, currentMinutes: 480 });
  });

  it("제출일에 쓸 수 있는 부여가 없으면 이번 휴가원의 다음 해 사용도 부족 (다른 휴가원의 것은 넣지 않음)", () => {
    const mine = (date: string, minutes: number) => ({ ...use(date, minutes), current: true });
    // 12-28에 낸 2027-01-05 휴가원. 부여가 없거나 03-01 부여(08-31 소멸)만 있음
    for (const grants of [[], [grant("2026-03-01", 480)]]) {
      const r = computeBalances(2026, [comp6], grants, [], [mine("2027-01-05", 480)], { date: "2026-12-28" })[0]!;
      expect(r).toMatchObject({ grantedMinutes: 0, usedMinutes: 480, remainingMinutes: -480, currentMinutes: 480 });
    }
    expect(computeBalances(2026, [comp6], [], [], [use("2027-01-05", 480)], { date: "2026-12-28" })[0]).toMatchObject({
      usedMinutes: 0,
      remainingMinutes: 0,
    });
  });

  it("늦게 낸 앞 날짜 휴가가 먼저 소멸하는 부여를 가져가 먼저 낸 휴가원을 다른 부여로 밀어내면, 그만큼 금회 (휴가현황 밖 아님)", () => {
    const month1: BalanceTypeInfo = { ...comp6, validMonths: 1 };
    const mine = (date: string, minutes: number) => ({ ...use(date, minutes), current: true });
    // 11-16 부여(12-15까지), 12-01 부여(12-31까지). 12-09에 12-10 휴가원 O, 12-20에 12-08 휴가원 C를 냄
    const grants = [grant("2026-11-16", 480), grant("2026-12-01", 480)];
    const o = computeBalances(2026, [month1], grants, [], [mine("2026-12-10", 480)], { date: "2026-12-09" })[0]!;
    expect(o).toMatchObject({ grantedMinutes: 960, usedMinutes: 480, remainingMinutes: 480, currentMinutes: 480 });
    // C가 11-16 부여(12-20에는 소멸)를 쓰고 O는 12-01 부여로 밀림 → C 때문에 12-20 잔여가 1일 줆
    const c = computeBalances(2026, [month1], grants, [], [use("2026-12-10", 480), mine("2026-12-08", 480)], {
      date: "2026-12-20",
    })[0]!;
    expect(c).toMatchObject({ grantedMinutes: 480, usedMinutes: 480, remainingMinutes: 0, currentMinutes: 480 });
  });

  it("제출일 기준으로 볼 때 다음 해 기존 잔여는 넣지 않음 (그 기준일자로 사용을 덮거나 부족을 갚지 않음)", () => {
    const year12: BalanceTypeInfo = { ...comp6, validMonths: 12 };
    const mine = (date: string, minutes: number) => ({ ...use(date, minutes), current: true });
    // 10-01 2일 부여(2027-09-30까지). 12-20에 낸 2027-01-05 휴가원. 나중에 2027 기존 잔여(기준일자 01-15)를 넣어도 그대로
    const opening2027 = { leaveTypeId: 5, year: 2027, baseDate: "2027-01-15", totalGrantedMinutes: 1440, usedMinutes: 480 };
    const crossing = computeBalances(2026, [year12], [grant("2026-10-01", 960)], [opening2027], [mine("2027-01-05", 480)], {
      date: "2026-12-20",
    })[0]!;
    expect(crossing).toMatchObject({ grantedMinutes: 960, usedMinutes: 480, remainingMinutes: 480, currentMinutes: 480 });
    // 04-01 4시간 부여(2027-03-31까지). 06-20에 낸 11-02 하루 → 4시간 부족. 2027 기존 잔여(기준일자 01-11)가 그 부족을 갚지 않음
    const opening = { leaveTypeId: 5, year: 2027, baseDate: "2027-01-11", totalGrantedMinutes: 480, usedMinutes: 0 };
    const short = computeBalances(2026, [year12], [grant("2026-04-01", 240)], [opening], [mine("2026-11-02", 480)], {
      date: "2026-06-20",
    })[0]!;
    expect(short).toMatchObject({ grantedMinutes: 240, usedMinutes: 480, remainingMinutes: -240, currentMinutes: 480 });
  });

  it("기존 잔여량은 그 연도 안이면 기준일자 전 날짜에도 쓸 수 있는 부여로 봄 (연도별과 같게)", () => {
    const opening = { leaveTypeId: 5, year: 2026, baseDate: "2026-10-19", totalGrantedMinutes: 7200, usedMinutes: 2400 };
    // 03-01 부여는 기준일자 전이라 이미 총 부여량에 들어 있음
    const before = computeBalances(2026, [comp6], [grant("2026-03-01", 7200)], [opening], [], { date: "2026-09-01" })[0]!;
    expect(before).toMatchObject({ grantedMinutes: 7200, usedMinutes: 2400, remainingMinutes: 4800 });
  });

  it("출력하는 휴가원 몫(current 사용): 그 휴가원을 넣어서 늘어난 사용 (제출일 기준은 제출일 뒤 부여가 없음)", () => {
    const mine = (date: string, minutes: number) => ({ ...use(date, minutes), current: true });
    // 날짜가 이른 휴가원(11-02)을 나중에 내면 10-01 부여를 먼저 써서, 먼저 낸 뒤 날짜 휴가원 하나(11-16)가 부족해짐 → 그 1일이 금회
    const shifted = computeBalances(
      2026,
      [comp6],
      [grant("2026-10-01", 960)],
      [],
      [use("2026-11-09", 480), use("2026-11-16", 480), mine("2026-11-02", 480)],
      { date: "2026-11-02" },
    )[0]!;
    expect(shifted).toMatchObject({ grantedMinutes: 960, usedMinutes: 1440, remainingMinutes: -480, currentMinutes: 480 });
    // 부족분: 11-01 부여는 이 휴가원의 11-10이 씀 → 다른 휴가원 11-15와 이 휴가원 11-20이 부족. 늘어난 사용 = 2일
    const debt = computeBalances(
      2026,
      [comp6],
      [grant("2026-11-01", 480)],
      [],
      [use("2026-11-15", 480), mine("2026-11-10", 480), mine("2026-11-20", 480)],
      { date: "2026-11-10" },
    )[0]!;
    expect(debt).toMatchObject({ grantedMinutes: 480, usedMinutes: 1440, currentMinutes: 960 });
    // 기존 잔여 기준일자(10-19)까지의 휴가는 기존 사용량에 들어 있어 누적에 다시 더하지 않지만 금회로는 보임 (연도별과 같게)
    const opening = { leaveTypeId: 5, year: 2026, baseDate: "2026-10-19", totalGrantedMinutes: 7200, usedMinutes: 2400 };
    const onBase = computeBalances(2026, [comp6], [], [opening], [mine("2026-10-19", 480)], { date: "2026-10-19" })[0]!;
    expect(onBase).toMatchObject({ grantedMinutes: 7200, usedMinutes: 2400, currentMinutes: 480 });
    // current 사용이 없으면 currentMinutes 없음
    expect(computeBalances(2026, [comp6], [], [], [use("2026-11-10", 60)], { date: "2026-11-10" })[0]).not.toHaveProperty(
      "currentMinutes",
    );
  });

  it("금회는 이번 휴가원의 사용을 넘지 않음 (같은 해 기존 잔여의 기준일자가 제출일 뒤라 누적이 부족분을 두 번 셀 때도)", () => {
    const mine = (date: string, minutes: number) => ({ ...use(date, minutes), current: true });
    // 2026 기존 잔여(기준일자 06-15, 총 2일, 사용 4시간). 지난해 12-22 하루를 03-20에 냄
    const opening = { leaveTypeId: 5, year: 2026, baseDate: "2026-06-15", totalGrantedMinutes: 960, usedMinutes: 240 };
    const late = computeBalances(2026, [comp6], [], [opening], [mine("2025-12-22", 480)], { date: "2026-03-20" })[0]!;
    expect(late.currentMinutes).toBe(480);
    // 2025-10-01 4시간 부여가 있고 01-05에 냄
    const partly = computeBalances(2026, [comp6], [grant("2025-10-01", 240)], [opening], [mine("2025-12-22", 480)], {
      date: "2026-01-05",
    })[0]!;
    expect(partly.currentMinutes).toBe(480);
  });

  it("기준일을 주면 그날 뒤 부여는 넣지 않음 (부르는 쪽이 거르지 않아도)", () => {
    const year12: BalanceTypeInfo = { ...comp6, validMonths: 12 };
    const mine = (date: string, minutes: number) => ({ ...use(date, minutes), current: true });
    // 07-01에 낸 07-15 휴가원. 08-01 부여는 제출일 뒤라 다른 휴가원의 09-01 사용을 받아 주지 않음
    const r = computeBalances(
      2026,
      [year12],
      [grant("2026-01-01", 480), grant("2026-08-01", 480)],
      [],
      [use("2026-09-01", 480), mine("2026-07-15", 480)],
      { date: "2026-07-01" },
    )[0]!;
    expect(r).toMatchObject({ grantedMinutes: 480, usedMinutes: 960, remainingMinutes: -480, currentMinutes: 480 });
  });

  it("연도만 주면 올해는 오늘, 지난해는 12/31 기준. 기준일 뒤에 신청해 둔 휴가도 사용에 넣음 (해를 넘겨도 그 부여 소멸일까지)", () => {
    const grants = [grant("2026-09-01", 300)];
    const usages = [use("2026-11-02", 120), use("2027-01-05", 60)];
    const now = computeBalances(2026, [comp6], grants, [], usages, { today: "2026-10-20" })[0]!;
    // 09-01 부여는 2027-02-28까지라 2027-01-05 사용도 이 부여에서 씀
    expect(now).toMatchObject({ grantedMinutes: 300, usedMinutes: 180, remainingMinutes: 120 });
    const last = computeBalances(2025, [comp6], grants, [], usages, { today: "2026-10-20" })[0]!;
    expect(last).toMatchObject({ grantedMinutes: 0, remainingMinutes: 0 });
  });

  it("기존 잔여량은 기준일자에 받은 부여로 봄", () => {
    const r = computeBalances(
      2026,
      [comp6],
      [grant("2026-02-01", 600)], // 기준일자 전 → 이미 총 부여량에 포함
      [{ leaveTypeId: 5, year: 2026, baseDate: "2026-03-01", totalGrantedMinutes: 600, usedMinutes: 120 }],
      [use("2026-02-15", 60), use("2026-04-01", 60)],
      { date: "2026-08-31" },
    )[0]!;
    expect(r).toMatchObject({ grantedMinutes: 600, usedMinutes: 180, remainingMinutes: 420 });
    // 03-01 + 6개월 → 08-31 까지
    expect(computeBalances(2026, [comp6], [], [{ leaveTypeId: 5, year: 2026, baseDate: "2026-03-01", totalGrantedMinutes: 600, usedMinutes: 120 }], [], { date: "2026-09-01" })[0]).toMatchObject({ grantedMinutes: 0, remainingMinutes: 0 });
  });
});

describe("다음 소멸 (nextExpiry)", () => {
  const comp6: BalanceTypeInfo = { id: 5, name: "대체휴가", deducts: true, balanceMode: "grant_period", sortOrder: 1, validMonths: 6 };
  const grant = (leaveTypeId: number, grantDate: string, minutes: number) => ({ leaveTypeId, grantDate, minutes });
  const use = (leaveTypeId: number, date: string, minutes: number) => ({
    leaveTypeId,
    minutesByYear: { [date.slice(0, 4)]: minutes },
    byDate: [{ date, minutes }],
  });

  it("부여 후 기간: 남은 양이 있는 부여분 중 가장 먼저 소멸하는 것 (신청해 둔 뒤 날짜 휴가도 뺌)", () => {
    const grants = [grant(5, "2026-01-10", 300), grant(5, "2026-05-01", 120)]; // 07-09, 10-31 까지
    const today = "2026-06-15";
    const r = computeBalances(2026, [comp6], grants, [], [use(5, "2026-06-01", 60), use(5, "2026-07-01", 60)], { today })[0]!;
    expect(r.nextExpiry).toEqual({ date: "2026-07-09", minutes: 180 });
    // 먼저 소멸할 부여분을 다 쓰면 다음 부여분
    const allUsed = computeBalances(2026, [comp6], grants, [], [use(5, "2026-06-01", 300)], { today })[0]!;
    expect(allUsed.nextExpiry).toEqual({ date: "2026-10-31", minutes: 120 });
    // 소멸일이 같은 부여분은 합침
    const same = computeBalances(2026, [comp6], [grant(5, "2026-03-02", 60), grant(5, "2026-03-02", 30)], [], [], { today })[0]!;
    expect(same.nextExpiry).toEqual({ date: "2026-09-01", minutes: 90 });
    // 남은 양이 없으면 null
    expect(computeBalances(2026, [comp6], [grant(5, "2026-03-02", 60)], [], [use(5, "2026-04-01", 60)], { today })[0]!.nextExpiry).toBeNull();
  });

  it("연도별·정한 날짜 소멸: 기간 끝날과 잔여. 잔여가 없거나 지난 기간이면 null", () => {
    const annual: BalanceTypeInfo = { id: 1, name: "연차", deducts: true, balanceMode: "yearly", sortOrder: 1 };
    const fixed: BalanceTypeInfo = { id: 6, name: "연가", deducts: true, balanceMode: "expire_date", sortOrder: 2, expireMonth: 2, expireDay: 28 };
    const today = "2026-12-01";
    const rows = computeBalances(2026, [annual, fixed], [grant(1, "2026-01-01", 7200), grant(6, "2026-03-01", 4800)], [], [use(1, "2026-12-24", 480)], { today });
    expect(rows[0]!.nextExpiry).toEqual({ date: "2026-12-31", minutes: 6720 });
    expect(rows[1]!.nextExpiry).toEqual({ date: "2027-02-28", minutes: 4800 });
    // 다 쓴 종류
    expect(computeBalances(2026, [annual], [grant(1, "2026-01-01", 480)], [], [use(1, "2026-05-01", 480)], { today })[0]!.nextExpiry).toBeNull();
    // 지난해는 이미 소멸
    expect(computeBalances(2025, [annual], [grant(1, "2025-01-01", 480)], [], [], { today })[0]!.nextExpiry).toBeNull();
  });

  it("정한 날짜 소멸: 올해 기간이 아직 시작 전(1/1~소멸일)이면 지금 쓰는 기간의 끝과 잔여", () => {
    const fixed: BalanceTypeInfo = { id: 6, name: "연가", deducts: true, balanceMode: "expire_date", sortOrder: 1, expireMonth: 2, expireDay: 28 };
    const row = computeBalances(2027, [fixed], [grant(6, "2026-03-01", 4800)], [], [use(6, "2027-01-20", 480)], { today: "2027-01-15" })[0]!;
    // 칸(2027년 기간 = 2027.3.1~)은 아직 부여 전이지만, 지금 쓰는 2026년 기간의 남은 양이 2.28에 사라짐
    expect(row).toMatchObject({ periodStart: "2027-03-01", remainingMinutes: 0 });
    expect(row.nextExpiry).toEqual({ date: "2027-02-28", minutes: 4320 });
  });

  it("누적·소진·차감 안 함은 소멸 없음", () => {
    const cumulative: BalanceTypeInfo = { id: 2, name: "대체휴가", deducts: true, balanceMode: "cumulative", sortOrder: 1 };
    const usedUp: BalanceTypeInfo = { id: 4, name: "시상휴가", deducts: true, balanceMode: "used_up", sortOrder: 2 };
    const official: BalanceTypeInfo = { id: 3, name: "공가", deducts: false, balanceMode: "yearly", sortOrder: 3 };
    const rows = computeBalances(2026, [cumulative, usedUp, official], [grant(2, "2026-01-01", 600), grant(4, "2026-01-01", 480)], [], [], { today: "2026-12-01" });
    expect(rows.map((r) => r.nextExpiry)).toEqual([null, null, null]);
  });
});
