import { useQueryClient } from "@tanstack/react-query";
import { dayMinutesOf, formatLeaveMinutes, formatPeriod, needsReprint, type LeaveRequest } from "@leave-flow/shared";
import { useRef, useState } from "react";
import { useSearchParams } from "react-router";
import { LeaveDetailModal } from "../components/leave/LeaveDetailModal.tsx";
import { LeaveEditor, type EditorTarget } from "../components/leave/LeaveEditor.tsx";
import { LeaveListFilter, PRINT_FILTERS, type PrintFilter } from "../components/leave/LeaveListFilter.tsx";
import { requestPeriods, useLeaveRequests, type LeaveListStatus } from "../components/leave/leaveQueries.ts";
import {
  NO_FILTER,
  filterFromParams,
  useEmployeeFilterMatch,
  withFilterParams,
  type EmployeeFilterValue,
} from "../components/form/EmployeeFilter.tsx";
import {
  Badge,
  Button,
  ColorDot,
  EmptyState,
  ErrorText,
  PageHeader,
  Spinner,
} from "../components/ui/index.tsx";
import { FilterButton, usePeriodParams } from "../components/form/ChipFilter.tsx";
import { currentYear, formatDateKo, formatTimestamp } from "../lib/format.ts";
import { qk, useLeaveTypes } from "../lib/queries.ts";
import "../components/leave/leave.css";

function printMatches(r: LeaveRequest, filter: PrintFilter): boolean {
  if (filter === "done") return !!r.lastPrintedAt && !needsReprint(r);
  if (filter === "none") return !r.lastPrintedAt;
  return needsReprint(r);
}

/** 사용 시간 합계 (1일 = 휴가원에 저장된 근무시간 기준) */
function totalText(r: LeaveRequest): string {
  return formatLeaveMinutes(r.totalMinutes, dayMinutesOf(r));
}

