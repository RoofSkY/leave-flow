import {
  dayMinutesOf,
  expiresSoon,
  formatLeaveMinutes,
  leaveTypeLabel,
  localToday,
  needsPrint,
  type ClearUnprintedInput,
  type LeaveRequest,
  type MyNotices,
  type Notices,
  type OvertimeRequest,
} from "@leave-flow/shared";
import { useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { Link } from "react-router";
import { api, errorMessage } from "../../lib/api.ts";
import { useMe } from "../../lib/auth.tsx";
import { currentYear, expiryNote, formatDateList, formatRangeList } from "../../lib/format.ts";
import { invalidateLeaveData, qk, useAllNotices, useMyNotices } from "../../lib/queries.ts";
import { LeaveDetailModal } from "../leave/LeaveDetailModal.tsx";
import { LeaveEditor, type EditorTarget } from "../leave/LeaveEditor.tsx";
import { ReprintBadge } from "../leave/ReprintBadge.tsx";
import { requestPeriods } from "../leave/leaveQueries.ts";
import { KIND_LABEL, overtimeHref, targetSummary } from "../overtime/labels.ts";
import { BellIcon } from "../ui/icons.tsx";
import {
  Badge,
  Button,
  Callout,
  ColorDot,
  EmptyState,
  ErrorText,
  Spinner,
  useConfirm,
  useToast,
} from "../ui/index.tsx";
import "./notices.css";

const countOf = (n: Notices) => n.balances.length + n.leaveRequests.length + n.overtime.length;

/** 관리자가 할 일: 백업 오류, 규칙으로 부여할 휴가, 확인할 자동 부여 (관리자가 아니면 늘 비어 있음) */
function adminTodos(n: MyNotices | undefined): { text: string; tone: "danger" | "info"; to: string; link: string }[] {
  if (!n) return [];
  const rules = "/admin/grants?rules=1";
  return [
    ...(n.backupError
      ? [{ text: n.backupError, tone: "danger" as const, to: "/admin/system", link: "백업·업데이트 보기" }]
      : []),
    ...(n.dueGrants > 0
      ? [{ text: `부여일이 된 휴가가 ${n.dueGrants}건 있습니다.`, tone: "info" as const, to: rules, link: "부여하기" }]
      : []),
    ...(n.unseenGrants > 0
      ? [{ text: `휴가 ${n.unseenGrants}건을 자동으로 부여했습니다.`, tone: "info" as const, to: rules, link: "확인하기" }]
      : []),
  ];
}

/** 상단 메뉴의 [알림 3]: 본인 알림 수 (관리자는 할 일도 한 건씩 셈) */
export function NoticeButton({ open, onToggle }: { open: boolean; onToggle: () => void }) {
  const { data } = useMyNotices();
  const count = data ? countOf(data) + adminTodos(data).length : 0;
  return (
    <Button
      variant="ghost"
      size="sm"
      className="nt-button"
      aria-expanded={open}
      aria-label={count > 0 ? `알림 ${count}건` : "알림"}
      onClick={onToggle}
    >
      <BellIcon />
      <span className="nt-button-label">알림</span>
      {count > 0 && <span className="nt-count num">{count}</span>}
    </Button>
  );
}

/** 상단 메뉴 아래에 뜨는 알림 목록. 휴가원을 누르면 상세 창을 그 위에 열고, 닫으면 목록으로 돌아옴 */
export function NoticePanel({ onClose }: { onClose: () => void }) {
  const me = useMe();
  // 직원과 연결되지 않은 관리자(admin)는 본인 알림이 없으므로 전체만
  const [all, setAll] = useState(me.employeeId === null);
  const mine = useMyNotices();
  const everyone = useAllNotices(me.isAdmin && all);
  const { data, error } = all ? everyone : mine;
  const todos = adminTodos(mine.data);
  const [detailId, setDetailId] = useState<number | null>(null);
  const [editor, setEditor] = useState<EditorTarget | null>(null);
  /** '출력 안 함' 알림을 한 번에 지우는 중 (확인 창 포함) */
  const [clearing, setClearing] = useState(false);
  const qc = useQueryClient();
  const confirm = useConfirm();
  const toast = useToast();
  const panelRef = useRef<HTMLElement>(null);
  const modalOpen = detailId !== null || editor !== null || clearing;

  const clearUnprinted = async (docs: UnprintedDocs) => {
    setClearing(true);
    try {
      const ok = await confirm({
        title: `출력 안 한 ${docs.label} ${docs.rows.length}건의 알림을 모두 삭제할까요?`,
        message: docs.message,
        confirmLabel: "알림 모두 삭제",
        cancelLabel: "닫기",
        danger: true,
      });
      if (!ok) return;
      const body: ClearUnprintedInput = { docs: docs.rows.map((r) => ({ id: r.id, baseUpdatedAt: r.updatedAt })) };
      const { cleared } = await api.post<{ cleared: number }>(`/api/${docs.path}/clear-unprinted`, body);
      void invalidateLeaveData(qc);
      const kept = docs.rows.length - cleared;
      toast(`알림 ${cleared}건을 삭제했습니다.${kept > 0 ? ` (그사이 바뀐 ${kept}건은 남겨 두었습니다.)` : ""}`);
    } catch (err) {
      toast(errorMessage(err), "error");
    } finally {
      setClearing(false);
    }
  };

  useEffect(() => {
    // 위에 뜬 창(상세·수정·확인)을 누르거나 Esc 로 닫을 때는 목록을 그대로 둠
    if (modalOpen) return;
    const onDown = (e: MouseEvent) => {
      const target = e.target as Element;
      if (!panelRef.current?.contains(target) && !target.closest(".nt-button, .modal-overlay")) onClose();
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    document.addEventListener("mousedown", onDown);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onDown);
      document.removeEventListener("keydown", onKey);
    };
  }, [modalOpen, onClose]);

  return (
    <>
      <section className="nt-panel no-print" aria-label="알림" ref={panelRef}>
        <div className="nt-head">
          <h2 className="nt-title">알림</h2>
          {me.isAdmin && me.employeeId !== null && (
            <div className="nt-tabs" role="tablist" aria-label="알림 범위">
              <button type="button" role="tab" className="nt-tab" aria-selected={!all} onClick={() => setAll(false)}>
                내 알림
              </button>
              <button type="button" role="tab" className="nt-tab" aria-selected={all} onClick={() => setAll(true)}>
                전체 직원
              </button>
            </div>
          )}
        </div>
        {todos.map((t) => (
          <Callout key={t.link} tone={t.tone}>
            <span>
              {t.text}{" "}
              <Link to={t.to} className="nowrap" onClick={onClose}>
                {t.link}
              </Link>
            </span>
          </Callout>
        ))}
        {error ? (
          <ErrorText error={error} />
        ) : !data ? (
          <Spinner />
        ) : countOf(data) === 0 ? (
          todos.length === 0 && <EmptyState title="확인할 알림이 없습니다." />
        ) : (
          <NoticeList
            key={String(all)}
            data={data}
            withNames={all}
            clearing={clearing}
            onClear={(docs) => void clearUnprinted(docs)}
            onOpenLeave={setDetailId}
            onLeave={onClose}
          />
        )}
      </section>

      {editor && (
        <LeaveEditor
          target={editor}
          onClose={() => setEditor(null)}
          onSaved={(request) => {
            setEditor(null);
            qc.setQueryData(qk.leaveRequest(request.id), request);
            setDetailId(request.id);
          }}
        />
      )}
      {detailId !== null && (
        <LeaveDetailModal
          requestId={detailId}
          onClose={() => setDetailId(null)}
          onEdit={(request) => {
            setDetailId(null);
            setEditor({ mode: "edit", request });
          }}
        />
      )}
    </>
  );
}

