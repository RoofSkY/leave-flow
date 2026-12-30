import { needsReprint, type LeaveRequest, type LeaveType } from "@leave-flow/shared";
import type { ReactNode } from "react";
import {
  Chip,
  ChipRow,
  FilterPanel,
  FilterSection,
  PickedChips,
  inOrder,
  toggle,
  useEmployeeChips,
  useLeaveTypeChips,
  type PickedChip,
} from "../form/ChipFilter.tsx";
import type { EmployeeFilterValue } from "../form/EmployeeFilter.tsx";
import type { LeaveListStatus } from "./leaveQueries.ts";

/** 취소된 휴가원: 하나만 켜거나 다시 눌러 끔 (기본 "active" = 고르지 않음, 취소된 것은 숨김) */
const STATUS_CHIPS: [Exclude<LeaveListStatus, "active">, string][] = [
  ["all", "취소된 것 포함"],
  ["cancelled", "취소된 것만"],
];

/** 출력 상태: 중복 선택 (고르지 않음 = 전체). 휴가원 목록·시간외근무 목록이 함께 씀 (시간외근무는 휴가현황 바뀜 없음) */
export type PrintFilter = "done" | "none" | "edited" | "changed";
export const PRINT_FILTERS: readonly PrintFilter[] = ["done", "none", "edited", "changed"];
export const PRINT_OPTIONS: [PrintFilter, string][] = [
  ["done", "출력 완료"],
  ["none", "출력 안 함"],
  ["edited", "출력 후 수정됨"],
  ["changed", "출력 후 휴가현황 바뀜"],
];

/**
 * 주소의 출력 상태(?print=, 여러 번) 중 allowed 에 있는 것 (allowed 순서).
 * 예전 값 reprint(재출력 필요 = 두 경우 모두)는 수정됨·휴가현황 바뀜을 모두 고른 것으로 (계정마다 기억한 필터)
 */
export function printFiltersFromParams(params: URLSearchParams, allowed: readonly PrintFilter[]): PrintFilter[] {
  const values = params.getAll("print");
  const picked = new Set(values.includes("reprint") ? [...values, "edited", "changed"] : values);
  return allowed.filter((f) => picked.has(f));
}

/**
 * 문서(휴가원·시간외근무 신청서)가 출력 상태 조건에 맞는지. 목록의 표시(ReprintBadge)와 같게 나눔:
 * 출력 후 수정됨 = 출력 뒤 이 문서를 고침, 출력 후 휴가현황 바뀜 = 그 밖의 까닭으로 양식 숫자만 바뀜 (휴가원만 printChanged)
 */
export function printMatches(
  r: Pick<LeaveRequest, "status" | "lastPrintedAt" | "noticeClearedAt" | "updatedAt"> & { printChanged?: boolean },
  filter: PrintFilter,
): boolean {
  const edited = needsReprint(r);
  const changed = !edited && !!r.printChanged;
  if (filter === "done") return !!r.lastPrintedAt && !edited && !changed;
  if (filter === "none") return !r.lastPrintedAt;
  return filter === "edited" ? edited : changed;
}

interface LeaveListFilterProps {
  open: boolean;
  employee: EmployeeFilterValue;
  onEmployeeChange: (value: EmployeeFilterValue) => void;
  leaveTypes: readonly LeaveType[];
  typeIds: readonly number[];
  onTypeIdsChange: (ids: number[]) => void;
  status: LeaveListStatus;
  onStatusChange: (status: LeaveListStatus) => void;
  printFilters: readonly PrintFilter[];
  onPrintFiltersChange: (filters: PrintFilter[]) => void;
  /** 조회 기간 줄과 칩 (usePeriodParams) */
  period: { row: ReactNode; picked: PickedChip[] };
  onResetAll: () => void;
}

/** 휴가원 목록 필터: 칩 패널(필터 버튼으로 열고 닫음) + 고른 조건 칩 줄(늘 보임) */
export function LeaveListFilter(p: LeaveListFilterProps) {
  const employee = useEmployeeChips(p.employee, p.onEmployeeChange);
  const types = useLeaveTypeChips(p.leaveTypes, p.typeIds, p.onTypeIdsChange, employee.selected);

  // 고른 조건 칩: 소속 → 구분 → 직원 → 휴가 종류 → 신청 상태 → 출력 상태 → 기간
  const picked: PickedChip[] = [
    ...employee.picked,
    ...types.picked,
    ...STATUS_CHIPS.filter(([v]) => v === p.status).map(([, label]) => ({
      key: "status",
      label,
      remove: () => p.onStatusChange("active"),
    })),
    ...PRINT_OPTIONS.filter(([v]) => p.printFilters.includes(v)).map(([v, label]) => ({
      key: `p:${v}`,
      label,
      remove: () => p.onPrintFiltersChange(p.printFilters.filter((x) => x !== v)),
    })),
    ...p.period.picked,
  ];

  return (
    <>
      <FilterPanel open={p.open}>
        <FilterSection>{employee.rows}</FilterSection>
        <FilterSection>
          {types.row}
          <ChipRow label="신청 상태" empty="">
            {STATUS_CHIPS.map(([value, label]) => (
              <Chip key={value} on={p.status === value} onClick={() => p.onStatusChange(p.status === value ? "active" : value)}>
                {label}
              </Chip>
            ))}
          </ChipRow>
          <ChipRow label="출력 상태" empty="">
            {PRINT_OPTIONS.map(([value, label]) => (
              <Chip
                key={value}
                on={p.printFilters.includes(value)}
                onClick={() => p.onPrintFiltersChange(inOrder(PRINT_FILTERS, toggle(p.printFilters, value)))}
              >
                {label}
              </Chip>
            ))}
          </ChipRow>
        </FilterSection>
        <FilterSection>{p.period.row}</FilterSection>
      </FilterPanel>
      <PickedChips items={picked} onResetAll={p.onResetAll} />
    </>
  );
}
