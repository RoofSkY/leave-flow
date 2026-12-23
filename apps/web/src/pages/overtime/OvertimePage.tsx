import { needsReprint, type OvertimeKind, type OvertimeRequest } from "@leave-flow/shared";
import { useQueryClient } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { useNavigate, useSearchParams } from "react-router";
import {
  Chip,
  ChipRow,
  FilterButton,
  FilterPanel,
  FilterSection,
  PickedChips,
  inOrder,
  toggle,
  useEmployeeChips,
  usePeriodParams,
} from "../../components/form/ChipFilter.tsx";
import {
  PRINT_FILTERS,
  PRINT_OPTIONS,
  printMatches,
  type PrintFilter,
} from "../../components/leave/LeaveListFilter.tsx";
import {
  NO_FILTER,
  filterFromParams,
  useEmployeeFilterMatch,
  withFilterParams,
  type EmployeeFilterValue,
} from "../../components/form/EmployeeFilter.tsx";
import { GeneralOvertimeEditor } from "../../components/overtime/GeneralOvertimeEditor.tsx";
import { SoldierOvertimeEditor } from "../../components/overtime/SoldierOvertimeEditor.tsx";
import { overtimeApi, useAccrualTypes, useOvertimeList } from "../../components/overtime/api.ts";
import {
  KIND_LABEL,
  categoryText,
  dotDate,
  targetAmount,
  targetDays,
  targetSummary,
} from "../../components/overtime/labels.ts";
import "../../components/overtime/overtime.css";
import {
  Badge,
  Button,
  Checkbox,
  EmptyState,
  ErrorText,
  PageHeader,
  Spinner,
  useConfirm,
  useToast,
} from "../../components/ui/index.tsx";
import { errorMessage } from "../../lib/api.ts";
import { formatDateKo, formatRangeKo, formatTimestamp } from "../../lib/format.ts";
import { invalidateLeaveData } from "../../lib/queries.ts";
import { useRememberedParams } from "../../lib/savedFilters.ts";

const KINDS: OvertimeKind[] = ["general", "soldier", "award"];

