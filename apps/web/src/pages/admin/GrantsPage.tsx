import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { dayMinutesOf, formatLeaveMinutes, localToday, type Grant } from "@leave-flow/shared";
import { Link, useSearchParams } from "react-router";
import {
  FilterButton,
  FilterPanel,
  FilterSection,
  PickedChips,
  useEmployeeChips,
  useLeaveTypeChips,
  usePeriodParams,
} from "../../components/form/ChipFilter.tsx";
import { NO_FILTER, useEmployeeFilterMatch } from "../../components/form/EmployeeFilter.tsx";
import { BalanceSummary } from "../../components/masters/BalanceSummary.tsx";
import { GrantFormModal } from "../../components/masters/GrantFormModal.tsx";
import { RuleGrantsModal } from "../../components/masters/RuleGrantsModal.tsx";
import { overtimeHref } from "../../components/overtime/labels.ts";
import {
  Badge,
  Button,
  Callout,
  ColorDot,
  EmptyState,
  ErrorText,
  PageHeader,
  Spinner,
  useConfirm,
  useToast,
} from "../../components/ui/index.tsx";
import { api, errorMessage, qs } from "../../lib/api.ts";
import { currentYear, formatDateKo, formatDateList } from "../../lib/format.ts";
import { invalidateLeaveData, qk, useEmployees, useGrantRules, useLeaveTypes } from "../../lib/queries.ts";
import { useSaveFilter, useSavedFilter } from "../../lib/savedFilters.ts";
import "./masters.css";