/** 한 번에 지울 '출력 안 함' 알림 */
interface UnprintedDocs {
  path: "leave-requests" | "overtime";
  label: string;
  rows: (LeaveRequest | OvertimeRequest)[];
  message: string;
}

/** 확인 창 문구까지 만듦. 출력한 뒤 바뀐 문서는 종이를 고쳐야 하므로 넣지 않음 */
function unprintedLeaves(all: LeaveRequest[], withNames: boolean): UnprintedDocs {
  const rows = all.filter(needsPrint);
  const people = new Set(rows.map((r) => r.employeeId)).size;
  return {
    path: "leave-requests",
    label: "휴가원",
    rows,
    message: clearMessage(all.length - rows.length, withNames && `직원 ${people}명의 휴가원입니다.`),
  };
}

function unprintedOvertime(all: OvertimeRequest[]): UnprintedDocs {
  const rows = all.filter(needsPrint);
  const unsubmitted = rows.filter((r) => r.kind === "general" && !r.submittedOn).length;
  return {
    path: "overtime",
    label: "신청서",
    rows,
    message: clearMessage(all.length - rows.length, unsubmitted > 0 && `이 중 ${unsubmitted}건은 미제출입니다.`),
  };
}

function clearMessage(changed: number, note: string | false): string {
  return [
    note,
    "아직 출력할 문서가 있으면 먼저 출력하세요. 문서는 그대로 남고 알림만 사라집니다.",
    "내 알림에서만 사라지고, 다른 사람의 알림은 그대로 남습니다.",
    changed > 0 && `출력한 뒤 바뀐 ${changed}건은 종이를 고쳐야 하므로 알림을 남겨 둡니다.`,
  ]
    .filter(Boolean)
    .join("\n");
}

