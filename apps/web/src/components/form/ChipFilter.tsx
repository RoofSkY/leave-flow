import { formatDotDate, isDateString, type LeaveType } from "@leave-flow/shared";
import type { ReactNode } from "react";
import type { SetURLSearchParams } from "react-router";
import { currentYear } from "../../lib/format.ts";
import { useCategories, useDepartments, useEmployees } from "../../lib/queries.ts";
import { DateInput } from "./index.tsx";
import { YearSelect } from "../admin-reports/YearSelect.tsx";
import { Button, ColorDot, ErrorText, Spinner } from "../ui/index.tsx";
import { CloseIcon, FilterIcon, ResetIcon } from "../ui/icons.tsx";
import type { EmployeeFilterValue } from "./EmployeeFilter.tsx";
import "./form.css";

/**
 * 칩 필터 (휴가원 목록·잔여 현황·시간외근무·부여 내역·기존 잔여량·사용 현황): [필터] 버튼으로 칩 패널을 열고 닫고,
 * 고른 조건은 패널 아래 칩 줄에 늘 보임 (✕ 하나씩, ↻ 모두 해제)
 */

export const toggle = <T,>(list: readonly T[], value: T) =>
  list.includes(value) ? list.filter((v) => v !== value) : [...list, value];
/** 고른 값은 목록 순서로 */
export const inOrder = <T,>(all: readonly T[], picked: readonly T[]) => all.filter((v) => picked.includes(v));

export function Chip({ on, onClick, children }: { on: boolean; onClick: () => void; children: ReactNode }) {
  return (
    <button type="button" className={`lf-chip${on ? " is-on" : ""}`} aria-pressed={on} onClick={onClick}>
      {children}
    </button>
  );
}

/** 한 줄: 제목 + 칩들 (없으면 안내) */
export function ChipRow({ label, empty, children }: { label: string; empty: string; children: ReactNode[] }) {
  return (
    <div className="lf-filter-row" role="group" aria-label={label}>
      <span className="lf-filter-label">{label}</span>
      {children.length ? <div className="lf-filter-chips">{children}</div> : <span className="field-hint">{empty}</span>}
    </div>
  );
}

/** 줄 묶음 (묶음 사이에 구분선) */
export function FilterSection({ children }: { children: ReactNode }) {
  return <div className="lf-filter-section">{children}</div>;
}

export function FilterButton({ count, open, onToggle }: { count: number; open: boolean; onToggle: () => void }) {
  return (
    <Button className={count > 0 ? "emp-filter-on" : undefined} aria-expanded={open} onClick={onToggle}>
      <FilterIcon />
      필터
      {count > 0 && <span className="emp-filter-count">{count}</span>}
    </Button>
  );
}

export function FilterPanel({ open, hint, children }: { open: boolean; hint?: string; children: ReactNode }) {
  if (!open) return null;
  return (
    <div className="lf-filter-panel no-print" role="region" aria-label="필터">
      {children}
      {hint && <p className="emp-filter-hint lf-filter-hint">{hint}</p>}
    </div>
  );
}

export interface PickedChip {
  key: string;
  label: string;
  remove: () => void;
}

/** 고른 조건 칩 줄: [↻] [이름 ✕] … (고른 게 없으면 숨김) */
export function PickedChips({ items, onResetAll }: { items: readonly PickedChip[]; onResetAll: () => void }) {
  if (items.length === 0) return null;
  return (
    <div className="lf-filter-picked no-print" role="group" aria-label="고른 조건">
      <button type="button" className="lf-filter-reset" title="모두 해제" aria-label="모두 해제" onClick={onResetAll}>
        <ResetIcon />
      </button>
      {items.map((c) => (
        <span key={c.key} className="lf-chip is-picked">
          {c.label}
          <button type="button" className="lf-chip-x" aria-label={`${c.label} 해제`} onClick={c.remove}>
            <CloseIcon />
          </button>
        </span>
      ))}
    </div>
  );
}

/**
 * 조회 기간 (주소 ?from=&to=, 기본은 올해 전체 → 기본값이면 주소에서 뺌). 기간 줄과, 기본값이 아니면 고른 조건 칩.
 * 시작일이 종료일보다 늦어지면 다른 쪽도 같은 날로
 */
export function usePeriodParams(params: URLSearchParams, setParams: SetURLSearchParams) {
  const thisYear = currentYear();
  const defaultFrom = `${thisYear}-01-01`;
  const defaultTo = `${thisYear}-12-31`;
  const dateParam = (value: string | null, fallback: string) => (value && isDateString(value) ? value : fallback);
  const from = dateParam(params.get("from"), defaultFrom);
  const to = dateParam(params.get("to"), defaultTo);
  const changed = from !== defaultFrom || to !== defaultTo;

  const setPeriod = (nextFrom: string, nextTo: string) =>
    setParams(
      (prev) => {
        const next = new URLSearchParams(prev);
        if (nextFrom === defaultFrom) next.delete("from");
        else next.set("from", nextFrom);
        if (nextTo === defaultTo) next.delete("to");
        else next.set("to", nextTo);
        return next;
      },
      { replace: true },
    );
  const changeFrom = (v: string) => {
    const f = isDateString(v) ? v : defaultFrom;
    setPeriod(f, f > to ? f : to);
  };
  const changeTo = (v: string) => {
    const t = isDateString(v) ? v : defaultTo;
    setPeriod(t < from ? t : from, t);
  };
  const reset = () => setPeriod(defaultFrom, defaultTo);

  const row = (
    <div className="lf-filter-row" role="group" aria-label="기간">
      <span className="lf-filter-label">기간</span>
      <div className="lf-filter-range">
        <DateInput value={from} onChange={changeFrom} ariaLabel="시작일" />
        <span className="muted">~</span>
        <DateInput value={to} min={from} onChange={changeTo} ariaLabel="종료일" />
      </div>
    </div>
  );
  const picked: PickedChip[] = changed
    ? [{ key: "period", label: `${formatDotDate(from)} ~ ${formatDotDate(to)}`, remove: reset }]
    : [];

  return { from, to, setPeriod, row, picked };
}

