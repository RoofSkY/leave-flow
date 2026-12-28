// 로그인 화면, 새 비밀번호 정하기, 계정 설정 창
import type { AuthState } from "@leave-flow/shared";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useState, type FormEvent, type ReactNode } from "react";
import { UNAUTHORIZED_EVENT, api, errorMessage } from "../../lib/api.ts";
import { AUTH_KEY, MeContext, applyAuthState, useLogout, useMe } from "../../lib/auth.tsx";
import { useSavedFiltersQuery } from "../../lib/savedFilters.ts";
import { EyeIcon, LockIcon, UserIcon } from "../ui/icons.tsx";
import {
  Button,
  Checkbox,
  ErrorText,
  Field,
  Modal,
  Spinner,
  TextInput,
  useGuardedClose,
  useToast,
} from "../ui/index.tsx";
import "./auth.css";

/** 로그인 상태에 따라 화면을 고름. 로그인하고 비밀번호도 바꾼 뒤에만 children(프로그램 화면) */
export function AuthGate({ children }: { children: ReactNode }) {
  const qc = useQueryClient();
  const state = useQuery({ queryKey: AUTH_KEY, queryFn: () => api.get<AuthState>("/api/auth/state") });

  // 다른 API 가 401 을 받으면 상태를 다시 확인 → 로그인 화면으로
  useEffect(() => {
    const onUnauthorized = () => void qc.invalidateQueries({ queryKey: AUTH_KEY });
    window.addEventListener(UNAUTHORIZED_EVENT, onUnauthorized);
    return () => window.removeEventListener(UNAUTHORIZED_EVENT, onUnauthorized);
  }, [qc]);

  if (state.isPending) return <Spinner />;
  // 처음 확인에 실패했을 때만 오류 화면. 다시 확인하다 실패하면(서버 재시작 중 등) 보던 화면·입력하던 내용을 그대로 둠
  if (state.data === undefined) {
    return (
      <div className="page">
        <ErrorText error={state.error} />
      </div>
    );
  }
  const { me } = state.data;
  if (!me) return <LoginPage />;
  if (me.mustChangePassword) return <ForcedPasswordPage />;
  return (
    <MeContext.Provider value={me}>
      <SavedFiltersGate>{children}</SavedFiltersGate>
    </MeContext.Provider>
  );
}

/** 계정마다 기억한 필터를 먼저 불러온 뒤 화면을 보여 줌 (못 불러와도 화면은 엶) */
function SavedFiltersGate({ children }: { children: ReactNode }) {
  const filters = useSavedFiltersQuery();
  return filters.isPending ? <Spinner /> : children;
}

function AuthCard({
  icon,
  title,
  subtitle,
  children,
}: {
  icon: ReactNode;
  title: string;
  subtitle?: string;
  children: ReactNode;
}) {
  return (
    <div className="auth-screen">
      <div className="auth-card">
        <div className="auth-icon">{icon}</div>
        <h1 className="auth-title">{title}</h1>
        {subtitle && <p className="auth-subtitle">{subtitle}</p>}
        {children}
      </div>
    </div>
  );
}

/** 비밀번호 칸 (눈 모양 버튼으로 보이기·숨기기) */
function PasswordInput({
  value,
  onChange,
  placeholder,
  autoComplete,
  autoFocus,
}: {
  value: string;
  onChange: (v: string) => void;
  placeholder: string;
  autoComplete: "current-password" | "new-password";
  autoFocus?: boolean;
}) {
  const [shown, setShown] = useState(false);
  return (
    <div className="auth-pw">
      <TextInput
        type={shown ? "text" : "password"}
        value={value}
        placeholder={placeholder}
        aria-label={placeholder}
        autoComplete={autoComplete}
        autoFocus={autoFocus}
        onChange={(e) => onChange(e.target.value)}
      />
      <button
        type="button"
        className="auth-pw-eye"
        title={shown ? "비밀번호 숨기기" : "비밀번호 보기"}
        aria-label={shown ? "비밀번호 숨기기" : "비밀번호 보기"}
        onClick={() => setShown((s) => !s)}
      >
        <EyeIcon off={shown} />
      </button>
    </div>
  );
}

