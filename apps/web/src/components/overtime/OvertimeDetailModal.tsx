import { isDateString, needsPrint, needsReprint, type OvertimeRequest } from "@leave-flow/shared";
import { useState } from "react";
import { useNavigate } from "react-router";
import { DocHistory } from "../admin-reports/DocHistory.tsx";
import { DateInput } from "../form/index.tsx";
import "../leave/leave.css";
import { formatDateKo, formatRangeKo, formatTimestamp } from "../../lib/format.ts";
import { useLeaveTypes } from "../../lib/queries.ts";
import { Badge, Button, Modal } from "../ui/index.tsx";
import { KIND_LABEL, categoryText, dotDate, targetAmount, targetDays } from "./labels.ts";

export function OvertimeStatusBadge({ request: r }: { request: OvertimeRequest }) {
  if (r.status === "cancelled") return <Badge tone="danger">취소됨</Badge>;
  if (r.kind !== "general") return <Badge tone="success">{r.accrued ? "적립됨" : "신청"}</Badge>;
  if (!r.submittedOn) {
    return (
      <Badge tone="warning" title="제출일은 수정 창이나 출력 화면에서 정합니다.">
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

/** 출력한 뒤에 수정·복구된 신청서 */
export function OvertimeReprintBadge() {
  return (
    <Badge
      tone="warning"
      title="출력한 뒤에 수정·복구되어 출력한 종이와 내용이 다를 수 있습니다. 결재받은 종이를 고쳐 주세요."
    >
      수정됨
    </Badge>
  );
}

/** 시간외근무 신청서 상세: 수정 / 취소 / 복구 / 출력과 기록 (휴가원 상세와 같은 모양) */
export function OvertimeDetailModal({
  request: r,
  busy,
  onClose,
  onEdit,
  onCancel,
  onRestore,
  onClearNotice,
  onSaveSubmittedOn,
}: {
  request: OvertimeRequest;
  busy: boolean;
  onClose: () => void;
  onEdit: () => void;
  onCancel: () => void;
  onRestore: () => void;
  /** 출력 안 함·출력한 뒤 바뀜 알림 삭제 */
  onClearNotice: () => void;
  /** 제출일 저장. 저장했으면 true */
  onSaveSubmittedOn: (date: string) => Promise<boolean>;
}) {
  const navigate = useNavigate();
  /** 제출일 수정 중이면 입력한 날짜 */
  const [submittedOn, setSubmittedOn] = useState<string | null>(null);
  const leaveTypes = useLeaveTypes(true);
  const typeName = (id: number) => leaveTypes.data?.find((t) => t.id === id)?.name ?? "";
  // 영구 삭제된 직원이 든 신청서는 보기·출력·제출일 수정만 (서버와 같은 규칙)
  const locked = r.targets.some((t) => t.employeeDeleted);
  const empty = <span className="faint">-</span>;

  const footer =
    r.status === "active" ? (
      <>
        {!locked && (
          <Button variant="ghost" className="lf-danger-text" onClick={onCancel} disabled={busy}>
            신청서 취소
          </Button>
        )}
        <span className="spacer" />
        {!locked && (
          <Button onClick={onEdit} disabled={busy}>
            수정
          </Button>
        )}
        <Button variant="primary" onClick={() => navigate(`/print/overtime/${r.id}`)} disabled={busy}>
          출력
        </Button>
      </>
    ) : locked ? undefined : (
      <Button variant="primary" onClick={onRestore} disabled={busy}>
        복구
      </Button>
    );

  return (
    <Modal open title={`${KIND_LABEL[r.kind]} 신청서`} onClose={onClose} closeOnOverlay footer={footer}>
      <div className="lf-detail">
        <div className="lf-detail-who">
          <strong>
            {r.kind === "general"
              ? r.workStartAt && r.workEndAt && formatRangeKo(r.workStartAt, r.workEndAt, true)
              : r.paidOn && `${formatDateKo(r.paidOn, true)} 지급`}
          </strong>
          <span className="spacer" />
          <OvertimeStatusBadge request={r} />
        </div>

        <ul className={["lf-detail-items", r.status === "cancelled" && "is-cancelled"].filter(Boolean).join(" ")}>
          {r.targets.map((t) => (
            <li key={t.employeeId}>
              <span className="lf-detail-type">
                {t.employeeName}
                {t.employeeDeleted && <span className="muted"> (삭제된 직원)</span>}
              </span>
              <span className="lf-detail-range">
                {typeName(t.leaveTypeId)}
                {t.month !== null && ` (${t.month}월 발생)`}
              </span>
              <span className="lf-detail-min">{r.kind === "general" ? targetAmount(t) : `${targetDays(t)}일`}</span>
            </li>
          ))}
        </ul>

        <dl className="lf-dl">
          <dt>상세내용</dt>
          <dd>{categoryText(r)}</dd>
          <dt>근무내역</dt>
          <dd className="lf-pre">{r.workDetails || empty}</dd>
          {r.kind === "general" && (
            <>
              <dt>누적</dt>
              <dd>{r.cumulativeNote || empty}</dd>
              <dt>제출일</dt>
              <dd>
                {!r.submittedOn ? (
                  <span className="faint">아직 없음 (수정 창이나 출력 화면에서 정합니다)</span>
                ) : submittedOn === null ? (
                  <span className="row">
                    {formatDateKo(r.submittedOn, true)}
                    <Button size="sm" onClick={() => setSubmittedOn(r.submittedOn)} disabled={busy}>
                      수정
                    </Button>
                  </span>
                ) : (
                  <span className="row">
                    <DateInput value={submittedOn} onChange={setSubmittedOn} ariaLabel="제출일" />
                    <Button
                      size="sm"
                      variant="primary"
                      onClick={async () => {
                        if (await onSaveSubmittedOn(submittedOn)) setSubmittedOn(null);
                      }}
                      disabled={busy || !isDateString(submittedOn)}
                    >
                      저장
                    </Button>
                    <Button size="sm" onClick={() => setSubmittedOn(null)} disabled={busy}>
                      취소
                    </Button>
                  </span>
                )}
              </dd>
            </>
          )}
          <dt>최근 출력</dt>
          <dd className="row wrap">
            {r.lastPrintedAt ? formatTimestamp(r.lastPrintedAt) : <span className="faint">출력 안 함</span>}
            {needsReprint(r) && <OvertimeReprintBadge />}
            {(needsPrint(r) || needsReprint(r)) && (
              <Button size="sm" onClick={onClearNotice} disabled={busy}>
                알림 삭제
              </Button>
            )}
          </dd>
          {r.cancelledAt && (
            <>
              <dt>취소일시</dt>
              <dd>{formatTimestamp(r.cancelledAt)}</dd>
            </>
          )}
        </dl>

        <DocHistory entity="overtime_request" entityId={r.id} />
      </div>
    </Modal>
  );
}
