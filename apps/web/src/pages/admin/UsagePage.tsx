import { useState } from "react";
import { Link } from "react-router";
import { useQuery } from "@tanstack/react-query";
import {
  balanceScopeText,
  dayMinutesOf,
  formatDotDate,
  formatLeaveMinutes,
  localToday,
  type BalanceRow,
  type LeaveType,
  type UsageReport,
} from "@leave-flow/shared";
import {
  ReportActions,
  ReportGroup,
  ReportPrintHeader,
  useDepartmentGroups,
  type UsageRow,
} from "../../components/admin-reports/ReportExport.tsx";
import {
  FilterButton,
  FilterPanel,
  FilterSection,
  PickedChips,
  useEmployeeChips,
  useLeaveTypeChips,
  useYearFilter,
} from "../../components/form/ChipFilter.tsx";
import { NO_FILTER, useEmployeeFilterMatch } from "../../components/form/EmployeeFilter.tsx";
import { Badge, ColorDot, EmptyState, ErrorText, PageHeader, Spinner } from "../../components/ui/index.tsx";
import { api, qs } from "../../lib/api.ts";
import { currentYear } from "../../lib/format.ts";
import { qk } from "../../lib/queries.ts";
import { useSaveFilter, useSavedFilter } from "../../lib/savedFilters.ts";

/** 1일 = 그 직원의 하루 근무시간 */
function Amount({ minutes, dayMinutes, negative }: { minutes: number; dayMinutes: number; negative?: boolean }) {
  const cls = negative && minutes < 0 ? "usage-negative" : minutes === 0 ? "faint" : undefined;
  return <span className={cls}>{formatLeaveMinutes(minutes, dayMinutes)}</span>;
}

function typeMeta(t: LeaveType, year: number): string {
  return t.deducts ? balanceScopeText(t, year, localToday()) : "차감 안 함";
}

/** 한 칸 묶음의 부여·사용·잔여(분). 기록이 없으면 0 */
function amountsOf(b: BalanceRow | undefined) {
  const granted = b?.grantedMinutes ?? 0;
  const used = b?.usedMinutes ?? 0;
  return { granted, used, remaining: b?.remainingMinutes ?? granted - used };
}

