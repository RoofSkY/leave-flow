// 계정마다 기억하는 화면별 필터 (서버에 저장 → 다른 PC에서 로그인해도 같음). 기간·연도는 기억하지 않음
import type { FilterScreen, SavedFilters } from "@leave-flow/shared";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { useNavigationType, type SetURLSearchParams } from "react-router";
import { api } from "./api.ts";

const SAVED_FILTERS_KEY = ["saved-filters"] as const;

/** 로그인 뒤 화면보다 먼저 불러 둠 (AuthGate) → 화면은 처음 그릴 때 바로 씀. 못 불러오면 기억 없이 시작 */
export function useSavedFiltersQuery() {
  return useQuery({
    queryKey: SAVED_FILTERS_KEY,
    queryFn: () => api.get<SavedFilters>("/api/auth/filters"),
    staleTime: Infinity,
    retry: false,
  });
}

/** 화면마다 서버로 보내는 중인지와, 그동안 바뀐 마지막 값 (보내는 순서가 뒤바뀌지 않게 하나씩) */
const sending = new Map<FilterScreen, { busy: boolean; next?: unknown }>();

function send(screen: FilterScreen, value: unknown): void {
  const s = sending.get(screen) ?? { busy: false };
  sending.set(screen, s);
  if (s.busy) {
    s.next = value;
    return;
  }
  s.busy = true;
  api
    .put<void>(`/api/auth/filters/${screen}`, value)
    // 저장하지 못해도 화면은 그대로 씀 (다음에 바꿀 때 다시 저장)
    .catch(() => undefined)
    .finally(() => {
      s.busy = false;
      if (s.next !== undefined) {
        const next = s.next;
        s.next = undefined;
        send(screen, next);
      }
    });
}

function useSave(screen: FilterScreen) {
  const qc = useQueryClient();
  return useCallback(
    (value: unknown) => {
      const all = qc.getQueryData<SavedFilters>(SAVED_FILTERS_KEY) ?? {};
      if (JSON.stringify(all[screen]) === JSON.stringify(value)) return;
      qc.setQueryData<SavedFilters>(SAVED_FILTERS_KEY, { ...all, [screen]: value });
      send(screen, value);
    },
    [qc, screen],
  );
}

/** 기억한 값을 처음 값의 모양에 맞춤 (칸이 없거나 형식이 다르면 처음 값) */
function like<T>(initial: T, saved: unknown): T {
  if (Array.isArray(initial)) return (Array.isArray(saved) ? saved : initial) as T;
  if (initial !== null && typeof initial === "object") {
    if (saved === null || typeof saved !== "object" || Array.isArray(saved)) return initial;
    const s = saved as Record<string, unknown>;
    return Object.fromEntries(Object.entries(initial).map(([k, v]) => [k, like(v, s[k])])) as T;
  }
  // null 이 처음 값인 칸(고르지 않음)은 숫자를 기억
  if (initial === null) return (typeof saved === "number" ? saved : null) as T;
  return (typeof saved === typeof initial ? saved : initial) as T;
}

/**
 * 화면 상태로 둔 필터 (달력·사용 현황·부여 내역·기존 잔여량·변경 이력): 기억한 값을 initial 모양에 맞춰 돌려줌.
 * 화면은 이 값으로 상태를 시작하고, 같은 모양의 지금 값을 useSaveFilter 로 넘김
 */
export function useSavedFilter<T extends object>(screen: FilterScreen, initial: T): T {
  const qc = useQueryClient();
  const [saved] = useState(() => like(initial, qc.getQueryData<SavedFilters>(SAVED_FILTERS_KEY)?.[screen]));
  return saved;
}

/** 화면 상태로 둔 필터가 바뀌면 저장 (처음 값은 저장하지 않음) */
export function useSaveFilter(screen: FilterScreen, value: object): void {
  const save = useSave(screen);
  const json = JSON.stringify(value);
  const seen = useRef(json);
  useEffect(() => {
    if (json === seen.current) return;
    seen.current = json;
    save(JSON.parse(json));
  }, [save, json]);
}

/**
 * 주소(?dept=&emp=…)에 둔 필터 (휴가원 목록·잔여 현황·시간외근무·직원). keys 는 기억할 주소 값 (기간 from·to 등은 빼고).
 * 기억할 값이 주소에 하나도 없이 들어오면(메뉴로 들어옴, 이 화면에서 메뉴를 다시 누름) 기억한 값을 주소에 넣음.
 * 화면에서 필터를 바꾸면(주소를 replace 로 바꿈) 저장. 들어올 때의 값은 저장하지 않음.
 * restore = false 면 넣지도 저장하지도 않음 (다른 화면·알림에서 신청서 하나를 찾아 들어올 때 등)
 */
export function useRememberedParams(
  screen: FilterScreen,
  keys: readonly string[],
  params: URLSearchParams,
  setParams: SetURLSearchParams,
  restore = true,
): void {
  const qc = useQueryClient();
  const save = useSave(screen);
  const navigationType = useNavigationType();
  const pairs = keys.flatMap((k) => params.getAll(k).map((v) => [k, v]));
  const json = JSON.stringify(pairs);
  /** 마지막으로 본 값 (null = 아직 처음) */
  const seen = useRef<string | null>(null);
  // 그리기 전에 주소를 바꿔 필터 없는 목록이 잠깐 보이지 않게
  useLayoutEffect(() => {
    const first = seen.current === null;
    if (!first && json === seen.current) return;
    seen.current = json;
    // 메뉴 링크는 주소를 push, 화면의 필터 변경은 replace → 필터를 모두 해제한 것은 기억한 값으로 되돌리지 않음
    if (restore && pairs.length === 0 && (first || navigationType !== "REPLACE")) {
      const saved = qc.getQueryData<SavedFilters>(SAVED_FILTERS_KEY)?.[screen];
      const kept = Array.isArray(saved)
        ? keys.flatMap((k) =>
            saved.filter((p): p is [string, string] => Array.isArray(p) && p[0] === k && typeof p[1] === "string"),
          )
        : [];
      if (kept.length > 0) {
        setParams(
          (prev) => {
            const next = new URLSearchParams(prev);
            for (const [k, v] of kept) next.append(k, v);
            return next;
          },
          { replace: true },
        );
        return;
      }
    }
    if (!first && restore) save(pairs);
  }, [json]);
}