/** 휴가원 목록 (/leave-requests): 기간·상태·직원·휴가 종류 필터로 찾아 상세에서 수정·취소·복구·출력 */
export function LeaveListPage() {
  const [params, setParams] = useSearchParams();
  const thisYear = currentYear();
  // 조회 기간: 기본은 올해 전체
  const period = usePeriodParams(params, setParams);
  const { from, to } = period;
  const filter = filterFromParams(params);
  const statusParam = params.get("status");
  // 신청 상태: 기본은 고르지 않음 = 신청·취소 모두
  const status: LeaveListStatus = statusParam === "active" || statusParam === "cancelled" ? statusParam : "all";
  // 출력 상태(?print=, 여러 번): 고른 것 중 하나라도 맞으면 보임. 없으면 전체
  const printFilters = PRINT_FILTERS.filter((f) => params.getAll("print").includes(f));
  // 휴가 종류(?type=, 여러 번): 휴가원 안에 고른 종류 항목이 하나라도 있으면 보임
  const typeIds = params
    .getAll("type")
    .map(Number)
    .filter((n) => Number.isInteger(n) && n > 0);
  const setParam = (key: string, value: string | null) =>
    setParams(
      (prev) => {
        const next = new URLSearchParams(prev);
        if (value === null) next.delete(key);
        else next.set(key, value);
        return next;
      },
      { replace: true },
    );

  const list = useLeaveRequests({ status, from, to });
  const matches = useEmployeeFilterMatch(filter);
  // 예전 휴가원도 거를 수 있게 비활성 종류까지
  const leaveTypes = useLeaveTypes(true);
  const qc = useQueryClient();

  const [editor, setEditor] = useState<{ key: number; target: EditorTarget } | null>(null);
  const [detailId, setDetailId] = useState<number | null>(null);
  const editorSeq = useRef(0);
  const openEditor = (target: EditorTarget) => {
    setDetailId(null);
    setEditor({ key: ++editorSeq.current, target });
  };

  const all = list.data ?? [];
  const rows = all.filter(
    (r) =>
      (printFilters.length === 0 || printFilters.some((f) => printMatches(r, f))) &&
      matches(r.employeeId) &&
      (typeIds.length === 0 || r.items.some((it) => typeIds.includes(it.leaveTypeId))),
  );
  const setEmployeeFilter = (f: EmployeeFilterValue) => setParams((prev) => withFilterParams(prev, f), { replace: true });
  // 여러 번 붙는 주소 값(?type=1&type=2) 바꾸기
  const setMulti = (key: string, values: readonly (string | number)[]) =>
    setParams(
      (prev) => {
        const next = new URLSearchParams(prev);
        next.delete(key);
        for (const v of values) next.append(key, String(v));
        return next;
      },
      { replace: true },
    );
  const setTypeIds = (ids: number[]) => setMulti("type", ids);
  const [filterOpen, setFilterOpen] = useState(false);
  const filterCount =
    filter.departments.length +
    filter.categories.length +
    filter.employeeIds.length +
    typeIds.length +
    (status !== "all" ? 1 : 0) +
    printFilters.length +
    period.picked.length;

  return (
    <div className="page">
      <PageHeader
        title="휴가원 목록"
        description="휴가 기간이 조회 기간과 겹치는 휴가원을 보여 줍니다. 줄을 누르면 상세 화면에서 수정·취소·복구·출력할 수 있습니다."
        actions={
          <Button variant="primary" onClick={() => openEditor({ mode: "create" })}>
            휴가원 작성
          </Button>
        }
      />

      <div className="lf-list-filters">
        <FilterButton count={filterCount} open={filterOpen} onToggle={() => setFilterOpen((v) => !v)} />
        {list.data && <span className="lf-list-count muted">{rows.length}건</span>}
        {list.isFetching && !list.isPending && <span className="spinner" aria-label="불러오는 중" />}
      </div>
      <LeaveListFilter
        open={filterOpen}
        employee={filter}
        onEmployeeChange={setEmployeeFilter}
        leaveTypes={leaveTypes.data ?? []}
        typeIds={typeIds}
        onTypeIdsChange={setTypeIds}
        status={status}
        onStatusChange={(v) => setParam("status", v === "all" ? null : v)}
        printFilters={printFilters}
        onPrintFiltersChange={(fs) => setMulti("print", fs)}
        period={period}
        onResetAll={() =>
          setParams(
            (prev) => {
              const next = withFilterParams(prev, NO_FILTER);
              for (const key of ["type", "status", "print", "from", "to"]) next.delete(key);
              return next;
            },
            { replace: true },
          )
        }
      />

      {list.isPending ? (
        <Spinner />
      ) : list.error ? (
        <ErrorText error={list.error} />
      ) : rows.length === 0 ? (
        <EmptyState title="조회 기간에 조건에 맞는 휴가원이 없습니다." />
      ) : (
        <div className="table-wrap">
          <table className="table lf-list">
            <thead>
              <tr>
                <th>직원</th>
                <th>종류·기간</th>
                <th className="num">사용 시간</th>
                <th>상태</th>
                <th>신청일</th>
                <th>최근 출력</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((r) => (
                <tr
                  key={r.id}
                  className={r.status === "cancelled" ? "is-cancelled" : undefined}
                  onClick={() => setDetailId(r.id)}
                >
                  <td className="nowrap">
                    <button
                      type="button"
                      className="lf-list-who"
                      aria-label={`${r.employeeName} 휴가원 상세 보기`}
                      onClick={(e) => {
                        e.stopPropagation();
                        setDetailId(r.id);
                      }}
                    >
                      <ColorDot color={r.color} />
                      {r.employeeName}
                    </button>
                    {r.department && <span className="lf-list-dept">{r.department}</span>}
                    {r.employeeDeleted && <span className="lf-list-dept">삭제된 직원</span>}
                  </td>
                  <td>
                    <ul className="lf-list-periods">
                      {requestPeriods(r).map((p) => (
                        <li key={p.key}>
                          <span className="lf-list-type">{p.typeName}</span>
                          {formatPeriod(p.startAt, p.endAt)}
                        </li>
                      ))}
                    </ul>
                  </td>
                  <td className="num nowrap">
                    {totalText(r)}
                    {r.noDeduct && (
                      <>
                        {" "}
                        <Badge title="이 휴가원의 사용은 잔여에서 빼지 않습니다.">미차감</Badge>
                      </>
                    )}
                  </td>
                  <td>
                    {r.status === "active" ? <Badge tone="accent">신청</Badge> : <Badge tone="danger">취소됨</Badge>}
                  </td>
                  <td className="nowrap">{formatDateKo(r.appliedOn, r.appliedOn.slice(0, 4) !== String(thisYear))}</td>
                  <td className="nowrap">
                    {r.lastPrintedAt ? formatTimestamp(r.lastPrintedAt) : <span className="faint">출력 안 함</span>}
                    {needsReprint(r) && (
                      <div>
                        <Badge tone="warning" title="출력한 뒤에 수정·복구되어 출력한 종이와 내용이 다를 수 있습니다. 다시 출력해 결재를 받으세요.">
                          다시 출력 필요
                        </Badge>
                      </div>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {editor && (
        <LeaveEditor
          key={editor.key}
          target={editor.target}
          onClose={() => setEditor(null)}
          onSaved={(request) => {
            setEditor(null);
            qc.setQueryData(qk.leaveRequest(request.id), request);
            // 저장 뒤 상세를 열어 바로 출력할 수 있게
            setDetailId(request.id);
          }}
        />
      )}
      {detailId !== null && (
        <LeaveDetailModal
          requestId={detailId}
          onClose={() => setDetailId(null)}
          onEdit={(request) => openEditor({ mode: "edit", request })}
        />
      )}
    </div>
  );
}
