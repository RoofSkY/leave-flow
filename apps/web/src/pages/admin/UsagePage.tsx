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
import { ReportActions, ReportPrintHeader } from "../../components/admin-reports/ReportExport.tsx";
import "../../components/admin-reports/admin-reports.css";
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

export function UsagePage() {
  const [year, setYear] = useState(currentYear);
  const usage = useQuery({
    queryKey: qk.usage(year),
    queryFn: () => api.get<UsageReport>(`/api/usage${qs({ year })}`),
  });
  const report = usage.data;
  // 칩 필터: 소속·구분·직원은 행, 휴가 종류는 열을 화면에서 거름. 기간은 연도 단위 (기본은 올해)
  const [filter, setFilter] = useState(NO_FILTER);
  const [typeIds, setTypeIds] = useState<number[]>([]);
  const [filterOpen, setFilterOpen] = useState(false);
  const matches = useEmployeeFilterMatch(filter);
  const employeeChips = useEmployeeChips(filter, setFilter);
  const typeChips = useLeaveTypeChips(report?.leaveTypes ?? [], typeIds, setTypeIds);
  const yearFilter = useYearFilter(year, setYear);
  const picked = [...employeeChips.picked, ...typeChips.picked, ...yearFilter.picked];
  const leaveTypes = (report?.leaveTypes ?? []).filter((t) => typeIds.length === 0 || typeIds.includes(t.id));
  const rows = (report?.rows ?? []).filter((r) => matches(r.employee.id));
  const reportTitle = `${year}년 사용 현황`;
  const reportSubtitle = `출력 ${formatDotDate(localToday())} · 1일 = 직원별 하루 근무시간`;

  return (
    <div className="stack">
      <PageHeader
        title="사용 현황"
        description="직원별·휴가 종류별 부여·사용·잔여입니다. 연도별 종류는 그 해, 누적 종류는 그 해까지의 합계입니다."
        actions={
          <ReportActions disabled={!(leaveTypes.length && rows.length)} />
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
      ) : rows.length === 0 || leaveTypes.length === 0 ? (
        <EmptyState title="조건에 맞는 사용 현황이 없습니다." />
      ) : (
        <div className="table-wrap">
          <table className="table usage-table">
            <thead>
              <tr>
                <th rowSpan={2} className="usage-sticky">
                  직원
                </th>
                {leaveTypes.map((t) => (
                  <th key={t.id} colSpan={t.deducts ? 3 : 1} className="usage-group">
                    <div>{t.name}</div>
                    <div className="usage-type-meta">{typeMeta(t, report.year)}</div>
                  </th>
                ))}
              </tr>
              <tr>
                {leaveTypes.map((t) =>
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
                      <div className="usage-employee">
                        <ColorDot color={employee.color} />
                        <span className="nowrap">{employee.name}</span>
                        {!employee.active && <Badge>비활성</Badge>}
                      </div>
                      {employee.department && <div className="usage-department">{employee.department}</div>}
                    </td>
                    {leaveTypes.map((t) => {
                      const { granted, used, remaining } = amountsOf(byType.get(t.id));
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
      )}
    </div>
  );
}