/** 한 소속의 표: 그 직원들에게 있는 종류만. 부여·사용이 모두 없는 종류는 흐린 "-" 한 칸 */
function UsageTable({ rows, types, year }: { rows: UsageRow[]; types: LeaveType[]; year: number }) {
  return (
    <div className="table-wrap">
      <table className="table usage-table">
        <thead>
          <tr>
            <th rowSpan={2} className="usage-sticky">
              직원
            </th>
            {types.map((t) => (
              <th key={t.id} colSpan={t.deducts ? 3 : 1} className="usage-group">
                <div>{t.name}</div>
                <div className="usage-type-meta">{typeMeta(t, year)}</div>
              </th>
            ))}
          </tr>
          <tr>
            {types.map((t) =>
              t.deducts ? (
                [
                  <th key={`${t.id}-g`} className="num usage-group-start">
                    부여
                  </th>,
                  <th key={`${t.id}-u`} className="num">
                    사용
                  </th>,
                  <th key={`${t.id}-r`} className="num">
                    잔여
                  </th>,
                ]
              ) : (
                <th key={`${t.id}-u`} className="num usage-group-start">
                  사용
                </th>
              ),
            )}
          </tr>
        </thead>
        <tbody>
          {rows.map(({ employee, balances }) => {
            const byType = new Map<number, BalanceRow>(balances.map((b) => [b.leaveTypeId, b]));
            return (
              <tr key={employee.id} className={employee.active ? undefined : "inactive"}>
                <td className="usage-sticky">
                  {/* 소속은 표 제목에 있음 */}
                  <div className="usage-employee">
                    <ColorDot color={employee.color} />
                    <span className="nowrap">{employee.name}</span>
                    {!employee.active && <Badge>비활성</Badge>}
                  </div>
                </td>
                {types.map((t) => {
                  const { granted, used, remaining } = amountsOf(byType.get(t.id));
                  if (granted === 0 && used === 0 && remaining === 0) {
                    return (
                      <td key={t.id} colSpan={t.deducts ? 3 : 1} className="num faint usage-group-start">
                        -
                      </td>
                    );
                  }
                  if (!t.deducts) {
                    return (
                      <td key={t.id} className="num nowrap usage-group-start">
                        <Amount minutes={used} dayMinutes={dayMinutesOf(employee)} />
                      </td>
                    );
                  }
                  return [
                    <td key={`${t.id}-g`} className="num nowrap usage-group-start">
                      <Amount minutes={granted} dayMinutes={dayMinutesOf(employee)} />
                    </td>,
                    <td key={`${t.id}-u`} className="num nowrap">
                      <Amount minutes={used} dayMinutes={dayMinutesOf(employee)} />
                    </td>,
                    <td key={`${t.id}-r`} className="num nowrap usage-remaining">
                      <Amount minutes={remaining} dayMinutes={dayMinutesOf(employee)} negative />
                    </td>,
                  ];
                })}
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

export function UsagePage() {
  const [year, setYear] = useState(currentYear);
  const usage = useQuery({
    queryKey: qk.usage(year),
    queryFn: () => api.get<UsageReport>(`/api/usage${qs({ year })}`),
  });
  const report = usage.data;
  // 칩 필터: 소속·구분·직원은 행, 휴가 종류는 열을 화면에서 거름. 기간은 연도 단위 (기본은 올해).
  // 연도 말고는 계정마다 기억
  const saved = useSavedFilter("usage", { employee: NO_FILTER, typeIds: [] as number[] });
  const [filter, setFilter] = useState(saved.employee);
  const [typeIds, setTypeIds] = useState(saved.typeIds);
  useSaveFilter("usage", { employee: filter, typeIds });
  const [filterOpen, setFilterOpen] = useState(false);
  const matches = useEmployeeFilterMatch(filter);
  const employeeChips = useEmployeeChips(filter, setFilter);
  const typeChips = useLeaveTypeChips(report?.leaveTypes ?? [], typeIds, setTypeIds, employeeChips.selected);
  const yearFilter = useYearFilter(year, setYear);
  const picked = [...employeeChips.picked, ...typeChips.picked, ...yearFilter.picked];
  const leaveTypes = (report?.leaveTypes ?? []).filter((t) => typeIds.length === 0 || typeIds.includes(t.id));
  const rows = (report?.rows ?? []).filter((r) => matches(r.employee.id));
  // 소속마다 표 하나. 고른 종류가 하나도 없는 소속은 뺌
  const groups = useDepartmentGroups(rows, leaveTypes).filter((g) => g.types.length > 0);
  const reportTitle = `${year}년 사용 현황`;
  const reportSubtitle = `출력 ${formatDotDate(localToday())} · 1일 = 직원별 하루 근무시간`;

  return (
    <div className="stack">
      <PageHeader
        title="사용 현황"
        description="직원별·휴가 종류별 부여·사용·잔여입니다. 연도별 종류는 그 해, 누적 종류는 그 해까지의 합계입니다."
        actions={
          <ReportActions disabled={groups.length === 0} />
        }
      />
      <ReportPrintHeader title={reportTitle} subtitle={reportSubtitle} />
      <div className="report-toolbar no-print">
        <FilterButton count={picked.length} open={filterOpen} onToggle={() => setFilterOpen((v) => !v)} />
      </div>
      <FilterPanel open={filterOpen}>
        <FilterSection>{employeeChips.rows}</FilterSection>
        <FilterSection>{typeChips.row}</FilterSection>
        <FilterSection>{yearFilter.row}</FilterSection>
      </FilterPanel>
      <PickedChips
        items={picked}
        onResetAll={() => {
          setFilter(NO_FILTER);
          setTypeIds([]);
          yearFilter.reset();
        }}
      />

      {usage.isPending ? (
        <Spinner />
      ) : usage.error ? (
        <ErrorText error={usage.error} />
      ) : !report || report.leaveTypes.length === 0 ? (
        <EmptyState title="등록된 휴가 종류가 없습니다.">
          <Link to="/admin/leave-types">휴가 종류 등록하기</Link>
        </EmptyState>
      ) : report.rows.length === 0 ? (
        <EmptyState title="직원이 없습니다.">
          <Link to="/admin/employees">직원 등록하기</Link>
        </EmptyState>
      ) : groups.length === 0 ? (
        <EmptyState title="조건에 맞는 사용 현황이 없습니다." />
      ) : (
        <div>
          {groups.map((g) => (
            <ReportGroup key={g.department} department={g.department}>
              <UsageTable rows={g.rows} types={g.types} year={report.year} />
            </ReportGroup>
          ))}
        </div>
      )}
    </div>
  );
}
