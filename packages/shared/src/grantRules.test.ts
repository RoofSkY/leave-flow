import { describe, expect, it } from "vitest";
import { ruleGrants, tenureLabel, tenureMonths } from "./grantRules.ts";
import type { GrantCycle, GrantRule } from "./types.ts";

const rule = (fromMonths: number, cycle: GrantCycle, days: number): GrantRule => ({ fromMonths, cycle, days, hours: 0, minutes: 0 });
const dates = (rules: GrantRule[], hiredOn: string, from: string, to: string) =>
  ruleGrants(rules, hiredOn, from, to).map((g) => [g.dueOn, g.rule.days]);

describe("근속", () => {
  it("입사일과 같은 날이 되어야 한 달·한 해를 채움, 없는 날은 말일", () => {
    expect(tenureMonths("2023-11-02", "2027-01-01")).toBe(37);
    expect(tenureMonths("2023-11-02", "2027-01-02")).toBe(38);
    expect(tenureMonths("2026-01-31", "2026-02-27")).toBe(0);
    expect(tenureMonths("2026-01-31", "2026-02-28")).toBe(1);
  });

  it("표시", () => {
    expect(tenureLabel("2026-03-02", "2026-03-02")).toBe("입사일");
    expect(tenureLabel("2026-03-02", "2026-04-01")).toBe("근속 1개월 미만");
    expect(tenureLabel("2026-03-02", "2027-02-02")).toBe("근속 11개월");
    expect(tenureLabel("2023-11-02", "2027-01-01")).toBe("근속 3년 1개월");
    expect(tenureLabel("2024-01-01", "2027-01-01")).toBe("근속 3년");
  });
});

describe("규칙에 따른 부여", () => {
  /** 1년 미만 매월 1일, 1년부터 매년 1월 1일 15일, 3년부터 16일 */
  const annual = [rule(1, "monthly", 1), rule(12, "jan1", 15), rule(36, "jan1", 16)];

  it("1년 미만은 매월 11번, 1년부터는 1월 1일마다", () => {
    const got = dates(annual, "2025-12-01", "2025-12-01", "2029-12-31");
    expect(got.slice(0, 2)).toEqual([["2026-01-01", 1], ["2026-02-01", 1]]);
    expect(got.filter(([, days]) => days === 1)).toHaveLength(11);
    expect(got.slice(11)).toEqual([["2027-01-01", 15], ["2028-01-01", 15], ["2029-01-01", 16]]);
  });

  it("1월 1일에 근속을 막 채우면 그 줄의 양 (전날이면 앞 줄)", () => {
    expect(dates(annual, "2024-01-01", "2027-01-01", "2027-01-01")).toEqual([["2027-01-01", 16]]);
    expect(dates(annual, "2024-01-02", "2027-01-01", "2027-01-01")).toEqual([["2027-01-01", 15]]);
  });

  it("매년 입사일, 한 번, 줄 순서가 섞여도 같음", () => {
    const rules = [rule(36, "hire_year", 16), rule(12, "hire_year", 15), rule(0, "once", 11)];
    expect(dates(rules, "2024-02-29", "2024-01-01", "2028-12-31")).toEqual([
      ["2024-02-29", 11],
      ["2025-02-28", 15],
      ["2026-02-28", 15],
      ["2027-02-28", 16],
      ["2028-02-29", 16],
    ]);
  });

  it("기간 밖은 빼고, key 는 입사일을 며칠 고쳐도 그대로", () => {
    const rules = [rule(12, "hire_year", 15)];
    expect(ruleGrants(rules, "2023-03-01", "2026-03-02", "2027-02-28")).toEqual([]);
    const keys = (hiredOn: string) => ruleGrants(rules, hiredOn, "2026-01-01", "2026-12-31").map((g) => g.key);
    expect(keys("2023-03-01")).toEqual(["m36"]);
    expect(keys("2023-03-05")).toEqual(["m36"]);
    expect(ruleGrants([rule(12, "jan1", 15)], "2023-03-01", "2026-01-01", "2026-12-31").map((g) => g.key)).toEqual(["y2026"]);
  });
});
