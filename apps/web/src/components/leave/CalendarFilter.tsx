import type { Employee } from "@leave-flow/shared";
import { useState, type CSSProperties, type ReactNode } from "react";
import { Badge, Button, ErrorText, Spinner } from "../ui/index.tsx";
import { useCategories, useDepartments, useEmployees, useLeaveTypes } from "../../lib/queries.ts";
import { CalendarXIcon, ChevronIcon, EyeIcon } from "../ui/icons.tsx";
import { tint } from "./leaveQueries.ts";

/**
 * 달력 필터 (왼쪽 패널): 끈 소속·구분·직원·휴가 종류. 처음엔 모두 켬.
 * 직원 자신·소속·구분 중 하나라도 끄면 그 직원 휴가를 숨김. 소속·구분은 직원의 지금 값.
 * 휴가 종류를 끄면 그 종류 휴가(항목)를 숨김.
 */
export interface CalendarHidden {
  departments: string[];
  categories: string[];
  employeeIds: number[];
  leaveTypeIds: number[];
}

export const NOTHING_HIDDEN: CalendarHidden = { departments: [], categories: [], employeeIds: [], leaveTypeIds: [] };

/** 끈 소속·구분·직원·휴가 종류가 하나라도 있는지 (달력에 "일부 숨김" 표시) */
export const isAnyHidden = (h: CalendarHidden) =>
  h.departments.length + h.categories.length + h.employeeIds.length + h.leaveTypeIds.length > 0;

export const isShown = (h: CalendarHidden, e: Pick<Employee, "id" | "department" | "category">) =>
  !h.employeeIds.includes(e.id) && !h.departments.includes(e.department) && !h.categories.includes(e.category);

/** 필터에서 이름을 누른 항목 (왼쪽 패널 옆에 그 휴가원 목록) */
export type FilterItem =
  | { kind: "department"; name: string }
  | { kind: "category"; name: string }
  | { kind: "employee"; id: number; name: string; color: string }
  | { kind: "leaveType"; id: number; name: string }
  | { kind: "cancelled" };

const itemKey = (i: FilterItem) =>
  i.kind === "employee" || i.kind === "leaveType"
    ? `${i.kind}:${i.id}`
    : i.kind === "cancelled"
      ? "cancelled"
      : `${i.kind}:${i.name}`;

const sameItem = (a: FilterItem | null, b: FilterItem) => a !== null && itemKey(a) === itemKey(b);

const flip = <T,>(hidden: readonly T[], value: T, shown: boolean) =>
  shown ? hidden.filter((v) => v !== value) : [...hidden, value];

/** 소속·구분·취소된 휴가처럼 색이 없는 줄 (옅은 색은 직원 줄 tint(색, 0.3) 과 같은 진하기) */
const PLAIN = { color: "var(--accent)", soft: "color-mix(in srgb, var(--accent) 30%, transparent)" };

/**
 * 한 줄: 켜면 진한 색 네모, 끄면 옅은 네모 + 흐린 글씨 + 눈 빗금.
 * 네모·눈은 보이기/숨기기, 이름은 휴가원 목록 열기. 눈은 끈 줄·마우스를 올린 줄·목록을 연 줄에만
 */
function FilterRow({
  name,
  extra,
  shown,
  onShownChange,
  color,
  soft,
  muted,
  open,
  onOpen,
  icon,
}: {
  name: string;
  /** 이름 뒤에 덧붙임 (비활성 등) */
  extra?: ReactNode;
  shown: boolean;
  onShownChange: (shown: boolean) => void;
  color: string;
  soft: string;
  /** 자신은 켰지만 소속·구분을 꺼서 보이지 않음 */
  muted?: boolean;
  open: boolean;
  onOpen: () => void;
  /** 색 네모 대신 보여 줄 아이콘 (켜면 진하게, 끄면 흐리게) */
  icon?: ReactNode;
}) {
  const check = (
    <input
      type="checkbox"
      className="cal-filter-check"
      checked={shown}
      onChange={(e) => onShownChange(e.target.checked)}
      aria-label={`${name} 보이기`}
    />
  );
  return (
    <div
      className={["cal-filter-row", !shown && "is-off", muted && "is-muted", open && "is-open"].filter(Boolean).join(" ")}
      style={{ "--c": color, "--c-soft": soft } as CSSProperties}
      title={muted ? "소속이나 구분을 꺼서 보이지 않음" : undefined}
    >
      {icon ? (
        <label className="cal-filter-icon">
          {check}
          {icon}
        </label>
      ) : (
        check
      )}
      <button type="button" className="cal-filter-name" aria-pressed={open} onClick={onOpen}>
        {name}
        {extra}
      </button>
      {/* 네모와 같은 동작이라 키보드·화면 읽기에서는 네모만 */}
      <button
        type="button"
        className="cal-filter-eye"
        tabIndex={-1}
        aria-hidden
        title={shown ? "숨기기" : "보이기"}
        onClick={() => onShownChange(!shown)}
      >
        <EyeIcon off={!shown} />
      </button>
    </div>
  );
}

