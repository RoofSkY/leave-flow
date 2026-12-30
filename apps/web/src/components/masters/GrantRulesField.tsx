import {
  GRANT_CYCLE_LABEL,
  addMonths,
  dayMinutesOf,
  formatDotDate,
  formatLeaveMinutes,
  localToday,
  ruleGrants,
  tenureLabel,
  type Employee,
  type GrantCycle,
  type GrantRule,
} from "@leave-flow/shared";
import { useGrantRules } from "../../lib/queries.ts";
import { DateInput } from "../form/index.tsx";
import { Button, Callout, Field, Select } from "../ui/index.tsx";
import { AmountBox, DayHourInput, dayHourToMinutes, type DayHourValue } from "./inputs.tsx";
import "./masters.css";

/** 입력 중인 규칙 한 줄 (빈칸 허용) */
export interface RuleRow {
  key: number;
  years: number | "";
  months: number | "";
  cycle: GrantCycle;
  amount: DayHourValue;
}

const CYCLES = Object.keys(GRANT_CYCLE_LABEL) as GrantCycle[];
const EMPTY_AMOUNT: DayHourValue = { days: "", hours: "", minutes: "" };
const MAX_RULES = 30;
let nextKey = 1;

const fromMonthsOf = (r: RuleRow) => (r.years || 0) * 12 + (r.months || 0);
const makeRow = (fromMonths: number, cycle: GrantCycle, amount: DayHourValue): RuleRow => ({
  key: nextKey++,
  years: Math.floor(fromMonths / 12),
  months: fromMonths % 12,
  cycle,
  amount,
});

export const ruleRows = (rules: readonly GrantRule[]): RuleRow[] =>
  rules.map(({ fromMonths, cycle, days, hours, minutes }) => makeRow(fromMonths, cycle, { days, hours, minutes }));

/** 저장할 값 (빈칸은 0, 근속을 비운 줄은 NaN → 입력 검사에서 걸림) */
export const rowToRule = (r: RuleRow): GrantRule => ({
  fromMonths: r.years === "" && r.months === "" ? NaN : fromMonthsOf(r),
  cycle: r.cycle,
  days: r.amount.days || 0,
  hours: r.amount.hours || 0,
  minutes: r.amount.minutes || 0,
});

/** 새 줄: 앞의 두 줄이 같은 주기면 근속 간격과 늘어나는 일수를 이어서 채움 (1년 15일 · 3년 16일 → 5년 17일) */
function followingRow(rows: readonly RuleRow[]): RuleRow {
  const last = rows.at(-1);
  if (!last) return makeRow(12, "jan1", EMPTY_AMOUNT);
  const prev = rows.at(-2);
  const from = fromMonthsOf(last);
  const step = prev ? from - fromMonthsOf(prev) : 0;
  if (prev && step > 0 && prev.cycle === last.cycle) {
    const days = 2 * (last.amount.days || 0) - (prev.amount.days || 0);
    return makeRow(from + step, last.cycle, days > 0 ? { ...last.amount, days } : EMPTY_AMOUNT);
  }
  const yearly = last.cycle === "hire_year" || last.cycle === "jan1";
  return makeRow(from < 12 ? 12 : from + 12, yearly ? last.cycle : "jan1", EMPTY_AMOUNT);
}

