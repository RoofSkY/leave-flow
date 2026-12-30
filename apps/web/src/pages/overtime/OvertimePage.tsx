import { needsPrint, needsReprint, type OvertimeKind, type OvertimeRequest } from "@leave-flow/shared";
import { useQueryClient } from "@tanstack/react-query";
import { useEffect, useState, type ReactNode } from "react";
import { useSearchParams } from "react-router";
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
  printFiltersFromParams,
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
import {
  OvertimeDetailModal,
  OvertimeReprintBadge,
  OvertimeStatusBadge,
} from "../../components/overtime/OvertimeDetailModal.tsx";
import { SoldierOvertimeEditor } from "../../components/overtime/SoldierOvertimeEditor.tsx";
import { overtimeApi, useAccrualTypes, useOvertimeList } from "../../components/overtime/api.ts";
import {
  KIND_LABEL,
  categoryText,
  targetAmount,
  targetDays,
  targetSummary,
} from "../../components/overtime/labels.ts";
import "../../components/overtime/overtime.css";
import {
  Button,
  Checkbox,
  EmptyState,
  ErrorText,
  PageHeader,
  Spinner,
  useConfirm,
  useToast,
} from "../../components/ui/index.tsx";
import { ApiRequestError, errorMessage } from "../../lib/api.ts";
import { formatDateList, formatRangeList, formatTimestamp } from "../../lib/format.ts";
import { invalidateLeaveData } from "../../lib/queries.ts";
import { useRememberedParams } from "../../lib/savedFilters.ts";