function NoticeList({
  data,
  withNames,
  clearing,
  onClear,
  onOpenLeave,
  onLeave,
}: {
  data: Notices;
  /** 직원 이름도 (전체 직원) */
  withNames: boolean;
  clearing: boolean;
  onClear: (docs: UnprintedDocs) => void;
  onOpenLeave: (requestId: number) => void;
  /** 다른 화면으로 옮길 때 */
  onLeave: () => void;
}) {
  const today = localToday();
  const clearButton = (docs: UnprintedDocs) =>
    docs.rows.length > 1 && (
      <Button size="sm" onClick={() => onClear(docs)} disabled={clearing}>
        출력 안 함 알림 모두 삭제
      </Button>
    );
  return (
    <div className="nt-body">
      <Section title="잔여">
        {data.balances.map(({ employee, row }) => {
          const short = (row.remainingMinutes ?? 0) < 0;
          const dayMinutes = dayMinutesOf(employee);
          return (
            <Link
              key={`${employee.id}-${row.leaveTypeId}`}
              className="nt-row"
              to={`/balances/${employee.id}${row.year === currentYear() ? "" : `?year=${row.year}`}`}
              onClick={onLeave}
            >
              <RowTitle who={withNames ? employee : null}>{leaveTypeLabel(row)}</RowTitle>
              <span className="nt-badges">
                {short && <Badge tone="danger">잔여 부족</Badge>}
                {expiresSoon(row.nextExpiry, today) && <Badge tone="warning">곧 소멸</Badge>}
              </span>
              <span className="nt-sub">
                {[
                  short && `잔여 ${formatLeaveMinutes(row.remainingMinutes!, dayMinutes)}`,
                  expiresSoon(row.nextExpiry, today) && expiryNote(row, dayMinutes, today)?.text,
                ]
                  .filter(Boolean)
                  .join(" · ")}
              </span>
            </Link>
          );
        })}
      </Section>
      <Section title="휴가원" action={clearButton(unprintedLeaves(data.leaveRequests, withNames))}>
        {data.leaveRequests.map((r) => (
          <button key={r.id} type="button" className="nt-row" onClick={() => onOpenLeave(r.id)}>
            <LeaveRow request={r} withNames={withNames} />
          </button>
        ))}
      </Section>
      <Section title="시간외근무" action={clearButton(unprintedOvertime(data.overtime))}>
        {data.overtime.map((r) => (
          <Link key={r.id} className="nt-row" to={overtimeNoticeHref(r)} onClick={onLeave}>
            <OvertimeRow request={r} withNames={withNames} />
          </Link>
        ))}
      </Section>
      {[...data.leaveRequests, ...data.overtime].some(needsPrint) && (
        <p className="nt-hint">출력할 필요가 없는 문서는 상세 창의 [알림 삭제]로 지울 수 있습니다.</p>
      )}
    </div>
  );
}

