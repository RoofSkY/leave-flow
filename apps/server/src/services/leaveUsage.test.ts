import { describe, expect, it } from "vitest";
import { withManualMinutes } from "./leaveUsage.ts";

describe("withManualMinutes (직접 입력한 사용 시간의 날짜별 배분)", () => {
  const usage = {
    minutes: 1200,
    byYear: { "2026": 1200 },
    byDate: [
      { date: "2026-10-05", minutes: 480 },
      { date: "2026-10-06", minutes: 480 },
      { date: "2026-10-07", minutes: 240 },
    ],
  };

  it("계산값 비율로 나누되 날짜별 몫은 10분 단위, 합은 직접 입력한 값", () => {
    expect(withManualMinutes(usage, 590, "2026-10-05")).toEqual({
      minutes: 590,
      byYear: { "2026": 590 },
      byDate: [
        { date: "2026-10-05", minutes: 240 },
        { date: "2026-10-06", minutes: 230 },
        { date: "2026-10-07", minutes: 120 },
      ],
    });
  });

  it("몫이 0인 날은 빠짐", () => {
    expect(withManualMinutes(usage, 10, "2026-10-05").byDate).toEqual([{ date: "2026-10-06", minutes: 10 }]);
  });
});
