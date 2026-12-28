import {
  LEAVE_STEP_MINUTES,
  dayMinutesOf,
  overtimeGeneralInput,
  type OvertimeGeneralInput,
  type OvertimeRequest,
} from "@leave-flow/shared";
import { useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { Link } from "react-router";
import { ApiRequestError, errorMessage } from "../../lib/api.ts";
import { useMe } from "../../lib/auth.tsx";
import { localToday } from "../../lib/format.ts";
import { invalidateLeaveData, useEmployees } from "../../lib/queries.ts";
import { DateInput, TimeSelect, allDayTimes } from "../form/index.tsx";
import { LeaveAmountInput } from "../masters/LeaveAmountInput.tsx";
import {
  Button,
  Callout,
  ColorDot,
  EmptyState,
  Field,
  Modal,
  Spinner,
  TextInput,
  Textarea,
  useGuardedClose,
  useToast,
} from "../ui/index.tsx";
import { overtimeApi, useAccrualTypes } from "./api.ts";
import { EmployeeChecklist } from "./EmployeeChecklist.tsx";
import { AccrualTypeSelect, CategoryRadios, FieldGroup } from "./FieldGroup.tsx";
import { dotDate, withJosa } from "./labels.ts";
import "./overtime.css";

const TIMES = allDayTimes();

type ErrorKey = "employeeIds" | "leaveTypes" | "period" | "minutes" | "categoryOther" | "other";

const validMinutes = (m: number) => m >= LEAVE_STEP_MINUTES && m % LEAVE_STEP_MINUTES === 0;

/** 일반 시간외근무 신청서 작성·수정 */
export function GeneralOvertimeEditor({
  request,
  onClose,
  onSaved,
}: {
  request: OvertimeRequest | null;
  onClose: () => void;
  /** 저장 성공 직후 (닫기 전) 저장된 신청서로 호출 */
  onSaved?: (saved: OvertimeRequest) => void;
}) {
  const me = useMe();
  const qc = useQueryClient();
  const toast = useToast();
  const employees = useEmployees(true);
  const accrual = useAccrualTypes();
  const today = localToday();

  const initialIds = request?.targets.map((t) => t.employeeId) ?? [];
  const storedTarget = (id: number) => request?.targets.find((t) => t.employeeId === id);
  const [employeeIds, setEmployeeIds] = useState<number[]>(initialIds);
  /** 직원별 적립 종류·금일발생(분) (대상에서 뺐다가 다시 넣으면 넣은 값이 그대로 남음) */
  const [leaveTypeIds, setLeaveTypeIds] = useState<Record<number, number | null>>(() =>
    Object.fromEntries(request?.targets.map((t) => [t.employeeId, t.leaveTypeId]) ?? []),
  );
  const [minutesOf, setMinutesOf] = useState<Record<number, number>>(() =>
    Object.fromEntries(request?.targets.map((t) => [t.employeeId, t.minutes]) ?? []),
  );
  const [startDate, setStartDate] = useState(request?.workStartAt?.slice(0, 10) ?? today);
  const [startTime, setStartTime] = useState(request?.workStartAt?.slice(11, 16) ?? "");
  const [endDate, setEndDate] = useState(request?.workEndAt?.slice(0, 10) ?? today);
  const [endTime, setEndTime] = useState(request?.workEndAt?.slice(11, 16) ?? "");
  const [cumulativeNote, setCumulativeNote] = useState(request?.cumulativeNote ?? "");
  const [category, setCategory] = useState<"official_event" | "special_work" | "other">(
    request?.category === "official_event" || request?.category === "other" ? request.category : "special_work",
  );
  const [categoryOther, setCategoryOther] = useState(request?.categoryOther ?? "");
  const [workDetails, setWorkDetails] = useState(request?.workDetails ?? "");
  /** 제출일 ("" = 미제출, 출력할 때 정함). 새 신청서는 오늘이 기본, 미제출 신청서를 수정할 때는 빈 칸 그대로 */
  const storedSubmittedOn = request?.submittedOn ?? "";
  const [submittedOn, setSubmittedOn] = useState(request ? storedSubmittedOn : today);
  const [showErrors, setShowErrors] = useState(false);
  const [saving, setSaving] = useState(false);
  const requestClose = useGuardedClose(
    {
      employeeIds,
      leaveTypeIds,
      minutesOf,
      startDate,
      startTime,
      endDate,
      endTime,
      cumulativeNote,
      category,
      categoryOther,
      workDetails,
      submittedOn,
    },
    onClose,
    saving,
  );

  // 새로 고를 수 있는 직원은 활성 직원만 (수정 중이면 원래 대상은 그대로 보여 줌)
  const choices = (employees.data ?? []).filter((e) => e.active || initialIds.includes(e.id));
  // 대상 직원 (고른 순서)
  const selected = employeeIds.flatMap((id) => choices.filter((e) => e.id === id));
  // 1일: 원래 대상은 저장할 때 값 (서버도 그대로 둠), 새로 고른 직원은 지금 하루 근무시간
  const dayOf = (e: (typeof choices)[number]) => storedTarget(e.id)?.dayMinutes ?? dayMinutesOf(e);

  const validate = (): { input: OvertimeGeneralInput | null; errors: Partial<Record<ErrorKey, string>> } => {
    const errors: Partial<Record<ErrorKey, string>> = {};
    if (!startDate || !startTime || !endDate || !endTime) errors.period = "근무 시작·종료 일시를 선택하세요.";
    const parsed = overtimeGeneralInput.safeParse({
      kind: "general",
      targets: employeeIds.map((employeeId) => ({
        employeeId,
        leaveTypeId: leaveTypeIds[employeeId] ?? null,
        minutes: minutesOf[employeeId] ?? 0,
      })),
      workStartAt: `${startDate}T${startTime}`,
      workEndAt: `${endDate}T${endTime}`,
      cumulativeNote,
      category,
      categoryOther,
      workDetails,
      submittedOn: submittedOn || undefined,
    });
    if (!parsed.success) {
      for (const issue of parsed.error.issues) {
        const key = issue.path[0];
        const field: ErrorKey =
          key === "targets"
            ? issue.path[2] === "leaveTypeId"
              ? "leaveTypes"
              : issue.path[2] === "minutes"
                ? "minutes"
                : "employeeIds"
            : key === "categoryOther"
              ? "categoryOther"
              : key === "workStartAt" || key === "workEndAt"
                ? "period"
                : "other";
        errors[field] ??= issue.message;
      }
    }
    return { input: parsed.success && !errors.period ? parsed.data : null, errors };
  };
  const { errors } = validate();
  const shown = showErrors ? errors : {};

  const changeStartDate = (v: string) => {
    // 종료일이 시작일과 같았거나 더 이르면 함께 옮김
    setEndDate((prev) => (!prev || prev === startDate || prev < v ? v : prev));
    setStartDate(v);
  };

  const save = async () => {
    setShowErrors(true);
    const { input, errors: errs } = validate();
    if (!input) {
      if (errs.other) toast(errs.other, "error");
      return;
    }
    setSaving(true);
    try {
      const saved = request
        ? await overtimeApi.update(request.id, input, request.updatedAt)
        : await overtimeApi.create(input);
      void invalidateLeaveData(qc);
      toast(
        request
          ? "수정했습니다. 적립된 휴가도 함께 수정했습니다."
          : `저장했습니다. ${withJosa(accrual.namesOf(saved.targets) || "휴가", "이", "가")} 적립되었습니다. 상세 화면에서 출력할 수 있습니다.`,
      );
      onSaved?.(saved);
      onClose();
    } catch (err) {
      // 다른 사람이 먼저 고친 경우 등: 다시 열면 최신 내용이 보이게
      if (err instanceof ApiRequestError && err.status === 409) void invalidateLeaveData(qc);
      toast(errorMessage(err), "error");
      setSaving(false);
    }
  };

  return (
    <Modal
      open
      size="lg"
      title={request ? "시간외근무 신청서 수정" : "시간외근무 신청서 작성"}
      onClose={requestClose}
      footer={
        <>
          <Button onClick={requestClose} disabled={saving}>
            닫기
          </Button>
          <Button variant="primary" onClick={save} disabled={saving}>
            {saving ? "저장 중…" : "저장"}
          </Button>
        </>
      }
    >
      <div className="stack">
        {request ? (
          <Callout tone="info">
            {request.submittedOn ? `${dotDate(request.submittedOn)}에 제출된 신청서입니다. ` : ""}저장하면 적립된{" "}
            {accrual.namesOf(request.targets) || "휴가"}도 함께 수정됩니다. (부여일 = 근무일)
          </Callout>
        ) : (
          <Callout tone="info">
            저장하면 바로 대상자마다 고른 휴가 종류로 적립됩니다. (부여일 = 근무일)
          </Callout>
        )}

        <FieldGroup
          label="대상 직원"
          required
          error={shown.employeeIds}
          hint="여러 명이면 근무시간은 모두 같고, 적립할 휴가 종류와 금일발생은 사람마다 넣습니다."
        >
          {employees.isPending ? (
            <Spinner />
          ) : choices.length === 0 ? (
            <EmptyState title="등록된 직원이 없습니다.">
              {me.isAdmin ? (
                <Link to="/admin/employees">관리 &gt; 직원에서 먼저 등록하세요.</Link>
              ) : (
                "관리자에게 등록을 요청하세요."
              )}
            </EmptyState>
          ) : (
            <EmployeeChecklist
              employees={choices}
              selected={employeeIds}
              onChange={setEmployeeIds}
              invalid={!!shown.employeeIds}
            />
          )}
        </FieldGroup>
        {selected.length > 0 && (
          <FieldGroup
            label="적립할 휴가 종류 · 금일발생"
            required
            error={shown.leaveTypes ?? shown.minutes}
            hint="대상 직원마다 그 직원에게 적용되는 종류를 고르고, 금일발생을 10분 단위로 직접 넣습니다. (1일 = 그 직원의 하루 근무시간, 근무시간에서 자동 계산하지 않음)"
          >
            <div className="ot-agent-list">
              {selected.map((e) => (
                <div key={e.id} className="ot-agent">
                  <span className="ot-type-name">
                    <ColorDot color={e.color} />
                    <span>{e.name}</span>
                  </span>
                  <AccrualTypeSelect
                    name={e.name}
                    options={accrual.optionsFor(e, storedTarget(e.id)?.leaveTypeId)}
                    value={leaveTypeIds[e.id] ?? null}
                    onChange={(id) => setLeaveTypeIds((prev) => ({ ...prev, [e.id]: id }))}
                    invalid={!!shown.leaveTypes && !leaveTypeIds[e.id]}
                  />
                  <LeaveAmountInput
                    value={minutesOf[e.id] ?? 0}
                    onChange={(m) => setMinutesOf((prev) => ({ ...prev, [e.id]: m }))}
                    dayMinutes={dayOf(e)}
                    invalid={!!shown.minutes && !validMinutes(minutesOf[e.id] ?? 0)}
                    ariaLabel={`${e.name} 금일발생`}
                  />
                </div>
              ))}
            </div>
          </FieldGroup>
        )}

        <FieldGroup label="근무시간" required error={shown.period}>
          <div className="ot-period">
            <div className="ot-when">
              <span className="ot-when-label">시작</span>
              <div className="dt-box">
                <DateInput value={startDate} onChange={changeStartDate} ariaLabel="근무 시작일" invalid={!!shown.period} />
                <TimeSelect value={startTime} onChange={setStartTime} options={TIMES} ariaLabel="근무 시작 시각" invalid={!!shown.period} />
              </div>
            </div>
            <span className="ot-period-sep">~</span>
            <div className="ot-when">
              <span className="ot-when-label">종료</span>
              <div className="dt-box">
                <DateInput value={endDate} onChange={setEndDate} min={startDate} ariaLabel="근무 종료일" invalid={!!shown.period} />
                <TimeSelect value={endTime} onChange={setEndTime} options={TIMES} ariaLabel="근무 종료 시각" invalid={!!shown.period} />
              </div>
            </div>
          </div>
        </FieldGroup>

        <div className="form-grid">
          <Field label="누적" hint="화면에서만 보관하고 양식에는 출력되지 않습니다.">
            <TextInput value={cumulativeNote} maxLength={100} onChange={(e) => setCumulativeNote(e.target.value)} />
          </Field>
          <Field label="제출일" hint={storedSubmittedOn ? undefined : "비워 두면 출력할 때 정합니다."}>
            {/* 이미 정한 제출일은 비우면 원래 날짜로 */}
            <DateInput value={submittedOn} ariaLabel="제출일" onChange={(v) => setSubmittedOn(v || storedSubmittedOn)} />
          </Field>
        </div>

        <FieldGroup label="상세내용" required error={shown.categoryOther}>
          <div className="ot-category">
            <CategoryRadios
              options={["official_event", "special_work", "other"] as const}
              value={category}
              onChange={setCategory}
            />
            {category === "other" && (
              <TextInput
                value={categoryOther}
                maxLength={30}
                placeholder="기타 내용"
                aria-label="기타 내용"
                aria-invalid={shown.categoryOther ? true : undefined}
                className="ot-category-other"
                onChange={(e) => setCategoryOther(e.target.value)}
              />
            )}
          </div>
        </FieldGroup>

        <Field label="근무내역">
          <Textarea rows={5} maxLength={3000} value={workDetails} onChange={(e) => setWorkDetails(e.target.value)} />
        </Field>
      </div>
    </Modal>
  );
}