const SHOWN_ROWS = 5;

/** 알림 묶음: 처음에는 몇 줄만, [더 보기]로 모두 */
function Section({ title, action, children }: { title: string; action?: ReactNode; children: ReactNode[] }) {
  const [expanded, setExpanded] = useState(false);
  if (children.length === 0) return null;
  const hidden = expanded ? 0 : Math.max(0, children.length - SHOWN_ROWS);
  return (
    <section className="nt-section">
      <div className="nt-section-head">
        <h3 className="nt-section-title">
          {title} <span className="num">{children.length}</span>
        </h3>
        {action}
      </div>
      {hidden > 0 ? children.slice(0, SHOWN_ROWS) : children}
      {hidden > 0 && (
        <Button size="sm" className="nt-more" onClick={() => setExpanded(true)}>
          {hidden}건 더 보기
        </Button>
      )}
    </section>
  );
}

function RowTitle({ who, children }: { who: { name: string; color: string } | null; children: ReactNode }) {
  return (
    <span className="nt-row-title">
      {who && (
        <>
          <ColorDot color={who.color} />
          {who.name}
          <span className="faint"> · </span>
        </>
      )}
      {children}
    </span>
  );
}

function LeaveRow({ request: r, withNames }: { request: LeaveRequest; withNames: boolean }) {
  const periods = requestPeriods(r);
  const first = periods[0];
  return (
    <>
      <RowTitle who={withNames ? { name: r.employeeName, color: r.color } : null}>
        {[...new Set(periods.map((p) => p.typeName))].join(", ")}
      </RowTitle>
      <span className="nt-badges">{needsPrint(r) ? <Badge>출력 안 함</Badge> : <ReprintBadge request={r} detail />}</span>
      <span className="nt-sub">
        {first && formatRangeList(first.startAt, first.endAt)}
        {periods.length > 1 && ` 외 ${periods.length - 1}건`}
      </span>
    </>
  );
}

function OvertimeRow({ request: r, withNames }: { request: OvertimeRequest; withNames: boolean }) {
  const when =
    r.kind === "general"
      ? r.workStartAt && r.workEndAt && formatRangeList(r.workStartAt, r.workEndAt)
      : r.paidOn && `${formatDateList(r.paidOn)} 지급`;
  return (
    <>
      <RowTitle who={null}>{KIND_LABEL[r.kind]}</RowTitle>
      <span className="nt-badges">
        {r.kind === "general" && !r.submittedOn && <Badge tone="warning">미제출</Badge>}
        {needsPrint(r) ? <Badge>출력 안 함</Badge> : <Badge tone="warning">출력 후 수정됨</Badge>}
      </span>
      <span className="nt-sub">
        {[when, (withNames || r.targets.length > 1) && targetSummary(r)].filter(Boolean).join(" · ")}
      </span>
    </>
  );
}

/** 시간외근무 목록에서 그 신청서의 상세 창까지 엶 (?open=1) */
function overtimeNoticeHref(r: OvertimeRequest): string {
  const date = (r.kind === "general" ? r.workStartAt : r.paidOn) ?? localToday();
  return `${overtimeHref(r.kind, date, r.id)}&open=1`;
}
