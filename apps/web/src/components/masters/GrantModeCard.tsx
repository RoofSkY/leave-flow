import { useId, useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { GRANT_AHEAD_DAYS, localToday, type GrantRuleStatus } from "@leave-flow/shared";
import { api, errorMessage } from "../../lib/api.ts";
import { invalidateLeaveData, qk, useGrantRules } from "../../lib/queries.ts";
import { Button, ErrorText, Spinner, useConfirm, useToast } from "../ui/index.tsx";

const MODES = [
  {
    auto: false,
    label: "확인하고 부여",
    desc: `부여일이 되면 관리자 알림에 나옵니다. 부여 내역의 [규칙으로 부여]에서 양을 고치거나 건너뛴 뒤 부여합니다. (${GRANT_AHEAD_DAYS}일 전부터 미리 부여 가능)`,
  },
  {
    auto: true,
    label: "자동으로 부여",
    desc: "부여일이 되면 바로 부여하고, 부여한 내용을 관리자 알림에 보여 줍니다. PC가 꺼져 있었으면 다음에 켜질 때 부여합니다.",
  },
] as const;

/** 설정: 휴가 종류의 부여 규칙을 확인하고 부여할지, 자동으로 부여할지 */
export function GrantModeCard() {
  const qc = useQueryClient();
  const toast = useToast();
  const confirm = useConfirm();
  const name = useId();
  const status = useGrantRules();
  const [draft, setDraft] = useState<boolean | null>(null);
  const saved = status.data?.auto ?? false;
  const auto = draft ?? saved;
  const dirty = auto !== saved;

  const save = useMutation({
    mutationFn: () => api.put<GrantRuleStatus>("/api/grant-rules/mode", { auto }),
    onSuccess: async (s) => {
      qc.setQueryData(qk.grantRules(), s);
      setDraft(null);
      toast(`부여 방식을 '${s.auto ? "자동으로 부여" : "확인하고 부여"}'로 저장했습니다.`);
      await invalidateLeaveData(qc);
    },
    onError: (err) => toast(errorMessage(err), "error"),
  });

  const submit = async () => {
    const now = (status.data?.due ?? []).filter((d) => d.dueOn <= localToday());
    if (auto && now.length > 0) {
      const ok = await confirm({
        title: "자동으로 부여",
        message: `부여일이 된 휴가 ${now.length}건을 지금 바로 부여합니다. 자동으로 바꿀까요?\n빼거나 양을 고칠 것이 있으면 먼저 부여 내역의 [규칙으로 부여]에서 처리하세요.`,
        confirmLabel: `${now.length}건 부여하고 바꾸기`,
      });
      if (!ok) return;
    }
    save.mutate();
  };

  return (
    <section className="card">
      <h2 className="section-title">부여 규칙의 부여 방식</h2>
      <p className="settings-item-desc">
        휴가 종류에 정한 부여 규칙(근속 기간별 양)의 부여일이 되었을 때 어떻게 할지 고릅니다. 규칙은 관리 &gt; 휴가 종류에서
        정합니다.
      </p>
      {status.error ? (
        <ErrorText error={status.error} />
      ) : status.isPending ? (
        <Spinner />
      ) : (
        <>
          <div className="stack" style={{ gap: 12 }} role="radiogroup" aria-label="부여 방식">
            {MODES.map((m) => (
              <div key={m.label}>
                <label className="checkbox">
                  <input type="radio" name={name} checked={auto === m.auto} onChange={() => setDraft(m.auto)} />
                  <span>{m.label}</span>
                </label>
                <p className="field-hint grant-mode-desc">{m.desc}</p>
              </div>
            ))}
          </div>
          <div className="settings-actions">
            <Button disabled={!dirty || save.isPending} onClick={() => setDraft(null)}>
              되돌리기
            </Button>
            <Button variant="primary" disabled={!dirty || save.isPending} onClick={() => void submit()}>
              {save.isPending ? "저장 중…" : "저장"}
            </Button>
          </div>
        </>
      )}
    </section>
  );
}
