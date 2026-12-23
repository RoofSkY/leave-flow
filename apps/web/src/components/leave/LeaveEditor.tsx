import { useQueryClient } from "@tanstack/react-query";
import {
  LEAVE_STEP_MINUTES,
  WEEKDAY_LABELS,
  dayMinutesOf,
  distinctLeaveTypeLabels,
  formatDotDate,
  formatLeaveMinutes,
  isDateString,
  isTimeString,
  leaveTypeAppliesTo,
  leaveTypeLabel,
  leaveTypeShownUntil,
  parseTime,
  quickRangeTimes,
  selectableLeaveTimes,
  weekdayOf,
  type Employee,
  type LeavePreview,
  type LeaveRequest,
  type LeaveSaveResult,
  type LeaveType,
  type QuickRange,
  type WorkSchedule,
} from "@leave-flow/shared";
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { Link } from "react-router";
import { EmployeeFilterInline, NO_FILTER, filterMatches } from "../form/EmployeeFilter.tsx";
import { DateInput, LeaveTypeSelect, PhoneInput, TimeSelect } from "../form/index.tsx";
import { FieldGroup } from "../masters/inputs.tsx";
import { LeaveAmountInput } from "../masters/LeaveAmountInput.tsx";
import {
  Badge,
  Button,
  Callout,
  Checkbox,
  ColorDot,
  ErrorText,
  Field,
  Modal,
  Spinner,
  TextInput,
  Textarea,
  useConfirm,
  useToast,
} from "../ui/index.tsx";
import { ApiRequestError, api, errorMessage } from "../../lib/api.ts";
import { localToday } from "../../lib/format.ts";
import { useMe } from "../../lib/auth.tsx";
import { invalidateLeaveData, useBalancesAt, useEmployees, useHolidays, useLeaveTypes } from "../../lib/queries.ts";
import type { EditorPrefill } from "./LeaveCalendar.tsx";
import { estimateHandoverLines } from "./leaveQueries.ts";
import "./leave.css";

export type EditorTarget = { mode: "create"; prefill?: EditorPrefill } | { mode: "edit"; request: LeaveRequest };

interface ItemDraft {
  key: number;
  leaveTypeId: number | null;
  startDate: string;
  startTime: string;
  endDate: string;
  endTime: string;
  /** 직접 입력한 사용 시간(분). null = 기간으로 계산 */
  manualMinutes: number | null;
}

interface Draft {
  employeeId: number | null;
  items: ItemDraft[];
  reason: string;
  emergencyContact: string;
  handoverNote: string;
  /** 미차감: 이 휴가원의 사용은 잔여에서 빼지 않음 */
  noDeduct: boolean;
  /** 제출일 (새 휴가원은 오늘이 기본). 잔여·숨김·경고의 기준 */
  appliedOn: string;
}

const MAX_ITEMS = 20;
/** 업무인계가 이 줄 수를 넘으면 출력 시 한 장을 넘을 수 있다고 안내 (항목 1개 기준 약 10줄이 들어감) */
const HANDOVER_HINT_LINES = 10;
const QUICK: [QuickRange, string][] = [
  ["full", "종일"],
  ["am", "오전"],
  ["pm", "오후"],
];

/** 숨김 날짜(특정 날짜·첫 부여 후 기간)가 지난 종류를 그 뒤 날짜에 골랐을 때 */
function dateHiddenMessage(t: LeaveType, lastDay: string): string {
  return `${leaveTypeLabel(t)}은(는) 제출일이 ${formatDotDate(lastDay)}까지인 휴가원에서만 쓸 수 있습니다.`;
}

/** 남은 양이 없으면 숨기는 종류를 골랐는데 제출일에 남은 양이 없을 때 (제출일을 바꾼 때 등) */
function emptyHiddenMessage(t: LeaveType, submitDate: string): string {
  return `${leaveTypeLabel(t)}은(는) 제출일 ${formatDotDate(submitDate)} 기준 남은 양이 없어 쓸 수 없습니다.`;
}

let itemSeq = 0;
function newItem(partial: Partial<ItemDraft> = {}): ItemDraft {
  return {
    key: ++itemSeq,
    leaveTypeId: null,
    startDate: "",
    startTime: "",
    endDate: "",
    endTime: "",
    manualMinutes: null,
    ...partial,
  };
}

function isComplete(it: ItemDraft): boolean {
  return (
    it.leaveTypeId !== null &&
    isDateString(it.startDate) &&
    isDateString(it.endDate) &&
    isTimeString(it.startTime) &&
    isTimeString(it.endTime)
  );
}

/** 직접 입력한 사용 시간이 저장할 수 있는 값인지 (0일 포함, 10분 단위) */
const manualValid = (m: number) => m >= 0 && m % LEAVE_STEP_MINUTES === 0;

/** 직접 입력을 시작할 값: 계산값 (반차 가운데 시각처럼 10분 단위가 아니면 가까운 10분 단위로) */
const roundToStep = (m: number) => Math.max(LEAVE_STEP_MINUTES, Math.round(m / LEAVE_STEP_MINUTES) * LEAVE_STEP_MINUTES);

