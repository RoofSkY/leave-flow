import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { backupScheduleInput, type BackupSchedule, type SystemInfo } from "@leave-flow/shared";
import { TimeSelect, allDayTimes } from "../form/index.tsx";
import { Button, Checkbox, ErrorText, Spinner, TextInput, useToast } from "../ui/index.tsx";
import { CloseIcon } from "../ui/icons.tsx";
import { api, errorMessage } from "../../lib/api.ts";
import { qk } from "../../lib/queries.ts";
import "./masters.css";

const TIMES = allDayTimes();

/** 화면에서 고치는 값 (끈 방식의 시간·시각도 다시 켤 때 쓰려고 남겨 둠) */
interface Draft {
  onStart: boolean;
  intervalOn: boolean;
  intervalHours: string;
  timesOn: boolean;
  times: string[];
  keepDays: string;
}

function draftOf(s: BackupSchedule): Draft {
  return {
    onStart: s.onStart,
    intervalOn: s.intervalHours !== null,
    intervalHours: String(s.intervalHours ?? 3),
    timesOn: s.times.length > 0,
    times: s.times.length > 0 ? s.times : ["12:30"],
    keepDays: String(s.keepDays),
  };
}

/** 빈 칸·숫자가 아닌 값은 NaN (검사에서 오류) */
const num = (v: string) => (v.trim() === "" ? NaN : Number(v));

function payloadOf(d: Draft) {
  return {
    onStart: d.onStart,
    intervalHours: d.intervalOn ? num(d.intervalHours) : null,
    times: d.timesOn ? d.times : [],
    keepDays: num(d.keepDays),
  };
}

