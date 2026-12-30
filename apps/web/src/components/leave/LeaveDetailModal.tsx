import { useQueryClient } from "@tanstack/react-query";
import {
  dayMinutesOf,
  formatLeaveMinutes,
  isDateString,
  needsPrint,
  needsReprint,
  type LeaveRequest,
  type LeaveSaveResult,
} from "@leave-flow/shared";
import { useState } from "react";
import { useNavigate } from "react-router";
import { DocHistory } from "../admin-reports/DocHistory.tsx";
import { DateInput } from "../form/index.tsx";
import { Badge, Button, ColorDot, ErrorText, Modal, Spinner, useConfirm, useToast } from "../ui/index.tsx";
import { api, errorMessage } from "../../lib/api.ts";
import { canManageLeaveOf, useMe } from "../../lib/auth.tsx";
import { currentYear, formatDateKo, formatRangeKo, formatTimestamp } from "../../lib/format.ts";
import { invalidateLeaveData, qk } from "../../lib/queries.ts";
import { requestPeriods, useLeaveRequest } from "./leaveQueries.ts";
import { ReprintBadge } from "./ReprintBadge.tsx";
import "./leave.css";

/** 휴가기간. 올해가 아닌 날이 있으면 연도도 */
function rangeText(p: { startAt: string; endAt: string }): string {
  const thisYear = String(currentYear());
  return formatRangeKo(p.startAt, p.endAt, !p.startAt.startsWith(thisYear) || !p.endAt.startsWith(thisYear));
}

function periodsText(r: LeaveRequest): string {
  return requestPeriods(r).map((p) => `${p.typeName} ${rangeText(p)}`).join("\n");
}