/** 묶음별 접힘 상태 (앱 메모리: 출력 화면 등에 갔다가 돌아와도 유지, 새로고침하면 처음처럼 모두 접힘) */
const collapsedMemo = new Map<string, boolean>();

/**
 * 소속·구분·직원·휴가 종류 묶음 (처음엔 접힘). 제목 앞 화살표로 접힘(›)·펼침(∨) 표시.
 * 제목 오른쪽 눈: 하나라도 켜져 있으면 묶음 전체 끄기, 모두 꺼져 있으면 전체 켜기
 */
function Group({
  title,
  empty,
  allHidden,
  onAllShownChange,
  children,
}: {
  title: string;
  empty: string;
  allHidden: boolean;
  onAllShownChange: (shown: boolean) => void;
  children: ReactNode[];
}) {
  const [collapsed, setCollapsedState] = useState(() => collapsedMemo.get(title) ?? true);
  const setCollapsed = (update: (v: boolean) => boolean) =>
    setCollapsedState((v) => {
      const next = update(v);
      collapsedMemo.set(title, next);
      return next;
    });
  return (
    <div className={["cal-filter-group", collapsed && "is-collapsed"].filter(Boolean).join(" ")}>
      <div className={["cal-filter-title-row", allHidden && children.length > 0 && "is-off"].filter(Boolean).join(" ")}>
        <button
          type="button"
          className="cal-filter-title"
          aria-expanded={!collapsed}
          title={collapsed ? "펼치기" : "접기"}
          onClick={() => setCollapsed((v) => !v)}
        >
          <span className="cal-filter-fold">
            <ChevronIcon dir={collapsed ? "right" : "down"} size={12} />
          </span>
          <span className="field-label">{title}</span>
        </button>
        {children.length > 0 && (
          <button
            type="button"
            className="cal-filter-eye"
            title={allHidden ? `${title} 모두 보이기` : `${title} 모두 숨기기`}
            aria-label={allHidden ? `${title} 모두 보이기` : `${title} 모두 숨기기`}
            onClick={() => onAllShownChange(allHidden)}
          >
            <EyeIcon off={allHidden} />
          </button>
        )}
      </div>
      {!collapsed && (children.length ? children : <span className="field-hint">{empty}</span>)}
    </div>
  );
}