function toInput(it: ItemDraft) {
  return {
    leaveTypeId: it.leaveTypeId!,
    startAt: `${it.startDate}T${it.startTime}`,
    endAt: `${it.endDate}T${it.endTime}`,
    // 입력 중인 잘못된 값은 미리보기에 보내지 않음 (계산값으로 보임, 저장은 막음)
    manualMinutes: it.manualMinutes !== null && manualValid(it.manualMinutes) ? it.manualMinutes : null,
  };
}

/** 근무 일정 비교용 글 */
const scheduleText = (s: WorkSchedule) => `${s.workDays.join(",")} ${s.workStart}~${s.workEnd}`;

/** 직원을 고르면 비어 있는 시각은 근무시간으로 채우고, 근무시간 밖 시각은 안으로 당김 */
function fitToSchedule(it: ItemDraft, s: WorkSchedule): ItemDraft {
  const ws = parseTime(s.workStart);
  const we = parseTime(s.workEnd);
  const clamp = (t: string, fallback: string) => {
    if (!isTimeString(t)) return fallback;
    const m = parseTime(t);
    return m < ws ? s.workStart : m > we ? s.workEnd : t;
  };
  return { ...it, startTime: clamp(it.startTime, s.workStart), endTime: clamp(it.endTime, s.workEnd) };
}

/** 직원 고르기·바꾸기: 비상연락처는 그 직원 기본값(직접 고친 값은 그대로), 종류·시각은 그 직원에게 맞게 */
function withEmployee(d: Draft, id: number | null, employees: Employee[], types: LeaveType[]): Draft {
  const next = employees.find((e) => e.id === id) ?? null;
  const prev = employees.find((e) => e.id === d.employeeId);
  const keepContact = d.emergencyContact !== "" && d.emergencyContact !== prev?.emergencyContact;
  return {
    ...d,
    employeeId: id,
    emergencyContact: keepContact ? d.emergencyContact : (next?.emergencyContact ?? ""),
    items: next
      ? d.items.map((it) => {
          // 새 직원에게 적용되지 않는 종류는 그 직원에게 적용되는 첫 종류로
          const type = it.leaveTypeId !== null ? types.find((t) => t.id === it.leaveTypeId) : undefined;
          const leaveTypeId =
            type && !leaveTypeAppliesTo(type, next)
              ? (types.find((t) => t.active && leaveTypeAppliesTo(t, next))?.id ?? null)
              : it.leaveTypeId;
          return fitToSchedule({ ...it, leaveTypeId }, next);
        })
      : d.items,
  };
}

/** 휴가원 작성·수정 창. 기준 데이터를 불러온 뒤 폼을 띄움 */
export function LeaveEditor({
  target,
  onClose,
  onSaved,
}: {
  target: EditorTarget;
  onClose: () => void;
  onSaved: (request: LeaveRequest) => void;
}) {
  const employeesQ = useEmployees(true);
  const typesQ = useLeaveTypes(true);
  const editing = target.mode === "edit" ? target.request : null;
  const title = editing ? "휴가원 수정" : "휴가원 작성";

  if (employeesQ.isPending || typesQ.isPending || employeesQ.error || typesQ.error) {
    return (
      <Modal open title={title} onClose={onClose} size="lg">
        {employeesQ.error || typesQ.error ? <ErrorText error={employeesQ.error ?? typesQ.error} /> : <Spinner />}
      </Modal>
    );
  }

  const usedTypeIds = new Set(editing?.items.map((i) => i.leaveTypeId) ?? []);
  const types = typesQ.data.filter((t) => t.active || usedTypeIds.has(t.id));
  const employees = employeesQ.data.filter((e) => e.active || e.id === editing?.employeeId);

  if (!editing && (!types.length || !employees.length)) {
    const noTypes = !types.length;
    return (
      <Modal open title={title} onClose={onClose} closeOnOverlay>
        <Callout tone="info">
          <span>
            {noTypes ? "관리 화면에서 휴가 종류를 먼저 등록하세요." : "관리 화면에서 직원을 먼저 등록하세요."}{" "}
            <Link className="lf-callout-link" to={noTypes ? "/admin/leave-types" : "/admin/employees"} onClick={onClose}>
              {noTypes ? "휴가 종류 등록하기" : "직원 등록하기"} →
            </Link>
          </span>
        </Callout>
      </Modal>
    );
  }

  return (
    <EditorForm
      title={title}
      target={target}
      employees={employees}
      types={types}
      onClose={onClose}
      onSaved={onSaved}
    />
  );
}