/** 연도 기간 줄(직접 입력)과, 올해가 아니면 고른 조건 칩 (사용 현황·잔여 현황) */
export function useYearFilter(year: number, setYear: (year: number) => void) {
  const reset = () => setYear(currentYear());
  const row = (
    <div className="lf-filter-row" role="group" aria-label="기간">
      <span className="lf-filter-label">기간</span>
      <YearSelect value={year} onChange={setYear} />
    </div>
  );
  const picked: PickedChip[] = year !== currentYear() ? [{ key: "year", label: `${year}년`, remove: reset }] : [];
  return { row, picked, reset };
}

/** 휴가 종류 칩 줄(중복 선택, 관리 이름)과 고른 조건 칩. 지난 기록도 거를 수 있게 비활성 종류도 넘겨받아 표시 */
export function useLeaveTypeChips(
  leaveTypes: readonly LeaveType[],
  ids: readonly number[],
  onChange: (ids: number[]) => void,
) {
  const allIds = leaveTypes.map((t) => t.id);
  const picked: PickedChip[] = ids.map((id) => ({
    key: `t:${id}`,
    label: leaveTypes.find((t) => t.id === id)?.name ?? `종류 ${id}`,
    remove: () => onChange(ids.filter((v) => v !== id)),
  }));
  const row = (
    <ChipRow label="휴가 종류" empty="등록된 휴가 종류가 없습니다.">
      {leaveTypes.map((t) => (
        <Chip key={t.id} on={ids.includes(t.id)} onClick={() => onChange(inOrder(allIds, toggle(ids, t.id)))}>
          {t.name}
          {!t.active && <span className="faint">비활성</span>}
        </Chip>
      ))}
    </ChipRow>
  );
  return { row, picked };
}

/**
 * 소속·구분·직원 칩 줄과 고른 조건 칩. 거르는 방식은 EmployeeFilter 와 같음
 * (소속·구분은 고른 칸끼리 모두 맞아야, 칸 안에서는 하나만 / 따로 고른 직원은 더함)
 */
export function useEmployeeChips(f: EmployeeFilterValue, onChange: (value: EmployeeFilterValue) => void) {
  const departmentsQ = useDepartments();
  const categoriesQ = useCategories();
  // 지난 기록도 거를 수 있게 비활성 직원까지 (영구 삭제된 직원은 고를 수 없음)
  const employeesQ = useEmployees(true);
  const departments = (departmentsQ.data ?? []).map((d) => d.name);
  const categories = (categoriesQ.data ?? []).map((c) => c.name);
  const employees = employeesQ.data ?? [];

  const picked: PickedChip[] = [
    ...f.departments.map((d) => ({
      key: `d:${d}`,
      label: d,
      remove: () => onChange({ ...f, departments: f.departments.filter((v) => v !== d) }),
    })),
    ...f.categories.map((c) => ({
      key: `c:${c}`,
      label: c,
      remove: () => onChange({ ...f, categories: f.categories.filter((v) => v !== c) }),
    })),
    ...f.employeeIds.map((id) => ({
      key: `e:${id}`,
      label: employees.find((e) => e.id === id)?.name ?? `직원 ${id}`,
      remove: () => onChange({ ...f, employeeIds: f.employeeIds.filter((v) => v !== id) }),
    })),
  ];

  const error = departmentsQ.error ?? categoriesQ.error ?? employeesQ.error;
  const rows = error ? (
    <ErrorText error={error} />
  ) : departmentsQ.isPending || categoriesQ.isPending || employeesQ.isPending ? (
    <Spinner />
  ) : (
    <>
      <ChipRow label="소속" empty="등록된 소속이 없습니다.">
        {departments.map((d) => (
          <Chip
            key={d}
            on={f.departments.includes(d)}
            onClick={() => onChange({ ...f, departments: inOrder(departments, toggle(f.departments, d)) })}
          >
            {d}
          </Chip>
        ))}
      </ChipRow>
      <ChipRow label="구분" empty="등록된 구분이 없습니다.">
        {categories.map((c) => (
          <Chip
            key={c}
            on={f.categories.includes(c)}
            onClick={() => onChange({ ...f, categories: inOrder(categories, toggle(f.categories, c)) })}
          >
            {c}
          </Chip>
        ))}
      </ChipRow>
      <ChipRow label="직원" empty="등록된 직원이 없습니다.">
        {employees.map((e) => (
          <Chip key={e.id} on={f.employeeIds.includes(e.id)} onClick={() => onChange({ ...f, employeeIds: toggle(f.employeeIds, e.id) })}>
            <ColorDot color={e.color} />
            {e.name}
            {!e.active && <span className="faint">비활성</span>}
          </Chip>
        ))}
      </ChipRow>
    </>
  );

  return { rows, picked };
}