export function CalendarFilterPanel({
  hidden,
  onChange,
  showCancelled,
  onShowCancelledChange,
  openItem,
  onOpenItem,
}: {
  hidden: CalendarHidden;
  onChange: (hidden: CalendarHidden) => void;
  showCancelled: boolean;
  onShowCancelledChange: (show: boolean) => void;
  /** 휴가원 목록을 연 항목 */
  openItem: FilterItem | null;
  /** 이름을 누름 (이미 연 항목이면 null 로 닫음) */
  onOpenItem: (item: FilterItem | null) => void;
}) {
  const departmentsQ = useDepartments();
  const categoriesQ = useCategories();
  // 지난 기록도 거를 수 있게 비활성 직원까지 (영구 삭제된 직원은 고를 수 없음)
  const employeesQ = useEmployees(true);
  // 지난 휴가도 거를 수 있게 비활성 종류까지
  const leaveTypesQ = useLeaveTypes(true);
  const error = departmentsQ.error ?? categoriesQ.error ?? employeesQ.error ?? leaveTypesQ.error;
  const pending = departmentsQ.isPending || categoriesQ.isPending || employeesQ.isPending || leaveTypesQ.isPending;
  const anyHidden = isAnyHidden(hidden);
  const departmentNames = (departmentsQ.data ?? []).map((d) => d.name);
  const categoryNames = (categoriesQ.data ?? []).map((c) => c.name);
  const employeeIds = (employeesQ.data ?? []).map((e) => e.id);
  const leaveTypeIds = (leaveTypesQ.data ?? []).map((t) => t.id);
  /** 묶음 전체 켜기·끄기용: 목록이 모두 숨김에 들어 있나 */
  const allIn = <T,>(all: readonly T[], hiddenList: readonly T[]) => all.every((v) => hiddenList.includes(v));
  const openProps = (item: FilterItem) => {
    const open = sameItem(openItem, item);
    return { open, onOpen: () => onOpenItem(open ? null : item) };
  };

  return (
    <section className="cal-filter" aria-label="필터">
      <div className="cal-filter-head">
        <h2 className="lf-side-title">필터</h2>
        {anyHidden && <Badge tone="warning">일부 숨김</Badge>}
        <span className="spacer" />
        <Button size="sm" variant="ghost" disabled={!anyHidden} onClick={() => onChange(NOTHING_HIDDEN)}>
          모두 보이기
        </Button>
      </div>
      {error ? (
        <ErrorText error={error} />
      ) : pending ? (
        <Spinner />
      ) : (
        <>
          <Group
            title="소속"
            empty="등록된 소속이 없습니다."
            allHidden={allIn(departmentNames, hidden.departments)}
            onAllShownChange={(shown) => onChange({ ...hidden, departments: shown ? [] : departmentNames })}
          >
            {(departmentsQ.data ?? []).map(({ name }) => (
              <FilterRow
                key={name}
                name={name}
                {...PLAIN}
                {...openProps({ kind: "department", name })}
                shown={!hidden.departments.includes(name)}
                onShownChange={(shown) => onChange({ ...hidden, departments: flip(hidden.departments, name, shown) })}
              />
            ))}
          </Group>
          <Group
            title="구분"
            empty="등록된 구분이 없습니다."
            allHidden={allIn(categoryNames, hidden.categories)}
            onAllShownChange={(shown) => onChange({ ...hidden, categories: shown ? [] : categoryNames })}
          >
            {(categoriesQ.data ?? []).map(({ name }) => (
              <FilterRow
                key={name}
                name={name}
                {...PLAIN}
                {...openProps({ kind: "category", name })}
                shown={!hidden.categories.includes(name)}
                onShownChange={(shown) => onChange({ ...hidden, categories: flip(hidden.categories, name, shown) })}
              />
            ))}
          </Group>
          <Group
            title="직원"
            empty="등록된 직원이 없습니다."
            allHidden={allIn(employeeIds, hidden.employeeIds)}
            onAllShownChange={(shown) => onChange({ ...hidden, employeeIds: shown ? [] : employeeIds })}
          >
            {(employeesQ.data ?? []).map((e) => {
              const shown = !hidden.employeeIds.includes(e.id);
              return (
                <FilterRow
                  key={e.id}
                  name={e.name}
                  extra={!e.active && <span className="faint"> 비활성</span>}
                  color={e.color}
                  soft={tint(e.color, 0.3)}
                  {...openProps({ kind: "employee", id: e.id, name: e.name, color: e.color })}
                  shown={shown}
                  muted={shown && !isShown(hidden, e)}
                  onShownChange={(next) => onChange({ ...hidden, employeeIds: flip(hidden.employeeIds, e.id, next) })}
                />
              );
            })}
          </Group>
          <Group
            title="휴가 종류"
            empty="등록된 휴가 종류가 없습니다."
            allHidden={allIn(leaveTypeIds, hidden.leaveTypeIds)}
            onAllShownChange={(shown) => onChange({ ...hidden, leaveTypeIds: shown ? [] : leaveTypeIds })}
          >
            {(leaveTypesQ.data ?? []).map((t) => (
              <FilterRow
                key={t.id}
                name={t.name}
                extra={!t.active && <span className="faint"> 비활성</span>}
                {...PLAIN}
                {...openProps({ kind: "leaveType", id: t.id, name: t.name })}
                shown={!hidden.leaveTypeIds.includes(t.id)}
                onShownChange={(shown) => onChange({ ...hidden, leaveTypeIds: flip(hidden.leaveTypeIds, t.id, shown) })}
              />
            ))}
          </Group>
        </>
      )}
      <div className="cal-filter-group">
        <FilterRow
          name="취소된 휴가"
          {...PLAIN}
          icon={<CalendarXIcon />}
          {...openProps({ kind: "cancelled" })}
          shown={showCancelled}
          onShownChange={onShowCancelledChange}
        />
      </div>
    </section>
  );
}