/** 휴가 종류의 부여 규칙: 근속 기간마다 한 줄 + 적용 시작일 + 직원별 다음 부여 미리보기 */
export function GrantRulesField({
  rows,
  from,
  onChange,
  onFromChange,
  rowErrors,
  error,
  fromError,
  employees,
}: {
  rows: readonly RuleRow[];
  /** 적용 시작일 (없으면 "") */
  from: string;
  onChange: (rows: RuleRow[]) => void;
  onFromChange: (date: string) => void;
  /** 줄 key → 그 줄의 오류 */
  rowErrors: Partial<Record<number, string>>;
  error?: string;
  fromError?: string;
  /** 이 종류가 적용되는 활성 직원 */
  employees: readonly Employee[];
}) {
  const auto = useGrantRules().data?.auto ?? false;
  const today = localToday();
  const patch = (key: number, p: Partial<RuleRow>) => onChange(rows.map((r) => (r.key === key ? { ...r, ...p } : r)));

  return (
    <div className="stack" style={{ gap: 8 }}>
      <span className="field-label">부여 규칙</span>
      <span className="field-hint">
        직원의 입사일부터 센 근속 기간마다 부여할 양을 정합니다. 한 줄은 다음 줄의 근속이 되기 전까지 적용되고, 1일은 그
        직원의 하루 근무시간입니다. 규칙이 없으면 지금처럼 부여 내역에서 직접 넣습니다.
      </span>
      {rows.length > 0 && (
        <ul className="rule-list">
          {rows.map((r, i) => (
            <li key={r.key} className="rule-row">
              <div className="amount-input">
                <span className="muted">근속</span>
                <AmountBox
                  value={r.years}
                  max={50}
                  unit="년"
                  label={`${i + 1}번째 줄 근속 (년)`}
                  invalid={!!rowErrors[r.key]}
                  onChange={(years) => patch(r.key, { years })}
                />
                <AmountBox
                  value={r.months}
                  max={11}
                  unit="개월부터"
                  label={`${i + 1}번째 줄 근속 (개월)`}
                  invalid={!!rowErrors[r.key]}
                  onChange={(months) => patch(r.key, { months })}
                />
              </div>
              <Button
                variant="ghost"
                size="sm"
                icon
                title="줄 삭제"
                aria-label={`${i + 1}번째 줄 삭제`}
                onClick={() => onChange(rows.filter((x) => x.key !== r.key))}
              >
                ✕
              </Button>
              <div className="amount-input rule-row-amount">
                <Select
                  value={r.cycle}
                  aria-label={`${i + 1}번째 줄 주기`}
                  onChange={(e) => patch(r.key, { cycle: e.target.value as GrantCycle })}
                >
                  {CYCLES.map((c) => (
                    <option key={c} value={c}>
                      {GRANT_CYCLE_LABEL[c]}
                    </option>
                  ))}
                </Select>
                <DayHourInput value={r.amount} invalid={!!rowErrors[r.key]} onChange={(amount) => patch(r.key, { amount })} />
              </div>
              {rowErrors[r.key] && <span className="field-error">{rowErrors[r.key]}</span>}
            </li>
          ))}
        </ul>
      )}
      {error && <span className="field-error">{error}</span>}
      <div>
        <Button
          size="sm"
          disabled={rows.length >= MAX_RULES}
          onClick={() => {
            if (rows.length === 0 && !from) onFromChange(today);
            onChange([...rows, followingRow(rows)]);
          }}
        >
          + 규칙 추가
        </Button>
      </div>
      {rows.length > 0 && (
        <>
          <Field
            label="적용 시작일"
            required
            hint="부여일이 이 날부터인 것만 규칙으로 부여합니다. 이미 직접 부여한 기간이 다시 부여되지 않게 정하세요."
            error={fromError}
          >
            <DateInput value={from} invalid={!!fromError} onChange={onFromChange} />
          </Field>
          {auto && from !== "" && from <= today && (
            <Callout tone="warning">
              부여 방식이 &lsquo;자동으로 부여&rsquo;라서, 적용 시작일부터 오늘까지 아직 하지 않은 부여는 저장하면 바로
              들어갑니다.
            </Callout>
          )}
          <NextGrants rows={rows} from={from} employees={employees} />
        </>
      )}
    </div>
  );
}

/** 입력한 규칙대로면 직원마다 언제 얼마를 부여하는지 (오늘 또는 적용 시작일부터 첫 부여) */
function NextGrants({ rows, from, employees }: { rows: readonly RuleRow[]; from: string; employees: readonly Employee[] }) {
  const today = localToday();
  const start = from > today ? from : today;
  const rules = rows.filter((r) => r.years !== "" || r.months !== "").map(rowToRule);
  const unknown = employees.filter((e) => e.hiredOn === null);
  const known = employees.flatMap((e) => (e.hiredOn === null ? [] : [{ employee: e, hiredOn: e.hiredOn }]));
  return (
    <div className="stack" style={{ gap: 4 }}>
      {known.length > 0 && (
        <>
          <span className="field-label">이 규칙대로면 다음 부여</span>
          <ul className="rule-next">
            {known.map(({ employee: e, hiredOn }) => {
              // 아직 근속이 모자란 직원도 보이게 2년 뒤까지
              const next = ruleGrants(rules, hiredOn, start, addMonths(start, 24))[0];
              return (
                <li key={e.id}>
                  <span>{e.name}</span>
                  {next ? (
                    <span className="num">
                      {formatDotDate(next.dueOn)}{" "}
                      <strong>{formatLeaveMinutes(dayHourToMinutes(next.rule, dayMinutesOf(e)), dayMinutesOf(e))}</strong>{" "}
                      <span className="muted">({tenureLabel(hiredOn, next.dueOn)})</span>
                    </span>
                  ) : (
                    <span className="muted">2년 안에 없음</span>
                  )}
                </li>
              );
            })}
          </ul>
        </>
      )}
      {unknown.length > 0 && (
        <span className="field-hint">
          입사일이 없어 규칙으로 부여하지 않는 직원 <strong>{unknown.length}명</strong> (
          {unknown.map((e) => e.name).join(", ")}). 관리 &gt; 직원에서 입사일을 넣으세요.
        </span>
      )}
    </div>
  );
}
