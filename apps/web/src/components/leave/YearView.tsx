import { WEEKDAY_LABELS, addDays, type HolidayKind } from "@leave-flow/shared";
import { useEffect, useRef } from "react";
import { localToday } from "../../lib/format.ts";
import { monthGridStart } from "../form/DatePicker.tsx";

/** 연도 보기 한 날의 휴가: 마우스를 올리면 보이는 줄, 모두 취소된 휴가인지 */
export interface YearLeaveDay {
  lines: string[];
  cancelledOnly: boolean;
}

/**
 * 연도 보기: 열두 달을 한 화면에 (달마다 6주). 그 달이 아닌 날은 흐리게만 (누를 수 없음).
 * 휴가가 있는 날은 숫자 아래 점. 날짜·달 이름을 누르면 그 달 월 보기로
 */
export function YearView({
  year,
  month,
  reveal,
  holidays,
  leaves,
  pickClass,
  onPickDate,
  onPickMonth,
}: {
  year: number;
  /** 보던 달 "YYYY-MM" */
  month: string;
  /** 바뀌면 보던 달이 보이게 스크롤 (오늘·고른 날짜로 옮길 때. ∧∨ 로 해만 넘길 때는 그대로) */
  reveal: number;
  holidays: ReadonlyMap<string, { name: string; kind: HolidayKind }[]>;
  leaves: ReadonlyMap<string, YearLeaveDay>;
  /** 축소판·날짜로 이동에서 고른 칸 강조 */
  pickClass: (date: string) => string | null;
  onPickDate: (date: string) => void;
  /** "YYYY-MM" */
  onPickMonth: (month: string) => void;
}) {
  const today = localToday();
  const months = Array.from({ length: 12 }, (_, i) => `${year}-${String(i + 1).padStart(2, "0")}`);
  const rootRef = useRef<HTMLDivElement>(null);

  // 처음 열 때와 reveal 이 바뀔 때 보던 달이 화면 안에 오게 (달력이 낮으면 연도 보기 안에서 스크롤됨)
  useEffect(() => {
    rootRef.current?.querySelector(`[data-month="${month}"]`)?.scrollIntoView({ block: "nearest" });
  }, [reveal]);

  return (
    <div className="lf-year" ref={rootRef}>
      <div className="lf-year-grid">
        {months.map((ym) => {
          const m = Number(ym.slice(5, 7));
          const start = monthGridStart(ym);
          return (
            <section key={ym} className="lf-ymonth" data-month={ym} aria-label={`${year}년 ${m}월`}>
              <button type="button" className="lf-ymonth-title" title={`${m}월 보기`} onClick={() => onPickMonth(ym)}>
                {m}월
              </button>
              <div className="lf-ymonth-grid">
                {WEEKDAY_LABELS.map((w, i) => (
                  <span key={w} className={["lf-ydow", i === 0 && "is-sun", i === 6 && "is-sat"].filter(Boolean).join(" ")}>
                    {w}
                  </span>
                ))}
                {Array.from({ length: 42 }, (_, i) => {
                  const d = addDays(start, i);
                  const n = Number(d.slice(8, 10));
                  if (d.slice(0, 7) !== ym) {
                    return (
                      <span key={d} className="lf-yday is-other" aria-hidden>
                        {n}
                      </span>
                    );
                  }
                  const hol = holidays.get(d);
                  const holName = hol?.map((h) => h.name).join(", ");
                  const leave = leaves.get(d);
                  const head = `${m}월 ${n}일${holName ? ` ${holName}` : ""}`;
                  return (
                    <button
                      key={d}
                      type="button"
                      className={[
                        "lf-yday",
                        i % 7 === 0 && "is-sun",
                        i % 7 === 6 && "is-sat",
                        hol?.some((h) => h.kind === "public") ? "is-holiday" : hol?.length && "is-closed",
                        d === today && "is-today",
                        pickClass(d),
                      ]
                        .filter(Boolean)
                        .join(" ")}
                      title={holName || leave ? [head, ...(leave?.lines ?? [])].join("\n") : undefined}
                      aria-label={`${head}${leave ? `, 휴가 ${leave.lines.length}건` : ""}`}
                      onClick={() => onPickDate(d)}
                    >
                      {n}
                      {leave && <span className={["lf-yday-dot", leave.cancelledOnly && "is-cancelled"].filter(Boolean).join(" ")} />}
                    </button>
                  );
                })}
              </div>
            </section>
          );
        })}
      </div>
    </div>
  );
}
