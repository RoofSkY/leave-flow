import { useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import {
  GRANT_AHEAD_DAYS,
  dayMinutesOf,
  formatLeaveMinutes,
  leaveTypeAppliesTo,
  localToday,
  ruleGrantInput,
  tenureLabel,
  type DueGrant,
  type GrantRuleStatus,
  type RuleGrantInput,
  type RuleGrantSkipInput,
} from "@leave-flow/shared";
import { Link } from "react-router";
import { api, errorMessage } from "../../lib/api.ts";
import { formatDateKo } from "../../lib/format.ts";
import { invalidateLeaveData, qk, useEmployees, useGrantRules, useLeaveTypes } from "../../lib/queries.ts";
import {
  Badge,
  Button,
  Callout,
  Checkbox,
  ColorDot,
  EmptyState,
  ErrorText,
  Modal,
  Spinner,
  useConfirm,
  useGuardedClose,
  useToast,
} from "../ui/index.tsx";
import { checkInput } from "./formErrors.ts";
import { DayHourInput, minutesToDayHour, type DayHourValue } from "./inputs.tsx";
import "./masters.css";

const idOf = (d: DueGrant) => `${d.employee.id}/${d.leaveTypeId}/${d.key}`;
const refOf = (d: DueGrant) => ({ employeeId: d.employee.id, leaveTypeId: d.leaveTypeId, key: d.key, dueOn: d.dueOn });

type Action =
  | { path: "grant"; body: RuleGrantInput }
  | { path: "skip"; body: RuleGrantSkipInput }
  | { path: "seen"; body: { grantIds: number[] } };

/** 부여 규칙에 따른 부여: 할 부여를 고르고 양을 고쳐 부여하거나 건너뜀 + 자동으로 부여한 것 확인 */
export function RuleGrantsModal({ onClose }: { onClose: () => void }) {
  const qc = useQueryClient();
  const toast = useToast();
  const confirm = useConfirm();
  const status = useGrantRules();
  const employees = useEmployees();
  const leaveTypes = useLeaveTypes();
  const today = localToday();
  /** 직접 고친 선택·양 (고치지 않은 줄은 부여일이 된 것만 선택, 양은 규칙대로) */
  const [checks, setChecks] = useState<Record<string, boolean>>({});
  const [amounts, setAmounts] = useState<Record<string, DayHourValue>>({});
  const [errors, setErrors] = useState<Record<string, string>>({});

  const { auto = false, due = [], unseen = [] } = status.data ?? {};
  const isChecked = (d: DueGrant) => checks[idOf(d)] ?? d.dueOn <= today;
  const amountOf = (d: DueGrant) => amounts[idOf(d)] ?? minutesToDayHour(d.minutes, dayMinutesOf(d.employee));
  const picked = due.filter(isChecked);

  const ruledTypes = (leaveTypes.data ?? []).filter((t) => t.grantRules.length > 0);
  const unknown = (employees.data ?? []).filter(
    (e) => e.hiredOn === null && ruledTypes.some((t) => leaveTypeAppliesTo(t, e)),
  );

  const act = useMutation({
    mutationFn: ({ path, body }: Action) => api.post<GrantRuleStatus>(`/api/grant-rules/${path}`, body),
    onSuccess: async (s, { path, body }) => {
      const n = "items" in body ? body.items.length : body.grantIds.length;
      toast(
        path === "grant" ? `${n}건을 부여했습니다.` : path === "skip" ? `${n}건을 건너뛰었습니다.` : "자동으로 부여한 휴가를 확인했습니다.",
      );
      qc.setQueryData(qk.grantRules(), s);
      setErrors({});
      setAmounts((a) => Object.fromEntries(s.due.flatMap((d) => (a[idOf(d)] ? [[idOf(d), a[idOf(d)]!]] : []))));
      if (s.due.length === 0 && s.unseen.length === 0) onClose();
      await invalidateLeaveData(qc);
    },
    onError: (err) => {
      toast(errorMessage(err), "error");
      void qc.invalidateQueries({ queryKey: qk.grantRules() });
    },
  });
  const requestClose = useGuardedClose(amounts, onClose, act.isPending);

  const grant = () => {
    const lineErrors: Record<string, string> = {};
    const items: RuleGrantInput["items"] = [];
    for (const d of picked) {
      const { days, hours, minutes } = amountOf(d);
      const r = checkInput(ruleGrantInput.shape.items.element, {
        ...refOf(d),
        days: days || 0,
        hours: hours || 0,
        minutes: minutes || 0,
      });
      if (r.ok) items.push(r.data);
      else lineErrors[idOf(d)] = Object.values(r.errors)[0] ?? "부여량이 올바르지 않습니다.";
    }
    setErrors(lineErrors);
    if (Object.keys(lineErrors).length === 0) act.mutate({ path: "grant", body: { items } });
  };

  const skip = async () => {
    const lines = picked.slice(0, 10).map((d) => `${d.employee.name} ${d.leaveTypeName} (${formatDateKo(d.dueOn, true)})`);
    const ok = await confirm({
      title: `${picked.length}건 건너뛰기`,
      message: `아래 부여를 하지 않고 목록에서 뺄까요?\n다시 나오지 않으므로, 나중에 필요하면 [부여 추가]로 직접 넣어야 합니다.\n\n${lines.join("\n")}${picked.length > lines.length ? `\n외 ${picked.length - lines.length}건` : ""}`,
      confirmLabel: "건너뛰기",
      danger: true,
    });
    if (ok) act.mutate({ path: "skip", body: { items: picked.map(refOf) } });
  };

  return (
    <Modal
      open
      size="lg"
      title="규칙으로 부여"
      onClose={() => void requestClose()}
      footer={
        <>
          <Button onClick={() => void requestClose()} disabled={act.isPending}>
            닫기
          </Button>
          {due.length > 0 && (
            <>
              <Button disabled={picked.length === 0 || act.isPending} onClick={() => void skip()}>
                건너뛰기
              </Button>
              <Button variant="primary" disabled={picked.length === 0 || act.isPending} onClick={grant}>
                {act.isPending ? "저장 중…" : picked.length > 0 ? `${picked.length}건 부여` : "부여"}
              </Button>
            </>
          )}
        </>
      }
    >
      {status.error ? (
        <ErrorText error={status.error} />
      ) : status.isPending ? (
        <Spinner />
      ) : (
        <div className="stack">
          {unseen.length > 0 && (
            <section>
              <div className="rule-grants-head">
                <h3 className="section-title">자동으로 부여한 휴가 {unseen.length}건</h3>
                <Button
                  size="sm"
                  disabled={act.isPending}
                  onClick={() => act.mutate({ path: "seen", body: { grantIds: unseen.map((u) => u.grant.id) } })}
                >
                  확인했습니다
                </Button>
              </div>
              <ul className="rule-list">
                {unseen.map(({ employee: e, leaveTypeName, grant: g }) => (
                  <li key={g.id} className="rule-grant">
                    <span className="rule-grant-who">
                      <ColorDot color={e.color} /> {e.name} · {leaveTypeName}
                      <span className="cell-sub">
                        {formatDateKo(g.grantDate, true)} · {g.note}
                      </span>
                    </span>
                    <strong className="num">{formatLeaveMinutes(g.minutes, dayMinutesOf(e))}</strong>
                  </li>
                ))}
              </ul>
              <p className="field-hint">양을 고치거나 지우려면 부여 내역에서 하세요. 지운 부여는 다시 자동으로 넣지 않습니다.</p>
            </section>
          )}
          {due.length > 0 ? (
            <section>
              <div className="rule-grants-head">
                <h3 className="section-title">할 부여 {due.length}건</h3>
                <Checkbox
                  label="모두 선택"
                  checked={picked.length === due.length}
                  onChange={(on) => setChecks(Object.fromEntries(due.map((d) => [idOf(d), on])))}
                />
              </div>
              <ul className="rule-list">
                {due.map((d) => {
                  const id = idOf(d);
                  return (
                    <li key={id} className="rule-grant">
                      <label className="checkbox rule-grant-who">
                        <input
                          type="checkbox"
                          checked={isChecked(d)}
                          onChange={(e) => setChecks((c) => ({ ...c, [id]: e.target.checked }))}
                        />
                        <span>
                          <ColorDot color={d.employee.color} /> {d.employee.name} · {d.leaveTypeName}{" "}
                          {d.dueOn > today && <Badge>예정</Badge>}
                          <span className="cell-sub">
                            {formatDateKo(d.dueOn, true)} · {tenureLabel(d.employee.hiredOn!, d.dueOn)}
                          </span>
                        </span>
                      </label>
                      <DayHourInput
                        value={amountOf(d)}
                        dayMinutes={dayMinutesOf(d.employee)}
                        invalid={!!errors[id]}
                        onChange={(v) => setAmounts((a) => ({ ...a, [id]: v }))}
                      />
                      {errors[id] && <span className="field-error">{errors[id]}</span>}
                    </li>
                  );
                })}
              </ul>
              <p className="field-hint">
                오늘부터 {GRANT_AHEAD_DAYS}일 안에 부여일이 되는 것까지 나옵니다. &lsquo;예정&rsquo;을 미리 부여해도 부여일은
                그대로입니다.
                {auto && " 부여일이 되면 자동으로 들어가므로, 건너뛰거나 양을 고칠 것만 고르세요."}
              </p>
            </section>
          ) : (
            unseen.length === 0 && (
              <EmptyState title="할 부여가 없습니다.">
                <p className="empty-guide">부여일 {GRANT_AHEAD_DAYS}일 전부터 여기에 나옵니다.</p>
              </EmptyState>
            )
          )}
          {unknown.length > 0 && (
            <Callout tone="warning">
              <span>
                입사일이 없어 규칙으로 부여하지 않는 직원이 {unknown.length}명 있습니다: {unknown.map((e) => e.name).join(", ")}.{" "}
                <Link to="/admin/employees">직원</Link>에서 입사일을 넣으세요.
              </span>
            </Callout>
          )}
        </div>
      )}
    </Modal>
  );
}