function initialDraft(target: EditorTarget): Draft {
  if (target.mode === "edit") {
    const r = target.request;
    return {
      employeeId: r.employeeId,
      items: r.items.map((i) =>
        newItem({
          leaveTypeId: i.leaveTypeId,
          startDate: i.startAt.slice(0, 10),
          startTime: i.startAt.slice(11, 16),
          endDate: i.endAt.slice(0, 10),
          endTime: i.endAt.slice(11, 16),
          manualMinutes: i.manualMinutes,
        }),
      ),
      reason: r.reason,
      emergencyContact: r.emergencyContact,
      handoverNote: r.handoverNote,
      noDeduct: r.noDeduct,
      appliedOn: r.appliedOn,
    };
  }
  const p = target.prefill;
  const startDate = p?.startDate ?? localToday();
  return {
    employeeId: null,
    items: [
      newItem({
        leaveTypeId: null,
        startDate,
        endDate: p?.endDate ?? startDate,
        startTime: p?.startTime ?? "",
        endTime: p?.endTime ?? "",
      }),
    ],
    reason: "",
    emergencyContact: "",
    handoverNote: "",
    noDeduct: false,
    appliedOn: localToday(),
  };
}

function EditorForm({
  title,
  target,
  employees,
  types,
  onClose,
  onSaved,
}: {
  title: string;
  target: EditorTarget;
  employees: Employee[];
  types: LeaveType[];
  onClose: () => void;
  onSaved: (request: LeaveRequest) => void;
}) {
  const editing = target.mode === "edit" ? target.request : null;
  // 일반 계정은 본인 휴가원만: 새 휴가원의 직원을 본인으로 고정
  const me = useMe();
  const ownOnly = !me.isAdmin;
  const [initial] = useState(() =>
    ownOnly && !editing ? withEmployee(initialDraft(target), me.employeeId, employees, types) : initialDraft(target),
  );
  const [draft, setDraft] = useState<Draft>(initial);
  const [saving, setSaving] = useState(false);
  // 저장을 누른 뒤부터 입력 오류를 칸 아래에 보임 (고치면 바로 사라짐)
  const [showErrors, setShowErrors] = useState(false);
  const [errorTry, setErrorTry] = useState(0);
  const formRef = useRef<HTMLDivElement>(null);
  const qc = useQueryClient();
  const toast = useToast();
  const confirm = useConfirm();
  const [filter, setFilter] = useState(NO_FILTER);
  // 직원을 고르기 전에는 필터에 맞는 직원 모두, 고른 뒤(수정 포함)에는 그 직원만
  const employeeOptions = draft.employeeId
    ? employees.filter((e) => e.id === draft.employeeId)
    : employees.filter((e) => filterMatches(filter, e));

  const employee = employees.find((e) => e.id === draft.employeeId) ?? null;
  // 근무 일정: 새 휴가원은 지금 직원 일정, 수정 중이면 휴가원에 저장된 일정 (근무 일정이 바뀌기 전에 낸 휴가원은 그때 일정으로)
  const schedule: WorkSchedule | null = editing ?? employee;
  // 1일 = 그 일정의 하루 근무시간
  const fmt = (m: number) => formatLeaveMinutes(m, dayMinutesOf(schedule));
  const times = useMemo(() => (schedule ? selectableLeaveTimes(schedule) : []), [schedule]);
  const typeById = useMemo(() => new Map(types.map((t) => [t.id, t])), [types]);
  // 숨김 판단은 휴가원 제출일 기준 (작성 창에서 고른 날. 새 휴가원은 오늘, 수정 중이면 그 휴가원의 제출일이 기본)
  const submitDate = draft.appliedOn;
  const balancesQ = useBalancesAt(draft.employeeId, submitDate, editing?.id ?? null);
  const rowOf = (typeId: number) => balancesQ.data?.find((b) => b.leaveTypeId === typeId);
  // 남은 양이 없으면 숨김: 제출일에 그 직원의 잔여가 없으면 뺌 (잔여를 불러오기 전에는 숨기지 않음)
  const emptyHidden = (t: LeaveType) => {
    if (!t.hideWhenEmpty) return false;
    const r = rowOf(t.id)?.remainingMinutes;
    return r !== undefined && r !== null && r <= 0;
  };
  // 특정 날짜 후 숨김·첫 부여 후 기간 숨김: 그 종류를 고를 수 있는 마지막 제출일 (둘 다 있으면 이른 쪽)
  const lastDayOf = (t: LeaveType): string | null => {
    const days = [t.hideAfterDate, leaveTypeShownUntil(t, rowOf(t.id)?.firstGrantDate)].filter((d) => d !== null);
    return days.length ? days.sort()[0]! : null;
  };
  const dateHidden = (t: LeaveType) => {
    const last = lastDayOf(t);
    return last !== null && submitDate > last;
  };
  const keptTypeId = (id: number) => !!editing?.items.some((i) => i.leaveTypeId === id);
  // 고를 수 있는 종류: 그 직원에게 적용되는 종류 + 수정 중인 휴가원에 이미 있던 종류
  const typeOptions = types.filter((t) => keptTypeId(t.id) || !employee || leaveTypeAppliesTo(t, employee));
  /** 항목마다 고를 수 있는 종류: 제출일에 숨기지 않은 종류 (고른 종류는 남겨 무엇이 문제인지 보이게 함) */
  const itemTypeOptions = (it: ItemDraft) =>
    typeOptions.filter((t) => t.id === it.leaveTypeId || keptTypeId(t.id) || (!dateHidden(t) && !emptyHidden(t)));
  // 직원을 고른 뒤 처음 잔여를 불러왔을 때만: 고른 종류가 남은 양이 없어 숨겨지면 고를 수 있는 첫 종류로
  // (그 뒤 제출일을 바꿔 숨겨지면 바꾸지 않고 안내 문구, 저장은 막음 → hiddenPick)
  const freeTypeId =
    typeOptions.find((t) => t.active && !keptTypeId(t.id) && !dateHidden(t) && !emptyHidden(t))?.id ??
    typeOptions.find((t) => t.active && keptTypeId(t.id))?.id ??
    null;
  const staleSwap = draft.items
    .map((it) => {
      const t = it.leaveTypeId === null ? undefined : typeById.get(it.leaveTypeId);
      return t && !keptTypeId(t.id) && emptyHidden(t) ? [it.key, freeTypeId] : null;
    })
    .filter((x) => x !== null);
  const staleKey = JSON.stringify(staleSwap);
  const balancesLoaded = balancesQ.data !== undefined;
  const swappedFor = useRef<number | null>(null); // 처음 잔여로 종류를 맞춘 직원
  // 화면에 그리기 전에 바꿔 안내 문구가 잠깐 보이지 않게
  useLayoutEffect(() => {
    if (draft.employeeId === null) swappedFor.current = null; // '변경'으로 직원을 다시 고르면 다시 맞춤
    if (!balancesLoaded || swappedFor.current === draft.employeeId) return;
    swappedFor.current = draft.employeeId;
    const swap = new Map(JSON.parse(staleKey) as [number, number | null][]);
    if (swap.size === 0) return;
    setDraft((d) => ({
      ...d,
      items: d.items.map((it) => (swap.has(it.key) ? { ...it, leaveTypeId: swap.get(it.key)! } : it)),
    }));
  }, [balancesLoaded, draft.employeeId, staleKey]);
  /** 고른 종류가 제출일에 숨겨지면 안내 문구 (날짜 조건·남은 양 없음. 수정 중인 휴가원에 있던 종류는 그대로 둠, 저장은 막음) */
  const hiddenPick = (it: ItemDraft): string | null => {
    const t = it.leaveTypeId === null ? undefined : typeById.get(it.leaveTypeId);
    if (!t || keptTypeId(t.id)) return null;
    if (dateHidden(t)) return dateHiddenMessage(t, lastDayOf(t)!);
    return emptyHidden(t) ? emptyHiddenMessage(t, submitDate) : null;
  };
  // 표시 이름으로 보이고, 목록 안에서 겹치면 관리 이름으로 구별
  const typeLabel = distinctLeaveTypeLabels(typeOptions);
  const dirty = JSON.stringify(draft) !== JSON.stringify(initial);

  // 공휴일·휴무일 표시용 (조회 실패 시 표시만 생략)
  const dates = draft.items.flatMap((i) => [i.startDate, i.endDate]).filter(isDateString).sort();
  const holidaysQ = useHolidays(dates[0] ?? localToday(), dates[dates.length - 1] ?? localToday());
  const holidayByDate = useMemo(() => {
    const map = new Map<string, string>();
    for (const h of holidaysQ.data ?? []) {
      if (h.active) map.set(h.date, map.has(h.date) ? `${map.get(h.date)}, ${h.name}` : h.name);
    }
    return map;
  }, [holidaysQ.data]);

  /* ---------- 미리보기 (입력이 멈추고 250ms 뒤) ---------- */
  // 다 입력한 항목만 보내고, 응답을 원래 항목 번호(indexes)에 맞춰 표시
  const complete = draft.items.map((it, idx) => (isComplete(it) ? idx : -1)).filter((i) => i >= 0);
  const previewKey = draft.employeeId
    ? JSON.stringify({
        body: {
          employeeId: draft.employeeId,
          items: complete.map((idx) => toInput(draft.items[idx]!)),
          // 오류 문구(항목끼리 겹침)의 번호를 화면 번호와 맞춤
          itemNos: complete.map((idx) => idx + 1),
          excludeRequestId: editing?.id ?? null,
          noDeduct: draft.noDeduct,
          appliedOn: draft.appliedOn,
        },
        indexes: complete,
      })
    : "";
  const [preview, setPreview] = useState<{ key: string; data: LeavePreview; indexes: number[] } | null>(null);
  const [previewError, setPreviewError] = useState<unknown>(null);
  const seq = useRef(0);

  useEffect(() => {
    const mySeq = ++seq.current;
    if (!previewKey) {
      setPreview(null);
      setPreviewError(null);
      return;
    }
    const { body, indexes } = JSON.parse(previewKey) as { body: unknown; indexes: number[] };
    const timer = setTimeout(() => {
      api
        .post<LeavePreview>("/api/leave-requests/preview", body)
        .then((data) => {
          if (mySeq !== seq.current) return;
          setPreview({ key: previewKey, data, indexes });
          setPreviewError(null);
        })
        .catch((err: unknown) => {
          if (mySeq === seq.current) setPreviewError(err);
        });
    }, 250);
    return () => clearTimeout(timer);
  }, [previewKey]);

  const stale = !!preview && preview.key !== previewKey;
  const previewItem = (idx: number) => {
    if (!preview) return null;
    const pos = preview.indexes.indexOf(idx);
    return pos >= 0 ? (preview.data.items[pos] ?? null) : null;
  };
  // 숨긴 종류를 골랐거나 오류가 있는 항목이 있으면 저장이 막힘 (경고 상자에 '저장은 할 수 있습니다'를 쓰지 않음)
  const itemBlocked = draft.items.some((it, idx) => hiddenPick(it) || previewItem(idx)?.error);

  /* ---------- 입력 ---------- */
  const setItem = (key: number, patch: Partial<ItemDraft> | ((it: ItemDraft) => Partial<ItemDraft>)) =>
    setDraft((d) => ({
      ...d,
      items: d.items.map((it) => (it.key === key ? { ...it, ...(typeof patch === "function" ? patch(it) : patch) } : it)),
    }));

  const selectEmployee = (id: number | null) => setDraft((d) => withEmployee(d, id, employees, types));

  const addItem = () =>
    setDraft((d) => {
      const last = d.items[d.items.length - 1];
      const date = last?.endDate || localToday();
      const base = newItem({ leaveTypeId: null, startDate: date, endDate: date });
      return { ...d, items: [...d.items, schedule ? fitToSchedule(base, schedule) : base] };
    });

  const removeItem = (key: number) => setDraft((d) => ({ ...d, items: d.items.filter((it) => it.key !== key) }));

  // 종일: 여러 날 범위는 그대로 두고 시각만 근무시간으로. 반차(오전·오후)는 하루짜리 항목에서만 (버튼을 막아 둠)
  const applyQuick = (key: number, range: QuickRange) => {
    if (!schedule) return;
    const q = quickRangeTimes(schedule, range);
    setItem(key, (it) => ({
      startTime: q.start,
      endTime: q.end,
      endDate:
        range === "full" && isDateString(it.endDate) && it.endDate >= it.startDate ? it.endDate : it.startDate,
    }));
  };

  /* ---------- 닫기·저장 ---------- */
  const closing = useRef(false);
  const requestClose = async () => {
    if (closing.current || saving) return;
    if (dirty) {
      closing.current = true;
      const ok = await confirm({
        title: "작성 중인 내용이 있습니다",
        message: "저장하지 않고 닫을까요?",
        confirmLabel: "닫기",
        cancelLabel: "계속 작성",
        danger: true,
      });
      closing.current = false;
      if (!ok) return;
    }
    onClose();
  };

  /* 입력 오류: 칸·항목마다 (항목은 미완성·숨긴 종류·직접 입력 값을 항목 안에 표시) */
  const badManual = (it: ItemDraft) => it.manualMinutes !== null && !manualValid(it.manualMinutes);
  const errors = {
    employee: draft.employeeId ? null : "직원을 선택하세요.",
    items: draft.items.length ? null : "휴가 항목을 하나 이상 추가하세요.",
    reason: draft.reason.trim() ? null : "휴가사유를 입력하세요.",
    emergencyContact: draft.emergencyContact.trim() ? null : "비상연락처를 입력하세요.",
  };
  const hasError =
    Object.values(errors).some(Boolean) || draft.items.some((it) => !isComplete(it) || hiddenPick(it) || badManual(it));
  const shown = showErrors ? errors : null;
  // 저장을 눌렀는데 오류가 있으면 첫 오류가 보이게
  useEffect(() => {
    if (errorTry) formRef.current?.querySelector(".field-error, .lf-err")?.scrollIntoView({ block: "center" });
  }, [errorTry]);

  const save = async () => {
    if (hasError || !draft.employeeId) {
      setShowErrors(true);
      setErrorTry((n) => n + 1);
      return;
    }
    const body = {
      employeeId: draft.employeeId,
      items: draft.items.map(toInput),
      reason: draft.reason,
      emergencyContact: draft.emergencyContact,
      handoverNote: draft.handoverNote,
      noDeduct: draft.noDeduct,
      appliedOn: draft.appliedOn,
    };
    setSaving(true);
    try {
      const res = editing
        ? await api.put<LeaveSaveResult>(`/api/leave-requests/${editing.id}`, { ...body, baseUpdatedAt: editing.updatedAt })
        : await api.post<LeaveSaveResult>("/api/leave-requests", body);
      void invalidateLeaveData(qc);
      toast(editing ? "휴가원을 수정했습니다." : "휴가원을 저장했습니다. 상세 화면에서 출력할 수 있습니다.");
      if (res.warnings.length) toast(res.warnings.map((w) => w.message).join("\n"), "warning");
      onSaved(res.request);
    } catch (err) {
      // 다른 사람이 먼저 고친 경우 등: 다시 열면 최신 내용이 보이게
      if (err instanceof ApiRequestError && err.status === 409) void invalidateLeaveData(qc);
      toast(errorMessage(err), "error");
    } finally {
      setSaving(false);
    }
  };

  /* ---------- 표시 ---------- */
  const dateFlag = (date: string) => {
    if (!isDateString(date)) return null;
    const holiday = holidayByDate.get(date);
    if (schedule && !schedule.workDays.includes(weekdayOf(date))) {
      return <span className="lf-dt-flag is-bad">{WEEKDAY_LABELS[weekdayOf(date)]}요일 · 근무 요일이 아닙니다</span>;
    }
    if (holiday) return <span className="lf-dt-flag is-holiday">{holiday} · 휴가 시간에서 빠집니다</span>;
    return null;
  };

  const itemResult = (it: ItemDraft, idx: number) => {
    if (!isComplete(it)) return <span className={showErrors ? "lf-err" : "faint"}>휴가 종류와 기간을 입력하세요.</span>;
    const hiddenMessage = hiddenPick(it);
    if (hiddenMessage) return <span className="lf-err">{hiddenMessage}</span>;
    const p = previewItem(idx);
    if (!p) return <span className="faint">계산 중…</span>;
    if (p.error) return <span className="lf-err">{p.error}</span>;
    const manual = it.manualMinutes !== null;
    return (
      <>
        {/* 직접 입력 중이면 계산값은 지운 줄로 */}
        <span className={manual ? "lf-computed" : undefined} title={manual ? "기간으로 계산한 사용 시간" : undefined}>
          사용 시간 <strong>{fmt(p.computedMinutes)}</strong>
        </span>
        {!manual && (
          <Button size="sm" onClick={() => setItem(it.key, { manualMinutes: roundToStep(p.computedMinutes) })}>
            직접 입력
          </Button>
        )}
      </>
    );
  };

  return (
    <Modal
      open
      title={title}
      onClose={requestClose}
      size="lg"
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
      <div className="lf-editor" ref={formRef}>
        <FieldGroup label="직원" required error={shown?.employee}>
          {!employee && <EmployeeFilterInline value={filter} onChange={setFilter} />}
          <div className="lf-emp-grid">
            {employeeOptions.map((e) => (
              <button
                key={e.id}
                type="button"
                className="lf-emp-btn"
                aria-pressed={e.id === draft.employeeId}
                disabled={!!employee}
                onClick={() => selectEmployee(e.id)}
              >
                <ColorDot color={e.color} />
                <span className="lf-emp-name">{e.name}</span>
                {e.department && <span className="faint">{e.department}</span>}
                {!e.active && <span className="faint">비활성</span>}
              </button>
            ))}
            {employee && !editing && !ownOnly && (
              // 다시 직원 목록으로 (입력한 휴가 항목·사유는 그대로)
              <Button style={{ justifySelf: "start", alignSelf: "center" }} onClick={() => selectEmployee(null)}>
                변경
              </Button>
            )}
          </div>
          {employeeOptions.length === 0 && <span className="muted">필터에 맞는 직원이 없습니다.</span>}
        </FieldGroup>
        {schedule && (
          <div className="lf-emp-meta muted">
            근무 {schedule.workDays.map((d) => WEEKDAY_LABELS[d]).join("·")} {schedule.workStart}~{schedule.workEnd}
            {editing && employee && scheduleText(employee) !== scheduleText(editing) && " (이 휴가원을 낼 때의 근무 일정)"}
          </div>
        )}

        {/* 직원을 고른 뒤에 휴가 입력 */}
        {employee && schedule && (
          <>
            <Field
              label="제출일"
              required
              className="lf-applied-on"
              hint="잔여·고를 수 있는 휴가 종류·경고는 제출일 기준입니다."
            >
              {/* 비우면 원래 날짜로 (제출일은 늘 있음) */}
              <DateInput
                value={draft.appliedOn}
                ariaLabel="제출일"
                onChange={(v) => v && setDraft((d) => ({ ...d, appliedOn: v }))}
              />
            </Field>

            <div>
              <div className="lf-section-head">
                <span className="section-title">휴가 항목</span>
                <span className="spacer" />
                <Button size="sm" onClick={addItem} disabled={draft.items.length >= MAX_ITEMS}>
                  + 항목 추가
                </Button>
              </div>
              <div className="lf-items">
                {draft.items.map((it, idx) => {
                  const n = idx + 1;
                  return (
                    <div key={it.key} className="lf-item">
                      <div className="lf-item-head">
                        <span className="lf-item-no">{n}</span>
                        <div className="lf-item-type">
                          <LeaveTypeSelect
                            leaveTypes={itemTypeOptions(it)}
                            labelOf={typeLabel}
                            value={it.leaveTypeId}
                            invalid={showErrors && (it.leaveTypeId === null || !!hiddenPick(it))}
                            onChange={(v) => setItem(it.key, { leaveTypeId: v })}
                          />
                        </div>
                        <div className="lf-quick" role="group" aria-label={`${n}번째 항목 빠른 선택`}>
                          {QUICK.map(([range, label]) => {
                            const q = quickRangeTimes(schedule, range);
                            const multiDay = isDateString(it.endDate) && it.endDate !== it.startDate;
                            const halfOnMultiDay = range !== "full" && multiDay;
                            const on = !halfOnMultiDay && it.startTime === q.start && it.endTime === q.end;
                            return (
                              <button
                                key={range}
                                type="button"
                                aria-pressed={on}
                                disabled={!isDateString(it.startDate) || halfOnMultiDay}
                                title={
                                  halfOnMultiDay
                                    ? "여러 날 항목에는 종일만 쓸 수 있습니다. 반차는 시작일과 종료일을 같게 하세요."
                                    : undefined
                                }
                                onClick={() => applyQuick(it.key, range)}
                              >
                                {label}
                              </button>
                            );
                          })}
                        </div>
                        <span className="spacer" />
                        {draft.items.length > 1 && (
                          <Button
                            variant="ghost"
                            size="sm"
                            icon
                            title="항목 삭제"
                            aria-label={`${n}번째 항목 삭제`}
                            onClick={() => removeItem(it.key)}
                          >
                            ✕
                          </Button>
                        )}
                      </div>
                      <div className="lf-item-range">
                        <div className="lf-dt">
                          <span className="lf-dt-label">시작</span>
                          <div className="dt-box">
                            <DateInput
                              value={it.startDate}
                              invalid={showErrors && !isDateString(it.startDate)}
                              ariaLabel={`${n}번째 항목 시작일`}
                              onChange={(v) =>
                                setItem(it.key, (cur) => ({
                                  startDate: v,
                                  endDate: cur.endDate === cur.startDate || v > cur.endDate ? v : cur.endDate,
                                }))
                              }
                            />
                            <TimeSelect
                              value={it.startTime}
                              options={times}
                              invalid={showErrors && !isTimeString(it.startTime)}
                              ariaLabel={`${n}번째 항목 시작 시각`}
                              onChange={(v) => setItem(it.key, { startTime: v })}
                            />
                          </div>
                          {dateFlag(it.startDate)}
                        </div>
                        <span className="lf-tilde">~</span>
                        <div className="lf-dt">
                          <span className="lf-dt-label">종료</span>
                          <div className="dt-box">
                            <DateInput
                              value={it.endDate}
                              min={it.startDate || undefined}
                              invalid={showErrors && !isDateString(it.endDate)}
                              ariaLabel={`${n}번째 항목 종료일`}
                              onChange={(v) => setItem(it.key, { endDate: v })}
                            />
                            <TimeSelect
                              value={it.endTime}
                              options={times}
                              invalid={showErrors && !isTimeString(it.endTime)}
                              ariaLabel={`${n}번째 항목 종료 시각`}
                              onChange={(v) => setItem(it.key, { endTime: v })}
                            />
                          </div>
                          {it.endDate !== it.startDate && dateFlag(it.endDate)}
                        </div>
                      </div>
                      <div className={["lf-item-result", stale && "lf-stale"].filter(Boolean).join(" ")}>
                        {itemResult(it, idx)}
                      </div>
                      {it.manualMinutes !== null && (
                        <div className="lf-item-manual">
                          <span className="lf-dt-label">직접 입력</span>
                          <LeaveAmountInput
                            value={it.manualMinutes}
                            dayMinutes={dayMinutesOf(schedule)}
                            invalid={!manualValid(it.manualMinutes)}
                            ariaLabel={`${n}번째 항목 사용 시간`}
                            onChange={(m) => setItem(it.key, { manualMinutes: m })}
                          />
                          <Button
                            size="sm"
                            variant="danger"
                            title="계산한 사용 시간으로 되돌림"
                            onClick={() => setItem(it.key, { manualMinutes: null })}
                          >
                            취소
                          </Button>
                          {showErrors && badManual(it) && (
                            <span className="field-error">사용 시간을 10분 단위로 입력하세요.</span>
                          )}
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
              {shown?.items && <span className="field-error">{shown.items}</span>}
            </div>

            <Checkbox
              label="미차감 (이 휴가원은 잔여에서 빼지 않음)"
              checked={draft.noDeduct}
              onChange={(on) => setDraft((d) => ({ ...d, noDeduct: on }))}
            />

            <PreviewPanel
              preview={preview?.data ?? null}
              stale={stale}
              error={previewError}
              blocked={itemBlocked}
              typeById={typeById}
              dayMinutes={dayMinutesOf(schedule)}
            />

            <Field label="휴가사유" required error={shown?.reason}>
              <TextInput
                value={draft.reason}
                maxLength={500}
                aria-invalid={shown?.reason ? true : undefined}
                onChange={(e) => setDraft((d) => ({ ...d, reason: e.target.value }))}
              />
            </Field>
            <Field label="비상연락처" required error={shown?.emergencyContact}>
              <PhoneInput
                value={draft.emergencyContact}
                invalid={!!shown?.emergencyContact}
                onChange={(v) => setDraft((d) => ({ ...d, emergencyContact: v }))}
              />
            </Field>
            <Field
              label="업무인계 및 기타사항"
              hint={
                estimateHandoverLines(draft.handoverNote) > HANDOVER_HINT_LINES
                  ? "내용이 길어 출력하면 A4 한 장을 넘을 수 있습니다. 출력 화면에서 확인하세요."
                  : undefined
              }
            >
              <Textarea
                value={draft.handoverNote}
                maxLength={2000}
                rows={3}
                placeholder="해당 사항이 있을 때 적어 주세요."
                onChange={(e) => setDraft((d) => ({ ...d, handoverNote: e.target.value }))}
              />
            </Field>
          </>
        )}
      </div>
    </Modal>
  );
}

function PreviewPanel({
  preview,
  stale,
  error,
  blocked,
  typeById,
  dayMinutes,
}: {
  preview: LeavePreview | null;
  stale: boolean;
  error: unknown;
  /** 저장이 막힌 항목이 있음 (경고 상자에 '저장은 할 수 있습니다'를 쓰지 않음) */
  blocked: boolean;
  typeById: Map<number, LeaveType>;
  /** 1일 = 그 직원의 하루 근무시간 */
  dayMinutes: number;
}) {
  const fmt = (m: number) => formatLeaveMinutes(m, dayMinutes);
  const afterById = new Map(preview?.balancesAfter.map((b) => [b.leaveTypeId, b]) ?? []);
  const rows = preview?.balancesBefore.filter((b) => b.deducts) ?? [];
  // 표시 이름 (겹치면 관리 이름)
  const rowLabel = distinctLeaveTypeLabels(preview?.balancesBefore ?? []);
  const labelById = new Map(preview?.balancesBefore.map((b) => [b.leaveTypeId, rowLabel(b)]) ?? []);

  return (
    <div className="lf-preview">
      <div className="lf-preview-head">
        <span className="section-title">이번 사용 · 잔여</span>
        {preview && <span className="muted">제출일 {formatDotDate(preview.appliedOn).replace(/\.$/, "")} 기준</span>}
      </div>
      {error ? (
        <ErrorText error={error} />
      ) : !preview ? (
        <Spinner label="계산 중" />
      ) : (
        <div className={["stack", stale && "lf-stale"].filter(Boolean).join(" ")} style={{ gap: 10 }}>
          {preview.totalsByType.length > 0 && (
            <div className="lf-totals">
              <span className="muted">이번 사용</span>
              {preview.totalsByType.map((t) => {
                const type = typeById.get(t.leaveTypeId);
                return (
                  <Badge key={t.leaveTypeId} tone="accent">
                    {labelById.get(t.leaveTypeId) ?? (type ? leaveTypeLabel(type) : "휴가")} {fmt(t.minutes)}
                  </Badge>
                );
              })}
            </div>
          )}
          {rows.length > 0 ? (
            <div className="table-wrap">
              <table className="table">
                <thead>
                  <tr>
                    <th>종류</th>
                    <th className="num">현재 잔여</th>
                    <th className="num">이번 사용</th>
                    <th className="num">신청 후 잔여</th>
                  </tr>
                </thead>
                <tbody>
                  {rows.map((b) => {
                    const after = afterById.get(b.leaveTypeId);
                    const before = b.remainingMinutes ?? 0;
                    const remaining = after?.remainingMinutes ?? before;
                    const used = before - remaining;
                    return (
                      <tr key={b.leaveTypeId} className={used ? "lf-row-used" : undefined}>
                        <td>{labelById.get(b.leaveTypeId)}</td>
                        <td className={["num", before < 0 && "lf-neg"].filter(Boolean).join(" ")}>
                          {fmt(before)}
                        </td>
                        <td className="num">{used ? fmt(used) : "-"}</td>
                        <td className={["num", remaining < 0 && "lf-neg"].filter(Boolean).join(" ")}>
                          {fmt(remaining)}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          ) : (
            <span className="muted">잔여를 관리하는 휴가 종류가 없습니다.</span>
          )}
          {preview.warnings.length > 0 && (
            <Callout tone="warning">
              <div>
                <strong>확인해 주세요.{blocked ? "" : " (저장은 할 수 있습니다)"}</strong>
                <ul className="lf-warnings">
                  {preview.warnings.map((w, i) => (
                    <li key={i}>{w.message}</li>
                  ))}
                </ul>
              </div>
            </Callout>
          )}
        </div>
      )}
    </div>
  );
}