/** 폼 제출: 보내는 동안 버튼을 막고, 실패하면 서버 메시지를 보여줌 */
function useSubmit() {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const run = async (e: FormEvent, task: () => Promise<void>) => {
    e.preventDefault();
    if (busy) return;
    setBusy(true);
    setError("");
    try {
      await task();
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  };
  return { busy, error, setError, run };
}

function LoginPage() {
  const qc = useQueryClient();
  const [loginId, setLoginId] = useState("");
  const [password, setPassword] = useState("");
  const [remember, setRemember] = useState(false);
  const { busy, error, run } = useSubmit();
  return (
    <AuthCard icon={<UserIcon />} title="로그인">
      <form
        className="auth-form"
        onSubmit={(e) =>
          run(e, async () =>
            applyAuthState(qc, await api.post<AuthState>("/api/auth/login", { loginId, password, remember })),
          )
        }
      >
        <TextInput
          value={loginId}
          placeholder="아이디"
          aria-label="아이디"
          autoComplete="username"
          autoFocus
          onChange={(e) => setLoginId(e.target.value)}
        />
        <PasswordInput value={password} onChange={setPassword} placeholder="비밀번호" autoComplete="current-password" />
        <div className="auth-check">
          <Checkbox label="자동 로그인" checked={remember} onChange={setRemember} />
        </div>
        {error && <p className="auth-error">{error}</p>}
        <button type="submit" className="auth-submit" disabled={busy}>
          로그인
        </button>
      </form>
      <p className="auth-note">비밀번호를 잊은 경우 관리자에게 초기화를 요청해 주세요</p>
    </AuthCard>
  );
}

/** 처음 로그인한 계정(admin, 관리자가 추가한 계정), 비밀번호를 초기화한 계정: 새 비밀번호를 정해야 화면이 열림 */
function ForcedPasswordPage() {
  const qc = useQueryClient();
  const logout = useLogout();
  const [current, setCurrent] = useState("");
  const [next, setNext] = useState("");
  const [confirmNext, setConfirmNext] = useState("");
  const { busy, error, setError, run } = useSubmit();

  const submit = (e: FormEvent) => {
    if (next !== confirmNext) {
      e.preventDefault();
      setError("새 비밀번호 확인이 새 비밀번호와 다릅니다.");
      return;
    }
    void run(e, async () => {
      // 아이디는 보내지 않음 (그대로)
      qc.setQueryData(
        AUTH_KEY,
        await api.put<AuthState>("/api/auth/account", { currentPassword: current, newPassword: next }),
      );
    });
  };

  return (
    <AuthCard icon={<LockIcon />} title="새 비밀번호 정하기" subtitle="계속하려면 새 비밀번호를 정해 주세요.">
      <form className="auth-form" onSubmit={submit}>
        <PasswordInput
          value={current}
          onChange={setCurrent}
          placeholder="지금 비밀번호"
          autoComplete="current-password"
          autoFocus
        />
        <PasswordInput value={next} onChange={setNext} placeholder="새 비밀번호 (4자 이상)" autoComplete="new-password" />
        <PasswordInput
          value={confirmNext}
          onChange={setConfirmNext}
          placeholder="새 비밀번호 확인"
          autoComplete="new-password"
        />
        {error && <p className="auth-error">{error}</p>}
        <button type="submit" className="auth-submit" disabled={busy}>
          저장
        </button>
      </form>
      <div className="auth-links">
        <button type="button" className="auth-link" onClick={() => void logout()}>
          로그아웃
        </button>
      </div>
    </AuthCard>
  );
}

/** 상단 메뉴의 [계정 설정]: 지금 비밀번호를 확인하고 아이디·비밀번호를 바꿈 */
export function AccountModal({ onClose }: { onClose: () => void }) {
  const me = useMe();
  const qc = useQueryClient();
  const toast = useToast();
  // 창을 열 때의 아이디. 고치지 않았으면 아이디는 보내지 않음 (창을 연 사이 관리자가 바꾼 아이디를 예전 값으로 되돌리지 않게)
  const [openedLoginId] = useState(me.loginId);
  const [loginId, setLoginId] = useState(openedLoginId);
  const [current, setCurrent] = useState("");
  const [next, setNext] = useState("");
  const [confirmNext, setConfirmNext] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  // 지금 비밀번호는 브라우저가 자동으로 채울 수 있어 비교에서 뺌
  const requestClose = useGuardedClose({ loginId, next, confirmNext }, onClose, busy);

  const save = async () => {
    const idChanged = loginId.trim() !== openedLoginId;
    if (!idChanged && !next) {
      setError("바꿀 아이디나 새 비밀번호를 입력하세요.");
      return;
    }
    if (next !== confirmNext) {
      setError("새 비밀번호 확인이 새 비밀번호와 다릅니다.");
      return;
    }
    setBusy(true);
    setError("");
    try {
      qc.setQueryData(
        AUTH_KEY,
        await api.put<AuthState>("/api/auth/account", {
          loginId: idChanged ? loginId : undefined,
          currentPassword: current,
          newPassword: next,
        }),
      );
      toast("계정 설정을 저장했습니다.");
      onClose();
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal
      open
      title="계정 설정"
      onClose={requestClose}
      footer={
        <>
          <Button onClick={requestClose} disabled={busy}>
            닫기
          </Button>
          <Button variant="primary" onClick={() => void save()} disabled={busy}>
            {busy ? "저장 중…" : "저장"}
          </Button>
        </>
      }
    >
      <div className="stack">
        <Field label="아이디" required hint="영문·숫자 2~20자">
          <TextInput value={loginId} autoComplete="username" onChange={(e) => setLoginId(e.target.value)} />
        </Field>
        <Field label="새 비밀번호" hint="바꾸지 않으려면 비워 두세요. 4자 이상. 바꾸면 다른 PC에서 로그인한 것은 끊깁니다.">
          <TextInput type="password" value={next} autoComplete="new-password" onChange={(e) => setNext(e.target.value)} />
        </Field>
        <Field label="새 비밀번호 확인">
          <TextInput
            type="password"
            value={confirmNext}
            autoComplete="new-password"
            onChange={(e) => setConfirmNext(e.target.value)}
          />
        </Field>
        <Field label="지금 비밀번호" required hint="저장하려면 지금 비밀번호를 입력하세요.">
          <TextInput
            type="password"
            value={current}
            autoComplete="current-password"
            onChange={(e) => setCurrent(e.target.value)}
          />
        </Field>
        {error && <p className="field-error">{error}</p>}
      </div>
    </Modal>
  );
}
