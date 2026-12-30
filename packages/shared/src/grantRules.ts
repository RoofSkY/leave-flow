// 부여 규칙: 입사일부터 센 근속 기간마다 언제 얼마를 부여할지 (휴가 종류마다 정함)
import { addMonths } from "./balance.ts";
import { yearOf } from "./time.ts";
import type { GrantCycle, GrantRule } from "./types.ts";

export const GRANT_CYCLE_LABEL: Record<GrantCycle, string> = {
  once: "한 번",
  monthly: "매월",
  hire_year: "매년 입사일",
  jan1: "매년 1월 1일",
};

/** 확인하고 부여할 때 오늘부터 이 날 수까지의 부여를 미리 보여 줌 (새해 부여를 연말에 할 수 있게) */
export const GRANT_AHEAD_DAYS = 31;

/** 근속 개월 수: 입사일부터 그 날까지 채운 달 (1월 31일 입사 → 2월 말일에 1개월) */
export function tenureMonths(hiredOn: string, date: string): number {
  const n = (yearOf(date) - yearOf(hiredOn)) * 12 + Number(date.slice(5, 7)) - Number(hiredOn.slice(5, 7));
  return addMonths(hiredOn, n) <= date ? n : n - 1;
}

/** "입사일", "근속 1개월 미만", "근속 11개월", "근속 3년 2개월" */
export function tenureLabel(hiredOn: string, date: string): string {
  if (date === hiredOn) return "입사일";
  const n = tenureMonths(hiredOn, date);
  if (n < 1) return "근속 1개월 미만";
  return `근속 ${[n >= 12 && `${Math.floor(n / 12)}년`, n % 12 > 0 && `${n % 12}개월`].filter(Boolean).join(" ")}`;
}

/**
 * 규칙대로면 [from, to] 사이에 할 부여 (날짜순). 규칙 한 줄은 다음 줄의 근속 전까지.
 * key: 몇 번째 부여인지 (입사일 기준은 근속 개월 "m12", 1월 1일 기준은 연도 "y2027").
 *   입사일을 며칠 고쳐도 같은 부여로 알아보게 날짜로 구별하지 않음
 */
export function ruleGrants(
  rules: readonly GrantRule[],
  hiredOn: string,
  from: string,
  to: string,
): { key: string; dueOn: string; rule: GrantRule }[] {
  const sorted = [...rules].sort((a, b) => a.fromMonths - b.fromMonths);
  return sorted.flatMap((rule, i) => {
    const endMonths = sorted[i + 1]?.fromMonths ?? Infinity;
    const found: { key: string; dueOn: string; rule: GrantRule }[] = [];
    if (rule.cycle === "jan1") {
      const start = addMonths(hiredOn, rule.fromMonths);
      const end = endMonths === Infinity ? null : addMonths(hiredOn, endMonths);
      for (let y = yearOf(start > from ? start : from); y <= yearOf(to); y++) {
        const dueOn = `${y}-01-01`;
        if (dueOn >= start && dueOn >= from && dueOn <= to && (end === null || dueOn < end)) {
          found.push({ key: `y${y}`, dueOn, rule });
        }
      }
      return found;
    }
    const step = rule.cycle === "monthly" ? 1 : rule.cycle === "hire_year" ? 12 : Infinity;
    for (let n = rule.fromMonths; n < endMonths; n += step) {
      const dueOn = addMonths(hiredOn, n);
      if (dueOn > to) break;
      if (dueOn >= from) found.push({ key: `m${n}`, dueOn, rule });
    }
    return found;
  });
}
