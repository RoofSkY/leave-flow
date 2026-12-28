// 로그인 상태 (화면은 components/auth)
import type { AuthState, Me } from "@leave-flow/shared";
import { useQueryClient, type QueryClient } from "@tanstack/react-query";
import { createContext, useContext } from "react";
import { useNavigate } from "react-router";
import { api } from "./api.ts";

export const AUTH_KEY = ["auth-state"] as const;

export const MeContext = createContext<Me | null>(null);

/** 로그인한 계정 (AuthGate 안에서만) */
export function useMe(): Me {
  const me = useContext(MeContext);
  if (!me) throw new Error("useMe 는 AuthGate 안에서만 쓸 수 있습니다.");
  return me;
}

/** 일반 계정은 본인 휴가원만 작성·수정·취소·복구 (출력은 모두) */
export function canManageLeaveOf(me: Me, employeeId: number): boolean {
  return me.isAdmin || me.employeeId === employeeId;
}

/** 로그인·로그아웃 뒤 서버가 돌려준 상태를 반영. 다른 계정의 화면 데이터가 남지 않게 나머지 캐시는 지움 */
export function applyAuthState(qc: QueryClient, next: AuthState): void {
  qc.removeQueries({ predicate: (q) => q.queryKey[0] !== AUTH_KEY[0] });
  qc.setQueryData(AUTH_KEY, next);
}

/** 로그아웃하고 주소를 달력으로 (다음에 로그인한 사람에게 이전 사람의 화면·필터가 이어지지 않게) */
export function useLogout(): () => Promise<void> {
  const qc = useQueryClient();
  const navigate = useNavigate();
  return async () => {
    applyAuthState(qc, await api.post<AuthState>("/api/auth/logout"));
    void navigate("/calendar", { replace: true });
  };
}
