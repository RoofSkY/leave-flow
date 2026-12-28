import type { Employee, LeaveTypeTarget } from "@leave-flow/shared";
import { useMemo, type ReactNode } from "react";
import { Button, Checkbox, ErrorText, Spinner } from "../ui/index.tsx";
import { useCategories, useDepartments, useEmployees } from "../../lib/queries.ts";
import "./form.css";

/**
 * 직원 필터 값과 거르기 (휴가원 목록·휴가원 작성·잔여 현황·시간외근무).
 * 소속·구분·직원은 고른 칸끼리 모두 맞아야(칸 안에서는 하나만): 직원은 고른 소속·구분 안에서 더 좁힘.
 * 아무것도 고르지 않으면 모두 보임. 소속·구분은 기록 당시가 아니라 직원의 지금 값.
 */
export type EmployeeFilterValue = LeaveTypeTarget;

export const NO_FILTER: EmployeeFilterValue = { departments: [], categories: [], employeeIds: [] };

const countOf = (f: EmployeeFilterValue) => f.departments.length + f.categories.length + f.employeeIds.length;

export function filterMatches(
  f: EmployeeFilterValue,
  employee: Pick<Employee, "id" | "department" | "category">,
): boolean {
  return (
    (f.departments.length === 0 || f.departments.includes(employee.department)) &&
    (f.categories.length === 0 || f.categories.includes(employee.category)) &&
    (f.employeeIds.length === 0 || f.employeeIds.includes(employee.id))
  );
}

/** 직원 번호로 거르기 (영구 삭제된 직원은 남은 소속·구분으로). 직원 정보를 불러오기 전에는 따로 고른 직원만 */
export function useEmployeeFilterMatch(f: EmployeeFilterValue): (employeeId: number) => boolean {
  const { data } = useEmployees(true, true);
  const byId = useMemo(() => new Map((data ?? []).map((e) => [e.id, e])), [data]);
  return (id) => {
    const e = byId.get(id);
    return e ? filterMatches(f, e) : countOf(f) === 0 || f.employeeIds.includes(id);
  };
}

/** 주소 쿼리(?dept=&cat=&emp=, 여러 번)에 담은 필터. 출력 화면에 갔다 돌아와도 유지되게 */
export function filterFromParams(params: URLSearchParams): EmployeeFilterValue {
  return {
    departments: params.getAll("dept"),
    categories: params.getAll("cat"),
    employeeIds: params
      .getAll("emp")
      .map(Number)
      .filter((n) => Number.isInteger(n) && n > 0),
  };
}

export function withFilterParams(params: URLSearchParams, f: EmployeeFilterValue): URLSearchParams {
  const next = new URLSearchParams(params);
  for (const key of ["dept", "cat", "emp"]) next.delete(key);
  for (const d of f.departments) next.append("dept", d);
  for (const c of f.categories) next.append("cat", c);
  for (const id of f.employeeIds) next.append("emp", String(id));
  return next;
}

const toggle = <T,>(list: readonly T[], value: T, on: boolean) =>
  on ? [...list.filter((v) => v !== value), value] : list.filter((v) => v !== value);

/** 소속·구분 체크 목록 (고른 값은 목록 순서로) */
const nameChecks = (names: readonly string[], selected: readonly string[], onPick: (next: string[]) => void) =>
  names.map((name) => (
    <Checkbox
      key={name}
      label={name}
      checked={selected.includes(name)}
      onChange={(on) => onPick(names.filter((n) => toggle(selected, name, on).includes(n)))}
    />
  ));

function FilterGroup({ label, empty, children }: { label: string; empty: string; children: ReactNode[] }) {
  return (
    <div className="emp-filter-group">
      <span className="field-label">{label}</span>
      {children.length ? <div className="emp-filter-checks">{children}</div> : <span className="field-hint">{empty}</span>}
    </div>
  );
}

/** 늘 펼쳐 둔 필터 (휴가원 작성). 소속·구분만: 직원은 바로 아래 버튼에서 고름 */
export function EmployeeFilterInline({
  value,
  onChange,
}: {
  value: EmployeeFilterValue;
  onChange: (value: EmployeeFilterValue) => void;
}) {
  const departmentsQ = useDepartments();
  const categoriesQ = useCategories();
  const error = departmentsQ.error ?? categoriesQ.error;
  if (error) return <ErrorText error={error} />;
  if (departmentsQ.isPending || categoriesQ.isPending) return <Spinner />;
  const departmentNames = (departmentsQ.data ?? []).map((d) => d.name);
  const categoryNames = (categoriesQ.data ?? []).map((c) => c.name);

  return (
    <div className="emp-filter-inline" role="group" aria-label="직원 필터">
      <div className="emp-filter-rows">
        <FilterGroup label="소속" empty="등록된 소속이 없습니다.">
          {nameChecks(departmentNames, value.departments, (departments) => onChange({ ...value, departments }))}
        </FilterGroup>
        <FilterGroup label="구분" empty="등록된 구분이 없습니다.">
          {nameChecks(categoryNames, value.categories, (categories) => onChange({ ...value, categories }))}
        </FilterGroup>
      </div>
      <Button size="sm" variant="ghost" disabled={countOf(value) === 0} onClick={() => onChange(NO_FILTER)}>
        모두 해제
      </Button>
    </div>
  );
}
