import { useQuery } from "@tanstack/react-query";
import {
  dayMinutesOf,
  formatDotDate,
  formatLeaveMinutes,
  type BalanceRow,
  type LeaveType,
  type LeaveTypeInput,
  type LeaveTypeRuleChange,
} from "@leave-flow/shared";
import { api } from "../../lib/api.ts";
import { Button, Callout, ErrorText, Modal, Spinner } from "../ui/index.tsx";
import { BALANCE_MODE_LABELS, balanceModeText } from "./labels.ts";
import "./masters.css";

const ruleText = (t: Parameters<typeof balanceModeText>[0]) =>
  `${BALANCE_MODE_LABELS[t.balanceMode].name} (${balanceModeText(t)})`;

/** 잔여 + 소멸 예정 (차감하지 않으면 "-") */
function BalanceCell({ row, dayMinutes }: { row: BalanceRow; dayMinutes: number }) {
  const { remainingMinutes: left, nextExpiry } = row;
  return (
    <td>
      <div className={["rule-change-left num", (left ?? 0) < 0 && "is-negative"].filter(Boolean).join(" ")}>
        {left === null ? "-" : formatLeaveMinutes(left, dayMinutes)}
      </div>
      {nextExpiry && (
        <div className="rule-change-expiry num">
          {formatDotDate(nextExpiry.date)} 소멸 {formatLeaveMinutes(nextExpiry.minutes, dayMinutes)}
        </div>
      )}
    </td>
  );
}

/** 기록이 있는 휴가 종류의 잔여 방식을 바꾸기 전 확인: 잔여나 소멸 예정이 달라지는 직원의 지금·바꾼 뒤 */
export function LeaveTypeRuleChangeModal({
  leaveType,
  input,
  saving,
  onConfirm,
  onClose,
}: {
  leaveType: LeaveType;
  /** 저장할 값 (leaveTypeInput 으로 검사한 것) */
  input: LeaveTypeInput;
  saving: boolean;
  onConfirm: () => void;
  onClose: () => void;
}) {
  const preview = useQuery({
    queryKey: ["rule-preview", leaveType.id, input],
    queryFn: () => api.post<LeaveTypeRuleChange[]>(`/api/leave-types/${leaveType.id}/rule-preview`, input),
    gcTime: 0,
  });
  const close = () => {
    if (!saving) onClose();
  };

  return (
    <Modal
      open
      title="잔여 방식 변경 확인"
      onClose={close}
      footer={
        <>
          <Button onClick={close} disabled={saving}>
            돌아가기
          </Button>
          <Button variant="primary" disabled={!preview.data || saving} onClick={onConfirm}>
            {saving ? "저장 중…" : "바꾸고 저장"}
          </Button>
        </>
      }
    >
      <div className="stack">
        <p>
          <strong>{leaveType.name}</strong>: {ruleText(leaveType)} → <strong>{ruleText(input)}</strong>
        </p>
        <Callout tone="warning">
          지난 기록까지 새 방식으로 다시 계산합니다. 이미 낸 휴가원의 휴가현황 숫자도 달라질 수 있고, 출력한 휴가원은
          목록에 &lsquo;휴가현황 바뀜&rsquo;으로 표시됩니다. 부여·사용 기록은 그대로 두므로, 원래 방식으로 되돌리면 잔여도
          되돌아옵니다.
        </Callout>
        {preview.error ? (
          <ErrorText error={preview.error} />
        ) : !preview.data ? (
          <Spinner />
        ) : preview.data.length === 0 ? (
          <p>오늘 기준으로 잔여나 소멸 예정이 달라지는 직원이 없습니다.</p>
        ) : (
          <>
            <p>
              오늘 기준으로 잔여나 소멸 예정이 달라지는 직원 <strong>{preview.data.length}명</strong>
            </p>
            <div className="table-wrap">
              <table className="table">
                <thead>
                  <tr>
                    <th>직원</th>
                    <th>지금 잔여</th>
                    <th>바꾼 뒤 잔여</th>
                  </tr>
                </thead>
                <tbody>
                  {preview.data.map(({ employee, before, after }) => (
                    <tr key={employee.id}>
                      <td>
                        {employee.name}
                        {!employee.active && " (비활성)"}
                        <div className="rule-change-expiry">{employee.department}</div>
                      </td>
                      <BalanceCell row={before} dayMinutes={dayMinutesOf(employee)} />
                      <BalanceCell row={after} dayMinutes={dayMinutesOf(employee)} />
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </>
        )}
      </div>
    </Modal>
  );
}