const KINDS: OvertimeKind[] = ["general", "soldier", "award"];
/** 출력 상태 칩: 신청서에는 휴가현황 바뀜이 없음 */
const OT_PRINT_FILTERS = PRINT_FILTERS.filter((f) => f !== "changed");
const OT_PRINT_OPTIONS = PRINT_OPTIONS.filter(([v]) => v !== "changed");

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
  const printFilters = printFiltersFromParams(params, OT_PRINT_FILTERS);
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
  const [editing, setEditing] = useState<{ kind: OvertimeKind; request: OvertimeRequest | null } | null>(null);
  /** 상세 창으로 연 신청서 */
  const [detail, setDetail] = useState<OvertimeRequest | null>(null);
  const [busyId, setBusyId] = useState<number | null>(null);
  const openEditor = (kind: OvertimeKind, request: OvertimeRequest | null) => {
    setDetail(null);
    setEditing({ kind, request });
  };

  // 다른 화면(부여 내역·직원별 기록·알림)에서 ?focus=신청서번호 로 오면 그 줄로 스크롤해 잠깐 강조, open 도 있으면(알림) 상세 창까지.
  // 한 번 쓰고 주소에서 지움
  const focusId = Number(params.get("focus")) || null;
  const [flashId, setFlashId] = useState<number | null>(null);
  useEffect(() => {
    // 캐시에 남은 옛 목록이 아니라 새로 불러온 목록에서 찾음
    if (focusId === null || !list.data || list.isFetching) return;
    setParams(
      (prev) => {
        const next = new URLSearchParams(prev);
        next.delete("focus");
        next.delete("open");
        return next;
      },
      { replace: true },
    );
    const found = list.data.find((r) => r.id === focusId);
    if (!found) return;
    if (params.has("open")) setDetail(found);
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

  const run = async (id: number, action: () => Promise<OvertimeRequest>, done: string): Promise<boolean> => {
    setBusyId(id);
    try {
      const after = await action();
      // 상세 창도 바뀐 내용으로 (취소한 뒤 그 창에서 바로 복구할 수 있게)
      setDetail((d) => (d?.id === id ? after : d));
      void invalidateLeaveData(qc);
      toast(done);
      return true;
    } catch (err) {
      // 다른 사람이 먼저 고친 경우 등: 다시 열면 최신 내용이 보이게
      if (err instanceof ApiRequestError && err.status === 409) void invalidateLeaveData(qc);
      toast(errorMessage(err), "error");
      return false;
    } finally {
      setBusyId(null);
    }
  };

  const cancel = async (r: OvertimeRequest) => {
    const accrued = accrualText(r);
    const ok = await confirm({
      title: "신청서 취소",
      message: `${docLabel(r)}를 취소합니다.${
        r.accrued ? `\n적립된 휴가도 함께 회수됩니다.${accrued ? `\n(${accrued})` : ""}` : ""
      }\n\n기록은 남고, 목록에서 '취소된 것 포함'을 켜면 나중에 복구할 수 있습니다.`,
      confirmLabel: "신청서 취소",
      cancelLabel: "닫기",
      danger: true,
    });
    if (!ok) return;
    await run(
      r.id,
      () => overtimeApi.cancel(r.id),
      `취소했습니다.${r.accrued ? " 적립된 휴가를 회수했습니다." : ""}${
        includeCancelled ? "" : "\n목록에서 '취소된 것 포함'을 켜면 복구할 수 있습니다."
      }`,
    );
  };

  const restore = async (r: OvertimeRequest) => {
    const accrued = accrualText(r);
    const ok = await confirm({
      title: "신청서 복구",
      message: `${docLabel(r)}를 복구합니다.\n휴가가 다시 적립됩니다.${accrued ? `\n(${accrued})` : ""}`,
      confirmLabel: "복구",
      cancelLabel: "닫기",
    });
    if (!ok) return;
    await run(r.id, () => overtimeApi.restore(r.id), "복구했습니다. 휴가를 다시 적립했습니다.");
  };

  /** 결재받은 종이를 고쳤는지(출력하지 않았으면 출력할 필요가 없는지) 확인받고 알림을 지움 (휴가원과 같게) */
  const clearNotice = async (r: OvertimeRequest) => {
    const unprinted = needsPrint(r);
    const ok = await confirm({
      title: unprinted ? "출력하지 않아도 되는 신청서인가요?" : "결재받은 신청서를 수정했나요?",
      message: `${docLabel(r)}\n\n${
        unprinted
          ? "출력할 필요가 없으면 '출력 안 함' 알림을 삭제합니다. 신청서와 적립은 그대로 남습니다.\n삭제한 뒤에 신청서를 수정하면 알림이 다시 나옵니다."
          : "출력한 종이에 바뀐 내용을 고쳐 적었는지 확인하세요. 고쳤으면 알림을 삭제합니다.\n삭제한 뒤에 내용이 또 바뀌면 알림이 다시 나옵니다."
      }\n내 알림에서만 사라지고, 다른 사람의 알림은 그대로 남습니다.`,
      confirmLabel: "알림 삭제",
      cancelLabel: "닫기",
      danger: true,
    });
    if (!ok) return;
    await run(r.id, () => overtimeApi.clearNotice(r.id, r.updatedAt), "알림을 삭제했습니다.");
  };

  /**
   * 저장한 뒤: 상세를 열어 바로 출력할 수 있게 (휴가원과 같게).
   * 조회 기간 밖이면 (예: 1월 초에 작년 12월 근무 작성) 그 연도 전체로 옮겨 목록에도 보이게
   */
  const onSaved = (r: OvertimeRequest) => {
    setDetail(r);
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
  const printPicked = OT_PRINT_OPTIONS.filter(([v]) => printFilters.includes(v)).map(([v, label]) => ({
    key: `p:${v}`,
    label,
    remove: () => setPrintFilters(printFilters.filter((x) => x !== v)),
  }));
  const picked = [...employeeChips.picked, ...printPicked, ...period.picked];

  return (
    <div className="page">
      <PageHeader
        title="시간외근무"
        description="줄을 누르면 상세 화면에서 수정·취소·복구·출력할 수 있습니다. 저장할 때 휴가가 적립됩니다. 부여일은 일반 시간외근무 = 근무일, 사회복무요원 특별휴가·특별휴가(시상) = 지급일자입니다."
        actions={
          <Button variant="primary" onClick={() => openEditor(kind, null)}>
            신청서 작성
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
            {OT_PRINT_OPTIONS.map(([value, label]) => (
              <Chip
                key={value}
                on={printFilters.includes(value)}
                onClick={() => setPrintFilters(inOrder(OT_PRINT_FILTERS, toggle(printFilters, value)))}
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
          <Button onClick={() => openEditor(kind, null)}>신청서 작성</Button>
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
                </tr>
              ) : (
                <tr>
                  <th>지급일자</th>
                  <th>대상</th>
                  <th>상세내용</th>
                  <th>상태</th>
                  <th>최근 출력</th>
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
                  onClick={() => setDetail(r)}
                >
                  {r.kind === "general" ? (
                    <>
                      <td className="ot-when-cell">
                        <OpenButton request={r} onOpen={setDetail}>
                          {r.workStartAt && r.workEndAt ? formatRangeList(r.workStartAt, r.workEndAt) : "-"}
                        </OpenButton>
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
                      <td className="nowrap">
                        <OpenButton request={r} onOpen={setDetail}>
                          {r.paidOn ? formatDateList(r.paidOn) : "-"}
                        </OpenButton>
                      </td>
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
                    <OvertimeStatusBadge request={r} />
                  </td>
                  <td className="ot-printed-cell muted">
                    {r.lastPrintedAt ? formatTimestamp(r.lastPrintedAt) : <span className="faint">출력 안 함</span>}
                    {needsReprint(r) && (
                      <div>
                        <OvertimeReprintBadge />
                      </div>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {editing?.kind === "general" && (
        <GeneralOvertimeEditor request={editing.request} onClose={() => setEditing(null)} onSaved={onSaved} />
      )}
      {(editing?.kind === "soldier" || editing?.kind === "award") && (
        <SoldierOvertimeEditor
          kind={editing.kind}
          request={editing.request}
          onClose={() => setEditing(null)}
          onSaved={onSaved}
        />
      )}
      {detail && (
        <OvertimeDetailModal
          key={detail.id}
          request={detail}
          busy={busyId === detail.id}
          onClose={() => setDetail(null)}
          onEdit={() => openEditor(detail.kind, detail)}
          onCancel={() => void cancel(detail)}
          onRestore={() => void restore(detail)}
          onClearNotice={() => void clearNotice(detail)}
          onSaveSubmittedOn={(date) =>
            run(detail.id, () => overtimeApi.changeSubmittedOn(detail.id, date, detail.updatedAt), "제출일을 수정했습니다.")
          }
        />
      )}
    </div>
  );
}

/** 줄 첫 칸: 키보드로도 상세를 열 수 있게 버튼으로 (휴가원 목록의 이름과 같음) */
function OpenButton({
  request,
  onOpen,
  children,
}: {
  request: OvertimeRequest;
  onOpen: (request: OvertimeRequest) => void;
  children: ReactNode;
}) {
  return (
    <button
      type="button"
      className="ot-open"
      title="상세 보기"
      onClick={(e) => {
        e.stopPropagation();
        onOpen(request);
      }}
    >
      {children}
    </button>
  );
}