/** 휴가원 상세: 수정 / 취소 / 복구 / 출력 / 영구 삭제(취소된 휴가원). 일반 계정은 다른 직원의 휴가원은 보기·출력만 */
export function LeaveDetailModal({
  requestId,
  onClose,
  onEdit,
}: {
  requestId: number;
  onClose: () => void;
  onEdit: (request: LeaveRequest) => void;
}) {
  const { data: r, isPending, error } = useLeaveRequest(requestId);
  const [busy, setBusy] = useState(false);
  /** 제출일 수정 중이면 입력한 날짜 */
  const [appliedOn, setAppliedOn] = useState<string | null>(null);
  const qc = useQueryClient();
  const confirm = useConfirm();
  const toast = useToast();
  const navigate = useNavigate();
  const me = useMe();
  // 일반 계정은 본인 휴가원만 수정·취소·복구·제출일 수정 (출력은 모두), 영구 삭제는 관리자만 (서버와 같은 규칙)
  const canManage = r !== undefined && canManageLeaveOf(me, r.employeeId);

  const run = async (path: "cancel" | "restore", done: string) => {
    setBusy(true);
    try {
      const res = await api.post<LeaveSaveResult>(`/api/leave-requests/${requestId}/${path}`);
      qc.setQueryData(qk.leaveRequest(requestId), res.request);
      void invalidateLeaveData(qc);
      toast(done);
      if (res.warnings.length) toast(res.warnings.map((w) => w.message).join("\n"), "warning");
    } catch (err) {
      toast(errorMessage(err), "error");
    } finally {
      setBusy(false);
    }
  };

  // 제출일만 수정 (항목·근무 일정은 그대로). 잔여 기준일·낸 순서가 바뀜
  const saveAppliedOn = async (req: LeaveRequest, date: string) => {
    setBusy(true);
    try {
      const res = await api.put<LeaveSaveResult>(`/api/leave-requests/${requestId}/applied-on`, {
        appliedOn: date,
        baseUpdatedAt: req.updatedAt,
      });
      qc.setQueryData(qk.leaveRequest(requestId), res.request);
      void invalidateLeaveData(qc);
      setAppliedOn(null);
      toast("제출일을 수정했습니다.");
      if (res.warnings.length) toast(res.warnings.map((w) => w.message).join("\n"), "warning");
    } catch (err) {
      toast(errorMessage(err), "error");
    } finally {
      setBusy(false);
    }
  };

  const cancel = async (req: LeaveRequest) => {
    const ok = await confirm({
      title: "휴가원을 취소할까요?",
      message: `${req.employeeName}\n${periodsText(req)}\n\n기록은 남고 잔여량은 되돌아갑니다. 휴가원 목록의 필터에서 '취소된 것 포함'을 켜면 나중에 복구할 수 있습니다.`,
      confirmLabel: "휴가원 취소",
      cancelLabel: "닫기",
      danger: true,
    });
    if (ok) await run("cancel", "휴가원을 취소했습니다.\n휴가원 목록의 필터에서 '취소된 것 포함'을 켜면 복구할 수 있습니다.");
  };

  const restore = async (req: LeaveRequest) => {
    const ok = await confirm({
      title: "휴가원을 복구할까요?",
      message: `${req.employeeName}\n${periodsText(req)}\n\n다시 신청 상태가 되고 사용 시간을 지금 공휴일·휴무일 기준으로 다시 계산합니다.`,
      confirmLabel: "복구",
      cancelLabel: "닫기",
    });
    if (ok) await run("restore", "휴가원을 복구했습니다.");
  };

  // 결재받은 종이를 고쳤는지(출력하지 않았으면 출력할 필요가 없는지) 확인받고 알림을 지움 (서버와 같이 본인·관리자만)
  const clearNotice = async (req: LeaveRequest) => {
    const unprinted = needsPrint(req);
    const ok = await confirm({
      title: unprinted ? "출력하지 않아도 되는 휴가원인가요?" : "결재받은 휴가원을 수정했나요?",
      message: `${req.employeeName}\n${periodsText(req)}\n\n${
        unprinted
          ? "출력할 필요가 없으면 '출력 안 함' 알림을 삭제합니다. 휴가원은 그대로 남습니다.\n삭제한 뒤에 휴가원을 수정하면 알림이 다시 나옵니다."
          : "출력한 종이에 바뀐 내용을 고쳐 적었는지 확인하세요. 고쳤으면 알림을 삭제합니다.\n삭제한 뒤에 내용이 또 바뀌면 알림이 다시 나옵니다."
      }\n내 알림에서만 사라지고, 다른 사람의 알림은 그대로 남습니다.`,
      confirmLabel: "알림 삭제",
      cancelLabel: "닫기",
      danger: true,
    });
    if (!ok) return;
    setBusy(true);
    try {
      const after = await api.post<LeaveRequest>(`/api/leave-requests/${requestId}/clear-notice`, {
        baseUpdatedAt: req.updatedAt,
      });
      qc.setQueryData(qk.leaveRequest(requestId), after);
      void invalidateLeaveData(qc);
      toast("알림을 삭제했습니다.");
    } catch (err) {
      toast(errorMessage(err), "error");
    } finally {
      setBusy(false);
    }
  };

  const purge = async (req: LeaveRequest) => {
    const ok = await confirm({
      title: "휴가원을 영구 삭제할까요?",
      message: `${req.employeeName}
${periodsText(req)}

되돌릴 수 없습니다. 출력 기록도 함께 지워지고, 지우기 직전에 자동으로 백업을 만듭니다.`,
      confirmLabel: "영구 삭제",
      cancelLabel: "닫기",
      danger: true,
    });
    if (!ok) return;
    setBusy(true);
    try {
      await api.post<void>(`/api/leave-requests/${requestId}/delete`);
      toast("휴가원을 영구 삭제했습니다.");
      onClose();
      qc.removeQueries({ queryKey: qk.leaveRequest(requestId) });
      void invalidateLeaveData(qc);
    } catch (err) {
      toast(errorMessage(err), "error");
      setBusy(false);
    }
  };
  const purgeButton = (req: LeaveRequest) =>
    me.isAdmin && (
      <Button variant="ghost" className="lf-danger-text" onClick={() => purge(req)} disabled={busy}>
        영구 삭제
      </Button>
    );

  // 영구 삭제된 직원의 휴가원은 보기·출력·제출일 수정·영구 삭제만, 삭제된 종류가 든 휴가원은 수정만 막음 (서버와 같은 규칙)
  const footer = r && canManage ? (
    r.employeeDeleted ? (
      <>
        {purgeButton(r)}
        <span className="spacer" />
        {r.status === "active" && (
          <Button variant="primary" onClick={() => navigate(`/print/leave/${r.id}`)}>
            출력
          </Button>
        )}
      </>
    ) : r.status === "active" ? (
      <>
        <Button variant="ghost" className="lf-danger-text" onClick={() => cancel(r)} disabled={busy}>
          휴가원 취소
        </Button>
        <span className="spacer" />
        {!r.items.some((i) => i.leaveTypeDeleted) && (
          <Button onClick={() => onEdit(r)} disabled={busy}>
            수정
          </Button>
        )}
        <Button variant="primary" onClick={() => navigate(`/print/leave/${r.id}`)} disabled={busy}>
          출력
        </Button>
      </>
    ) : (
      <>
        {purgeButton(r)}
        <span className="spacer" />
        <Button variant="primary" onClick={() => restore(r)} disabled={busy}>
          복구
        </Button>
      </>
    )
  ) : r?.status === "active" ? (
    // 다른 직원의 휴가원: 출력만
    <Button variant="primary" onClick={() => navigate(`/print/leave/${r.id}`)}>
      출력
    </Button>
  ) : undefined;

  return (
    <Modal open title="휴가원" onClose={onClose} closeOnOverlay footer={footer}>
      {isPending ? (
        <Spinner />
      ) : error ? (
        <ErrorText error={error} />
      ) : (
        <div className="lf-detail">
          <div className="lf-detail-who">
            <ColorDot color={r.color} />
            <strong>{r.employeeName}</strong>
            {r.department && <span className="muted">{r.department}</span>}
            {r.employeeDeleted && <Badge>삭제된 직원</Badge>}
            <span className="spacer" />
            {r.noDeduct && <Badge title="이 휴가원의 사용은 잔여에서 빼지 않습니다.">미차감</Badge>}
            {r.status === "active" ? <Badge tone="accent">신청</Badge> : <Badge tone="danger">취소됨</Badge>}
          </div>

          <ul className={["lf-detail-items", r.status === "cancelled" && "is-cancelled"].filter(Boolean).join(" ")}>
            {requestPeriods(r).map((p) => (
              <li key={p.key}>
                <span className="lf-detail-type">
                  {p.typeName}
                  {p.items.some((i) => i.leaveTypeDeleted) && <span className="muted"> (삭제된 종류)</span>}
                </span>
                <span className="lf-detail-range">{rangeText(p)}</span>
                <span className="lf-detail-min">{formatLeaveMinutes(p.minutes, dayMinutesOf(r))}</span>
              </li>
            ))}
          </ul>

          <dl className="lf-dl">
            <dt>휴가사유</dt>
            <dd>{r.reason || <span className="faint">-</span>}</dd>
            <dt>비상연락</dt>
            <dd>{r.emergencyContact || <span className="faint">-</span>}</dd>
            <dt>업무인계</dt>
            <dd className="lf-pre">{r.handoverNote || <span className="faint">-</span>}</dd>
            <dt>제출일</dt>
            <dd>
              {appliedOn === null ? (
                <span className="row">
                  {formatDateKo(r.appliedOn, true)}
                  {canManage && (
                    <Button
                      size="sm"
                      onClick={() => setAppliedOn(r.appliedOn)}
                      disabled={busy}
                      title="휴가현황(잔여)은 제출일 기준으로 계산합니다. 항목·근무 일정은 바뀌지 않습니다."
                    >
                      수정
                    </Button>
                  )}
                </span>
              ) : (
                <span className="row">
                  <DateInput value={appliedOn} onChange={setAppliedOn} ariaLabel="제출일" />
                  <Button
                    size="sm"
                    variant="primary"
                    onClick={() => saveAppliedOn(r, appliedOn)}
                    disabled={busy || !isDateString(appliedOn)}
                  >
                    저장
                  </Button>
                  <Button size="sm" onClick={() => setAppliedOn(null)} disabled={busy}>
                    취소
                  </Button>
                </span>
              )}
            </dd>
            <dt>최근 출력</dt>
            <dd className="row wrap">
              {r.lastPrintedAt ? formatTimestamp(r.lastPrintedAt) : <span className="faint">출력 안 함</span>}
              {(needsPrint(r) || needsReprint(r) || r.printChanged) && (
                <>
                  <ReprintBadge request={r} detail />
                  {canManage && (
                    <Button size="sm" onClick={() => clearNotice(r)} disabled={busy}>
                      알림 삭제
                    </Button>
                  )}
                </>
              )}
            </dd>
            {r.cancelledAt && (
              <>
                <dt>취소일시</dt>
                <dd>{formatTimestamp(r.cancelledAt)}</dd>
              </>
            )}
          </dl>

          <DocHistory entity="leave_request" entityId={r.id} />
        </div>
      )}
    </Modal>
  );
}
