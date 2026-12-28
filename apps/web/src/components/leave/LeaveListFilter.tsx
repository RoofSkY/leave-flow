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

/** 신청 상태: 하나만 켜거나 다시 눌러 끔 (기본 "all" = 고르지 않음, 신청·취소 모두 보임) */
const STATUS_CHIPS: [Exclude<LeaveListStatus, "all">, string][] = [
  ["active", "신청"],
  ["cancelled", "취소"],
];

/** 출력 상태: 중복 선택 (고르지 않음 = 전체). 휴가원 목록·시간외근무 목록이 함께 씀 */
export type PrintFilter = "done" | "none" | "reprint";
export const PRINT_FILTERS: readonly PrintFilter[] = ["done", "none", "reprint"];
export const PRINT_OPTIONS: [PrintFilter, string][] = [
  ["done", "출력 완료"],
  ["none", "출력 안 함"],
  ["reprint", "재출력 필요"],
];

/**
 * 문서(휴가원·시간외근무 신청서)가 출력 상태 조건에 맞는지.
 * 재출력 필요 = 출력 뒤 수정됨 + 출력 뒤 휴가현황 바뀜(휴가원만 printChanged)
 */
export function printMatches(
  r: Pick<LeaveRequest, "status" | "lastPrintedAt" | "updatedAt"> & { printChanged?: boolean },
  filter: PrintFilter,
): boolean {
  const reprint = needsReprint(r) || !!r.printChanged;
  if (filter === "done") return !!r.lastPrintedAt && !reprint;
  if (filter === "none") return !r.lastPrintedAt;
  return reprint;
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
      remove: () => p.onStatusChange("all"),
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
              <Chip key={value} on={p.status === value} onClick={() => p.onStatusChange(p.status === value ? "all" : value)}>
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