export function GrantsPage() {
  const qc = useQueryClient();
  const toast = useToast();
  const confirm = useConfirm();
  const employees = useEmployees(true);
  const leaveTypes = useLeaveTypes(true);
  const [params, setParams] = useSearchParams();
  // 부여일 기간 (기본은 올해 전체)은 서버에서, 칩 필터(소속·구분·직원 / 휴가 종류)는 화면에서 거름. 칩 필터는 계정마다 기억
  const period = usePeriodParams(params, setParams);
  const saved = useSavedFilter("grants", { employee: NO_FILTER, typeIds: [] as number[] });
  const [filter, setFilter] = useState(saved.employee);
  const [typeIds, setTypeIds] = useState(saved.typeIds);
  useSaveFilter("grants", { employee: filter, typeIds });
  const [filterOpen, setFilterOpen] = useState(false);
  const [editing, setEditing] = useState<Grant | "new" | null>(null);
  // 규칙으로 부여하는 창은 주소로 엶 (?rules=1, 알림에서 옴)
  const rulesOpen = params.get("rules") === "1";
  const setRulesOpen = (on: boolean) =>
    setParams(
      (prev) => {
        const next = new URLSearchParams(prev);
        if (on) next.set("rules", "1");
        else next.delete("rules");
        return next;
      },
      { replace: true },
    );
  const ruleStatus = useGrantRules().data;
  const ruleCount = ruleStatus
    ? ruleStatus.unseen.length + ruleStatus.due.filter((d) => d.dueOn <= localToday()).length
    : 0;

  const filters = { from: period.from, to: period.to };
  const grants = useQuery({
    queryKey: qk.grants(filters),
    queryFn: () => api.get<Grant[]>(`/api/grants${qs(filters)}`),
  });

  const allEmployees = employees.data ?? [];
  const allTypes = leaveTypes.data ?? [];
  const employeeById = new Map(allEmployees.map((e) => [e.id, e]));
  const typeById = new Map(allTypes.map((t) => [t.id, t]));
  const canAdd = allEmployees.some((e) => e.active) && allTypes.some((t) => t.active);
  const matches = useEmployeeFilterMatch(filter);
  const employeeChips = useEmployeeChips(filter, setFilter);
  const typeChips = useLeaveTypeChips(allTypes, typeIds, setTypeIds, employeeChips.selected);
  const picked = [...employeeChips.picked, ...typeChips.picked, ...period.picked];
  // 직원을 한 명만 고르면 그 직원 잔여 요약·부여 추가 기본값, 종류도 하나만 고르면 기본값
  const employeeId = filter.employeeIds.length === 1 ? filter.employeeIds[0]! : null;
  const leaveTypeId = typeIds.length === 1 ? typeIds[0]! : null;
  const selectedEmployee = employeeId !== null ? employeeById.get(employeeId) : undefined;
  // 잔여 요약은 기간이 끝나는 해 기준
  const summaryYear = Number(period.to.slice(0, 4));

  const remove = useMutation({
    mutationFn: (g: Grant) => api.del<void>(`/api/grants/${g.id}`),
    onSuccess: async () => {
      toast("부여 내역을 삭제했습니다.");
      await invalidateLeaveData(qc);
    },
    onError: (err) => toast(errorMessage(err), "error"),
  });

  const onDelete = async (g: Grant) => {
    const emp = employeeById.get(g.employeeId);
    const type = typeById.get(g.leaveTypeId);
    const ok = await confirm({
      title: "부여 내역 삭제",
      message: `${emp?.name ?? ""} ${type?.name ?? ""} ${formatLeaveMinutes(g.minutes, dayMinutesOf(emp))} (${formatDateKo(g.grantDate, true)}) 부여를 삭제할까요?\n잔여량이 바로 줄어듭니다.`,
      confirmLabel: "삭제",
      danger: true,
    });
    if (ok) remove.mutate(g);
  };

  const loading = grants.isPending || employees.isPending || leaveTypes.isPending;
  const error = grants.error ?? employees.error ?? leaveTypes.error;
  const all = grants.data ?? [];
  const rows = all.filter((g) => matches(g.employeeId) && (typeIds.length === 0 || typeIds.includes(g.leaveTypeId)));

  return (
    <div>
      <PageHeader
        title="부여 내역"
        description="직원별 휴가 부여를 날짜·양·비고로 기록합니다. 새해 부여량도 여기서 입력합니다. 여러 직원을 골라 한 번에 부여할 수 있습니다."
        actions={
          <>
            {(allTypes.some((t) => t.active && t.grantRules.length > 0) || ruleCount > 0) && (
              <Button onClick={() => setRulesOpen(true)}>규칙으로 부여{ruleCount > 0 && ` (${ruleCount})`}</Button>
            )}
            <Button variant="primary" disabled={!canAdd} onClick={() => setEditing("new")}>
              부여 추가
            </Button>
          </>
        }
      />

      {!employees.isPending && !employees.error && !allEmployees.some((e) => e.active) && (
        <div className="masters-section">
          <Callout tone="warning">
            <span>
              활성 직원이 없습니다. <Link to="/admin/employees">직원</Link>을 먼저 등록하세요.
            </span>
          </Callout>
        </div>
      )}
      {!leaveTypes.isPending && allTypes.length === 0 && (
        <div className="masters-section">
          <Callout tone="warning">
            <span>
              등록된 휴가 종류가 없습니다. <Link to="/admin/leave-types">휴가 종류</Link>를 먼저 등록하세요.
            </span>
          </Callout>
        </div>
      )}

      <div className="masters-toolbar">
        <FilterButton count={picked.length} open={filterOpen} onToggle={() => setFilterOpen((v) => !v)} />
      </div>
      <FilterPanel open={filterOpen}>
        <FilterSection>{employeeChips.rows}</FilterSection>
        <FilterSection>{typeChips.row}</FilterSection>
        <FilterSection>{period.row}</FilterSection>
      </FilterPanel>
      <PickedChips
        items={picked}
        onResetAll={() => {
          setFilter(NO_FILTER);
          setTypeIds([]);
          period.setPeriod(`${currentYear()}-01-01`, `${currentYear()}-12-31`);
        }}
      />

      {selectedEmployee && (
        <section className="masters-section">
          <div className="section-title">
            {selectedEmployee.name} · {summaryYear}년 잔여
            <span className="field-hint" style={{ marginLeft: 8, fontWeight: 400 }}>
              누적 종류는 {summaryYear}년까지의 합계
            </span>
          </div>
          <BalanceSummary employeeId={selectedEmployee.id} year={summaryYear} dayMinutes={dayMinutesOf(selectedEmployee)} />
        </section>
      )}

      {loading ? (
        <Spinner />
      ) : error ? (
        <ErrorText error={error} />
      ) : all.length > 0 && rows.length === 0 ? (
        <EmptyState title="조건에 맞는 부여 내역이 없습니다." />
      ) : rows.length === 0 ? (
        <EmptyState title="부여 내역이 없습니다.">
          {canAdd && <p className="empty-guide">부여 추가 버튼으로 직원별 부여량을 입력하세요.</p>}
        </EmptyState>
      ) : (
        <div className="table-wrap">
          <table className="table">
            <thead>
              <tr>
                <th>부여일</th>
                <th>직원</th>
                <th>종류</th>
                <th className="num">양</th>
                <th>비고</th>
                <th>출처</th>
                <th aria-label="작업" />
              </tr>
            </thead>
            <tbody>
              {rows.map((g) => {
                const emp = employeeById.get(g.employeeId);
                const type = typeById.get(g.leaveTypeId);
                return (
                  <tr key={g.id}>
                    <td className="nowrap">{formatDateList(g.grantDate)}</td>
                    <td>
                      <span className="cell-name">
                        {emp && <ColorDot color={emp.color} />}
                        {emp?.name ?? "-"}
                      </span>
                    </td>
                    <td className="nowrap">{type?.name ?? "-"}</td>
                    <td className="num nowrap">{formatLeaveMinutes(g.minutes, dayMinutesOf(emp))}</td>
                    <td>
                      <div className="cell-note" title={g.note || undefined}>
                        {g.note || <span className="faint">-</span>}
                      </div>
                    </td>
                    <td>{g.source === "overtime" ? <Badge tone="accent">시간외근무</Badge> : <Badge>{g.byRule ? "부여 규칙" : "직접 입력"}</Badge>}</td>
                    <td>
                      {g.source === "overtime" ? (
                        <Link
                          to={
                            g.overtimeKind && g.overtimeRequestId
                              ? overtimeHref(g.overtimeKind, g.grantDate, g.overtimeRequestId)
                              : "/overtime"
                          }
                          className="row-hint"
                          title="시간외근무 신청서에서 수정·취소합니다."
                        >
                          시간외근무 화면에서 수정
                        </Link>
                      ) : (
                        <div className="row-actions">
                          <Button size="sm" variant="ghost" onClick={() => setEditing(g)}>
                            수정
                          </Button>
                          <Button
                            size="sm"
                            variant="ghost"
                            disabled={remove.isPending}
                            onClick={() => void onDelete(g)}
                          >
                            삭제
                          </Button>
                        </div>
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}

      {rulesOpen && <RuleGrantsModal onClose={() => setRulesOpen(false)} />}
      {editing && (
        <GrantFormModal
          grant={editing === "new" ? null : editing}
          employees={allEmployees}
          leaveTypes={allTypes}
          defaults={{ employeeId, leaveTypeId }}
          onClose={() => setEditing(null)}
        />
      )}
    </div>
  );
}