/** 시간외근무 신청서 목록: 일반 / 사회복무요원 특별휴가 / 특별휴가(시상) */
export function OvertimePage() {
  const [params, setParams] = useSearchParams();
  // 소속·구분·직원·출력 상태·취소된 것 포함은 계정마다 기억 (탭·기간은 빼고).
  // 다른 화면에서 신청서 하나를 찾아 들어올 때(?focus=)는 그 줄이 가려지지 않게 기억한 필터를 넣지 않음
  useRememberedParams("overtime", ["dept", "cat", "emp", "print", "cancelled"], params, setParams, !params.has("focus"));
  const kind = KINDS.find((k) => k !== "general" && k === params.get("tab")) ?? "general";
  // 조회 기간 (기본은 올해 전체): 일반 = 근무 시작일, 요원·시상 = 지급일 기준
  const period = usePeriodParams(params, setParams);
  const includeCancelled = params.get("cancelled") === "1";
  const filter = filterFromParams(params);
  // 출력 상태(?print=, 여러 번): 고른 것 중 하나라도 맞으면 보임 (휴가원 목록과 같은 규칙)
  const printFilters = PRINT_FILTERS.filter((f) => params.getAll("print").includes(f));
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
  const setPrintFilters = (values: readonly PrintFilter[]) =>
    setParams(
      (prev) => {
        const next = new URLSearchParams(prev);
        next.delete("print");
        for (const v of values) next.append("print", v);
        return next;
      },
      { replace: true },
    );

  const list = useOvertimeList({ kind, from: period.from, to: period.to, status: includeCancelled ? "all" : "active" });
  const accrual = useAccrualTypes();
  const matches = useEmployeeFilterMatch(filter);
  const setFilter = (f: EmployeeFilterValue) => setParams((prev) => withFilterParams(prev, f), { replace: true });
  const employeeChips = useEmployeeChips(filter, setFilter);
  const [filterOpen, setFilterOpen] = useState(false);
  const qc = useQueryClient();
  const confirm = useConfirm();
  const toast = useToast();
  const navigate = useNavigate();
  const [editing, setEditing] = useState<{ kind: OvertimeKind; request: OvertimeRequest | null } | null>(null);
  const [busyId, setBusyId] = useState<number | null>(null);

  // 다른 화면(부여 내역·직원별 기록)에서 ?focus=신청서번호 로 오면 그 줄로 스크롤해 잠깐 강조. focus 는 한 번 쓰고 주소에서 지움
  const focusId = Number(params.get("focus")) || null;
  const [flashId, setFlashId] = useState<number | null>(null);
  useEffect(() => {
    // 캐시에 남은 옛 목록이 아니라 새로 불러온 목록에서 찾음
    if (focusId === null || !list.data || list.isFetching) return;
    setParam("focus", null);
    if (!list.data.some((r) => r.id === focusId)) return;
    setFlashId(focusId);
    document.getElementById(`ot-row-${focusId}`)?.scrollIntoView({ block: "center" });
  }, [focusId, list.data, list.isFetching]);
  // 강조는 한 번만 (overtime.css ot-focus 길이와 같게). 남겨 두면 표를 다시 그릴 때마다 또 강조됨
  useEffect(() => {
    if (flashId === null) return;
    const timer = setTimeout(() => setFlashId(null), 2500);
    return () => clearTimeout(timer);
  }, [flashId]);

  /** 확인 창에 보여 줄 적립 내용: "보상휴가 홍길동 2시간 30분, 김철수 1일" / "요원휴가 박요원 1일, 최요원 2일" */
  const accrualText = (r: OvertimeRequest) => {
    const names = accrual.namesOf(r.targets);
    if (!names) return "";
    return r.kind === "general"
      ? `${names} ${r.targets.map((t) => `${t.employeeName} ${targetAmount(t)}`).join(", ")}`
      : `${names} ${r.targets.map((t) => `${t.employeeName} ${t.days ?? 0}일`).join(", ")}`;
  };
  const docLabel = (r: OvertimeRequest) =>
    r.kind === "general" ? `${targetSummary(r)} 시간외근무 신청서` : `${targetSummary(r)} ${KIND_LABEL[r.kind]} 신청서`;

  const run = async (id: number, action: () => Promise<unknown>, done: string) => {
    setBusyId(id);
    try {
      await action();
      void invalidateLeaveData(qc);
      toast(done);
    } catch (err) {
      toast(errorMessage(err), "error");
    } finally {
      setBusyId(null);
    }
  };

  const cancel = async (r: OvertimeRequest) => {
    const detail = accrualText(r);
    const ok = await confirm({
      title: "신청서 취소",
      message: r.accrued
        ? `${docLabel(r)}를 취소합니다.\n적립된 휴가도 함께 회수됩니다.${detail ? `\n(${detail})` : ""}`
        : `${docLabel(r)}를 취소합니다.`,
      confirmLabel: "신청서 취소",
      cancelLabel: "닫기",
      danger: true,
    });
    if (!ok) return;
    await run(r.id, () => overtimeApi.cancel(r.id), r.accrued ? "취소했습니다. 적립된 휴가를 회수했습니다." : "취소했습니다.");
  };

  const restore = async (r: OvertimeRequest) => {
    const detail = accrualText(r);
    const ok = await confirm({
      title: "신청서 복구",
      message: `${docLabel(r)}를 복구합니다.\n휴가가 다시 적립됩니다.${detail ? `\n(${detail})` : ""}`,
      confirmLabel: "복구",
      cancelLabel: "닫기",
    });
    if (!ok) return;
    await run(r.id, () => overtimeApi.restore(r.id), "복구했습니다. 휴가를 다시 적립했습니다.");
  };

  /** 저장한 신청서가 조회 기간 밖이면 (예: 1월 초에 작년 12월 근무 작성) 그 연도 전체로 옮겨 바로 보이게 */
  const showSavedYear = (r: OvertimeRequest) => {
    const date = (r.kind === "general" ? r.workStartAt : r.paidOn)?.slice(0, 10);
    if (!date || (date >= period.from && date <= period.to)) return;
    const y = date.slice(0, 4);
    period.setPeriod(`${y}-01-01`, `${y}-12-31`);
    toast(`조회 기간을 ${y}년으로 바꿨습니다.`);
  };

  const all = list.data ?? [];
  // 대상자 중 한 명이라도 맞으면
  const rows = all.filter(
    (r) =>
      r.targets.some((t) => matches(t.employeeId)) &&
      (printFilters.length === 0 || printFilters.some((f) => printMatches(r, f))),
  );
  const printPicked = PRINT_OPTIONS.filter(([v]) => printFilters.includes(v)).map(([v, label]) => ({
    key: `p:${v}`,
    label,
    remove: () => setPrintFilters(printFilters.filter((x) => x !== v)),
  }));
  const picked = [...employeeChips.picked, ...printPicked, ...period.picked];

  return (
    <div className="page">
      <PageHeader
        title="시간외근무"
        description="저장할 때 휴가가 적립됩니다. 부여일은 일반 시간외근무 = 근무일, 사회복무요원 특별휴가·특별휴가(시상) = 지급일자입니다."
        actions={
          <Button variant="primary" onClick={() => setEditing({ kind, request: null })}>
            + 새 신청서
          </Button>
        }
      />

      <div className="ot-toolbar">
        <FilterButton
          count={picked.length}
          open={filterOpen}
          onToggle={() => setFilterOpen((v) => !v)}
        />
        <div className="ot-tabs" role="tablist" aria-label="신청서 종류">
          {KINDS.map((k) => (
            <button
              key={k}
              type="button"
              role="tab"
              className="ot-tab"
              aria-selected={kind === k}
              onClick={() => setParam("tab", k === "general" ? null : k)}
            >
              {KIND_LABEL[k]}
            </button>
          ))}
        </div>
        <div className="ot-filters">
          <Checkbox
            label="취소된 것 포함"
            checked={includeCancelled}
            onChange={(v) => setParam("cancelled", v ? "1" : null)}
          />
        </div>
      </div>
      <FilterPanel open={filterOpen} hint="신청서는 대상자 중 한 명이라도 맞으면 보입니다.">
        <FilterSection>{employeeChips.rows}</FilterSection>
        <FilterSection>
          <ChipRow label="출력 상태" empty="">
            {PRINT_OPTIONS.map(([value, label]) => (
              <Chip
                key={value}
                on={printFilters.includes(value)}
                onClick={() => setPrintFilters(inOrder(PRINT_FILTERS, toggle(printFilters, value)))}
              >
                {label}
              </Chip>
            ))}
          </ChipRow>
        </FilterSection>
        <FilterSection>{period.row}</FilterSection>
      </FilterPanel>
      <PickedChips
        items={picked}
        onResetAll={() =>
          setParams(
            (prev) => {
              const next = withFilterParams(prev, NO_FILTER);
              next.delete("print");
              next.delete("from");
              next.delete("to");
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
      ) : all.length > 0 && rows.length === 0 ? (
        <EmptyState title="조건에 맞는 신청서가 없습니다." />
      ) : rows.length === 0 ? (
        <EmptyState title={`조회 기간에 ${KIND_LABEL[kind]} 신청서가 없습니다.`}>
          <Button onClick={() => setEditing({ kind, request: null })}>새 신청서 작성</Button>
        </EmptyState>
      ) : (
        <div className="table-wrap">
          <table className="table ot-table">
            <thead>
              {kind === "general" ? (
                <tr>
                  <th>근무일시</th>
                  <th>대상</th>
                  <th>상세내용</th>
                  <th>상태</th>
                  <th>최근 출력</th>
                  <th aria-label="작업" />
                </tr>
              ) : (
                <tr>
                  <th>지급일자</th>
                  <th>대상</th>
                  <th>상세내용</th>
                  <th>상태</th>
                  <th>최근 출력</th>
                  <th aria-label="작업" />
                </tr>
              )}
            </thead>
            <tbody>
              {rows.map((r) => (
                <tr
                  key={r.id}
                  id={`ot-row-${r.id}`}
                  className={
                    [r.status === "cancelled" && "cancelled", flashId === r.id && "is-focused"].filter(Boolean).join(" ") ||
                    undefined
                  }
                >
                  {r.kind === "general" ? (
                    <>
                      <td className="ot-when-cell">
                        {r.workStartAt && r.workEndAt ? formatRangeKo(r.workStartAt, r.workEndAt, true) : "-"}
                      </td>
                      <td className="ot-targets">
                        {r.targets.map((t) => (
                          <div key={t.employeeId} className="nowrap">
                            {t.employeeName} – {targetAmount(t)}
                            {t.employeeDeleted && <span className="muted"> (삭제된 직원)</span>}
                          </div>
                        ))}
                      </td>
                    </>
                  ) : (
                    <>
                      <td className="nowrap">{r.paidOn ? formatDateKo(r.paidOn, true) : "-"}</td>
                      <td className="ot-targets">
                        {r.targets.map((t) => (
                          <div key={t.employeeId} className="nowrap">
                            {t.employeeName} – {targetDays(t)}일{t.month !== null && ` (${t.month}월)`}
                            {t.employeeDeleted && <span className="muted"> (삭제된 직원)</span>}
                          </div>
                        ))}
                      </td>
                    </>
                  )}
                  <td className="ot-details">
                    {categoryText(r)}
                    {r.workDetails && (
                      <span className="ot-details-text" title={r.workDetails}>
                        {r.workDetails}
                      </span>
                    )}
                  </td>
                  <td>
                    <StatusBadge request={r} />
                  </td>
                  <td className="ot-printed-cell muted">
                    {formatTimestamp(r.lastPrintedAt)}
                    {needsReprint(r) && (
                      <div>
                        <Badge
                          tone="warning"
                          title="출력한 뒤에 수정·복구되어 출력한 종이와 내용이 다를 수 있습니다. 다시 출력해 결재를 받으세요."
                        >
                          다시 출력 필요
                        </Badge>
                      </div>
                    )}
                  </td>
                  <td>
                    <div className="ot-row-actions">
                      {r.targets.some((t) => t.employeeDeleted) ? (
                        // 영구 삭제된 직원이 든 신청서는 보기·출력만 (서버와 같은 규칙)
                        r.status === "active" && (
                          <Button size="sm" onClick={() => navigate(`/print/overtime/${r.id}`)}>
                            출력
                          </Button>
                        )
                      ) : r.status === "active" ? (
                        <>
                          <Button size="sm" onClick={() => setEditing({ kind: r.kind, request: r })}>
                            수정
                          </Button>
                          <Button size="sm" onClick={() => navigate(`/print/overtime/${r.id}`)}>
                            출력
                          </Button>
                          <Button size="sm" variant="ghost" disabled={busyId === r.id} onClick={() => cancel(r)}>
                            취소
                          </Button>
                        </>
                      ) : (
                        <Button size="sm" disabled={busyId === r.id} onClick={() => restore(r)}>
                          복구
                        </Button>
                      )}
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {editing?.kind === "general" && (
        <GeneralOvertimeEditor request={editing.request} onClose={() => setEditing(null)} onSaved={showSavedYear} />
      )}
      {(editing?.kind === "soldier" || editing?.kind === "award") && (
        <SoldierOvertimeEditor
          kind={editing.kind}
          request={editing.request}
          onClose={() => setEditing(null)}
          onSaved={showSavedYear}
        />
      )}
    </div>
  );
}

function StatusBadge({ request: r }: { request: OvertimeRequest }) {
  if (r.status === "cancelled") return <Badge tone="danger">취소</Badge>;
  if (r.kind !== "general") return <Badge tone="success">{r.accrued ? "적립됨" : "신청"}</Badge>;
  if (!r.submittedOn) {
    return (
      <Badge tone="warning" title="처음 출력할 때 제출일이 정해집니다.">
        미제출{r.accrued ? " (적립)" : ""}
      </Badge>
    );
  }
  return (
    <Badge tone="success">
      제출됨 {dotDate(r.submittedOn)}
      {r.accrued ? " (적립)" : ""}
    </Badge>
  );
}