/** 설정: 자동 백업 방식(시작할 때·일정 시간마다·일정 시각마다, 함께 켤 수 있음)과 보관 일수 (config.json) */
export function BackupScheduleCard() {
  const qc = useQueryClient();
  const toast = useToast();
  const system = useQuery({ queryKey: qk.system(), queryFn: () => api.get<SystemInfo>("/api/system/info") });
  const [draft, setDraft] = useState<Draft | null>(null);
  const saved = system.data?.backupSchedule;
  const form = draft ?? (saved ? draftOf(saved) : null);
  const set = (patch: Partial<Draft>) => form && setDraft({ ...form, ...patch });

  const payload = form ? payloadOf(form) : null;
  const check = payload ? backupScheduleInput.safeParse(payload) : null;
  const errorAt = (key: keyof BackupSchedule) =>
    check && !check.success ? (check.error.issues.find((i) => i.path[0] === key)?.message ?? null) : null;
  const timesError = form?.timesOn && form.times.length === 0 ? "시각을 하나 이상 추가하세요." : errorAt("times");
  const invalid = !check?.success || !!timesError;
  const dirty =
    !!draft && !!saved && (check?.success ? JSON.stringify(check.data) : "") !== JSON.stringify(saved);

  const save = useMutation({
    mutationFn: (s: BackupSchedule) => api.put<BackupSchedule>("/api/system/backup-schedule", s),
    onSuccess: async () => {
      setDraft(null);
      await qc.invalidateQueries({ queryKey: qk.system() });
      toast("자동 백업 설정을 저장했습니다.");
    },
    onError: (err) => toast(errorMessage(err), "error"),
  });

  const nothingOn = form && !form.onStart && !form.intervalOn && !form.timesOn;

  return (
    <section className="card">
      <h2 className="section-title">자동 백업</h2>
      <p className="settings-item-desc">
        켠 방식마다 DB를 백업합니다. 여러 방식을 함께 켤 수 있고, 모두 끄면 자동 백업을 하지 않습니다 ('지금 백업'은 언제나
        됩니다). 저장하면 다시 시작하지 않아도 1분 안에 적용됩니다.
      </p>
      {system.isPending ? (
        <Spinner />
      ) : system.error ? (
        <ErrorText error={system.error} />
      ) : form ? (
        <div className="stack" style={{ gap: 10 }}>
          <div className="stack" style={{ gap: 2 }}>
            <Checkbox label="프로그램이 시작될 때마다" checked={form.onStart} onChange={(v) => set({ onStart: v })} />
            <span className="field-hint">
              PC를 켜거나 프로그램을 다시 시작한 뒤(업데이트·복구 뒤 재시작 포함) 한 번 백업합니다. 다음 시작부터 적용됩니다.
            </span>
          </div>

          <div className="stack" style={{ gap: 2 }}>
            <div className="amount-input">
              <Checkbox label="일정 시간마다" checked={form.intervalOn} onChange={(v) => set({ intervalOn: v })} />
              {form.intervalOn && (
                <>
                  <TextInput
                    type="number"
                    min={1}
                    max={24}
                    inputMode="numeric"
                    className="amount-box"
                    value={form.intervalHours}
                    aria-label="백업 간격 (시간)"
                    aria-invalid={!!errorAt("intervalHours") || undefined}
                    onChange={(e) => set({ intervalHours: e.target.value })}
                  />
                  <span className="muted">시간마다</span>
                </>
              )}
            </div>
            {form.intervalOn && errorAt("intervalHours") && <span className="field-error">{errorAt("intervalHours")}</span>}
            <span className="field-hint">
              마지막 백업('지금 백업' 포함)에서 그 시간(1~24)이 지나면 백업합니다. 프로그램이 켜져 있는 동안만 셉니다.
            </span>
          </div>

          <div className="stack" style={{ gap: 2 }}>
            <Checkbox label="일정 시각마다" checked={form.timesOn} onChange={(v) => set({ timesOn: v })} />
            {form.timesOn && (
              <div className="stack" style={{ gap: 6, paddingLeft: 24, paddingTop: 4 }}>
                {form.times.map((t, i) => (
                  <div key={i} className="amount-input">
                    <div className="settings-time-field">
                      <TimeSelect
                        value={t}
                        options={TIMES}
                        ariaLabel={`백업 시각 ${i + 1}`}
                        onChange={(v) => set({ times: form.times.map((x, j) => (j === i ? v : x)) })}
                      />
                    </div>
                    <Button
                      size="sm"
                      variant="danger"
                      icon
                      title="이 시각 빼기"
                      aria-label={`백업 시각 ${t} 빼기`}
                      onClick={() => set({ times: form.times.filter((_, j) => j !== i) })}
                    >
                      <CloseIcon />
                    </Button>
                  </div>
                ))}
                <div>
                  <Button
                    size="sm"
                    disabled={form.times.length >= 24}
                    onClick={() =>
                      set({
                        times: [
                          ...form.times,
                          // 새 시각은 18:00 (이미 있으면 비어 있는 첫 시각)
                          form.times.includes("18:00") ? (TIMES.find((x) => !form.times.includes(x)) ?? "18:00") : "18:00",
                        ],
                      })
                    }
                  >
                    시각 추가
                  </Button>
                </div>
              </div>
            )}
            {timesError && <span className="field-error">{timesError}</span>}
            <span className="field-hint">
              매일 정한 시각마다 백업합니다. 그 시각에 PC가 꺼져 있었으면 켜진 뒤 바로 한 번 백업합니다 (지나간 시각이 여럿이어도
              한 번).
            </span>
          </div>

          <div className="stack" style={{ gap: 2 }}>
            <div className="amount-input">
              <span className="field-label" style={{ margin: 0 }}>
                백업 파일 보관
              </span>
              <TextInput
                type="number"
                min={0}
                max={3650}
                inputMode="numeric"
                className="amount-box"
                value={form.keepDays}
                aria-label="보관 일수"
                aria-invalid={!!errorAt("keepDays") || undefined}
                onChange={(e) => set({ keepDays: e.target.value })}
              />
              <span className="muted">일</span>
            </div>
            {errorAt("keepDays") && <span className="field-error">{errorAt("keepDays")}</span>}
            <span className="field-hint">
              이 일수보다 오래된 백업 파일(로컬·NAS, 수동 백업 포함)을 다음 백업 때 지웁니다. 0이면 지우지 않습니다.
            </span>
          </div>

          {nothingOn && <span className="field-hint">모든 방식을 끄면 자동 백업을 하지 않습니다.</span>}

          <div className="settings-actions">
            <Button disabled={!draft || save.isPending} onClick={() => setDraft(null)}>
              되돌리기
            </Button>
            <Button
              variant="primary"
              disabled={!dirty || invalid || save.isPending}
              onClick={() => check?.success && save.mutate(check.data)}
            >
              {save.isPending ? "저장 중…" : "저장"}
            </Button>
          </div>
        </div>
      ) : null}
    </section>
  );
}
