import { memberCreateInput, type Me, type Member } from "@leave-flow/shared";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useId, useState } from "react";
import "../../components/admin-reports/admin-reports.css";
import { EmployeeSelect } from "../../components/form/index.tsx";
import { checkInput, type FieldErrors } from "../../components/masters/formErrors.ts";
import {
  Badge,
  Button,
  Callout,
  ErrorText,
  Field,
  Modal,
  PageHeader,
  Spinner,
  TextInput,
  useConfirm,
  useGuardedClose,
  useToast,
} from "../../components/ui/index.tsx";
import { api, errorMessage } from "../../lib/api.ts";
import { useMe } from "../../lib/auth.tsx";
import { qk, useEmployees } from "../../lib/queries.ts";

/** admin 계정은 아무도 못 바꾸고(본인은 계정 설정에서), 관리자 계정은 admin 만 바꿈 (서버와 같은 규칙) */
const canManage = (me: Me, m: Member) => !m.isSuper && (!m.isAdmin || me.isSuper);

const employeeText = (m: Member) => (m.employeeName ? `${m.employeeName}${m.department ? ` · ${m.department}` : ""}` : "-");

export function MembersPage() {
  const me = useMe();
  const qc = useQueryClient();
  const toast = useToast();
  const confirm = useConfirm();
  const members = useQuery({ queryKey: qk.members(), queryFn: () => api.get<Member[]>("/api/members") });
  const [adding, setAdding] = useState(false);
  const [renaming, setRenaming] = useState<Member | null>(null);
  const [resetting, setResetting] = useState<Member | null>(null);
  const [busy, setBusy] = useState(false);

  const refresh = () => qc.invalidateQueries({ queryKey: qk.members() });

  /** 확인 창 → 요청 → 알림 → 다시 불러오기 */
  const act = async (
    ask: { title: string; message: string; confirmLabel: string; danger?: boolean },
    request: () => Promise<unknown>,
    done: string,
  ) => {
    if (!(await confirm(ask))) return;
    setBusy(true);
    try {
      await request();
      toast(done);
      await refresh();
    } catch (err) {
      toast(errorMessage(err), "error");
    } finally {
      setBusy(false);
    }
  };

  const remove = (m: Member) =>
    act(
      {
        title: "계정 삭제",
        message: `${m.loginId}(${employeeText(m)}) 계정을 삭제할까요?\n직원 정보와 휴가원은 그대로 남고, 그 직원의 계정은 다시 추가할 수 있습니다.`,
        confirmLabel: "삭제",
        danger: true,
      },
      () => api.post(`/api/members/${m.id}/delete`),
      `${m.loginId} 계정을 삭제했습니다.`,
    );
  const toggleAdmin = (m: Member) =>
    act(
      m.isAdmin
        ? { title: "관리자 권한 빼기", message: `${m.loginId}의 관리자 권한을 뺄까요?`, confirmLabel: "빼기", danger: true }
        : {
            title: "관리자 권한 주기",
            message: `${m.loginId}에게 관리자 권한을 줄까요?\n관리 메뉴(직원·휴가 종류·설정·회원 등)를 모두 쓸 수 있고 모든 직원의 휴가원을 고칠 수 있습니다.`,
            confirmLabel: "주기",
          },
      () => api.put(`/api/members/${m.id}/admin`, { isAdmin: !m.isAdmin }),
      m.isAdmin ? `${m.loginId}의 관리자 권한을 뺐습니다.` : `${m.loginId}에게 관리자 권한을 줬습니다.`,
    );

  const list = members.data ?? [];

  return (
    <div className="stack">
      <PageHeader
        title="회원"
        description="계정을 추가하고, 아이디 변경·비밀번호 초기화·계정 삭제를 합니다."
        actions={
          <Button variant="primary" onClick={() => setAdding(true)} disabled={members.isPending}>
            계정 추가
          </Button>
        }
      />
      <Callout tone="info">
        <span>
          직원 계정은 관리자가 추가합니다. 처음 로그인하면 임시 비밀번호를 새 비밀번호로 바꿔야 합니다. 본인의 아이디·비밀번호는 상단
          메뉴의 [계정 설정]에서 바꿉니다.
          {me.isSuper ? " 관리자 권한은 admin 계정만 주고 뺄 수 있습니다." : " 관리자 권한 주기·빼기와 관리자 계정 관리는 admin 계정만 할 수 있습니다."}
        </span>
      </Callout>

      {members.isPending ? (
        <Spinner />
      ) : members.error ? (
        <ErrorText error={members.error} />
      ) : (
        <div className="table-wrap">
          <table className="table">
            <thead>
              <tr>
                <th>아이디</th>
                <th>직원</th>
                <th>권한</th>
                <th aria-label="작업" />
              </tr>
            </thead>
            <tbody>
              {list.map((m) => (
                <tr key={m.id}>
                  <td className="nowrap mono">{m.loginId}</td>
                  <td>{employeeText(m)}</td>
                  <td className="nowrap">{m.isAdmin ? <Badge tone="accent">관리자</Badge> : <span className="muted">일반</span>}</td>
                  <td className="report-actions">
                    {me.isSuper && !m.isSuper && (
                      <>
                        <Button size="sm" disabled={busy} onClick={() => void toggleAdmin(m)}>
                          {m.isAdmin ? "관리자 권한 빼기" : "관리자 권한 주기"}
                        </Button>{" "}
                      </>
                    )}
                    {canManage(me, m) && (
                      <>
                        <Button size="sm" disabled={busy} onClick={() => setRenaming(m)}>
                          아이디 변경
                        </Button>{" "}
                        <Button size="sm" disabled={busy} onClick={() => setResetting(m)}>
                          비밀번호 초기화
                        </Button>{" "}
                        <Button size="sm" variant="ghost" disabled={busy} onClick={() => void remove(m)}>
                          삭제
                        </Button>
                      </>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {adding && (
        <AddMemberModal
          members={list}
          onClose={() => setAdding(false)}
          onDone={async () => {
            setAdding(false);
            await refresh();
          }}
        />
      )}
      {renaming && (
        <LoginIdModal
          member={renaming}
          onClose={() => setRenaming(null)}
          onDone={async () => {
            setRenaming(null);
            await refresh();
          }}
        />
      )}
      {resetting && <ResetPasswordModal member={resetting} onClose={() => setResetting(null)} />}
    </div>
  );
}

/** 계정 추가: 연결할 직원·아이디·임시 비밀번호 (처음 로그인하면 바꿔야 함) */
function AddMemberModal({
  members,
  onClose,
  onDone,
}: {
  members: Member[];
  onClose: () => void;
  onDone: () => Promise<void>;
}) {
  const toast = useToast();
  const employees = useEmployees();
  const [employeeId, setEmployeeId] = useState<number | null>(null);
  const [loginId, setLoginId] = useState("");
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [errors, setErrors] = useState<FieldErrors>({});
  const [error, setError] = useState("");
  const formId = useId();
  const requestClose = useGuardedClose({ employeeId, loginId, password }, onClose, busy);
  // 이미 계정이 있는 직원은 뺌
  const taken = new Set(members.map((m) => m.employeeId));
  const choices = (employees.data ?? []).filter((e) => !taken.has(e.id));

  const save = async () => {
    if (busy || employees.isPending) return;
    setError("");
    const input = checkInput(memberCreateInput, { employeeId, loginId, password });
    setErrors(input.ok ? {} : input.errors);
    if (!input.ok) return;
    setBusy(true);
    try {
      const after = await api.post<Member>("/api/members", input.data);
      toast(`${after.loginId} 계정을 추가했습니다. (${after.employeeName})`);
      await onDone();
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal
      open
      title="계정 추가"
      onClose={requestClose}
      footer={
        <>
          <Button onClick={requestClose} disabled={busy}>
            닫기
          </Button>
          <Button variant="primary" type="submit" form={formId} disabled={busy || employees.isPending}>
            추가
          </Button>
        </>
      }
    >
      <form
        id={formId}
        className="stack"
        noValidate
        onSubmit={(e) => {
          e.preventDefault();
          void save();
        }}
      >
        <Field
          label="직원"
          required
          error={errors.employeeId && "직원을 선택하세요."}
          hint="활성 직원 중 아직 계정이 없는 직원"
        >
          {employees.error ? (
            <ErrorText error={employees.error} />
          ) : (
            <EmployeeSelect
              employees={choices}
              value={employeeId}
              onChange={setEmployeeId}
              disabled={employees.isPending}
              invalid={!!errors.employeeId}
            />
          )}
        </Field>
        <Field label="아이디" required error={errors.loginId} hint="영문·숫자 2~20자">
          <TextInput
            value={loginId}
            autoComplete="off"
            aria-invalid={!!errors.loginId || undefined}
            onChange={(e) => setLoginId(e.target.value)}
          />
        </Field>
        <Field
          label="임시 비밀번호"
          required
          error={errors.password}
          hint="4자 이상. 처음 로그인하면 새 비밀번호로 바꿔야 합니다."
        >
          <TextInput
            value={password}
            autoComplete="off"
            aria-invalid={!!errors.password || undefined}
            onChange={(e) => setPassword(e.target.value)}
          />
        </Field>
        {error && <p className="field-error">{error}</p>}
      </form>
    </Modal>
  );
}

/** 다른 계정의 아이디 변경 (로그인 중이던 것은 그대로) */
function LoginIdModal({ member, onClose, onDone }: { member: Member; onClose: () => void; onDone: () => Promise<void> }) {
  const toast = useToast();
  const [loginId, setLoginId] = useState(member.loginId);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const formId = useId();
  const requestClose = useGuardedClose(loginId, onClose, busy);

  const save = async () => {
    if (busy) return;
    setBusy(true);
    setError("");
    try {
      const after = await api.put<Member>(`/api/members/${member.id}/login-id`, { loginId });
      toast(`아이디를 바꿨습니다. (${member.loginId} → ${after.loginId})`);
      await onDone();
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal
      open
      title={`아이디 변경 — ${member.loginId}`}
      onClose={requestClose}
      footer={
        <>
          <Button onClick={requestClose} disabled={busy}>
            닫기
          </Button>
          <Button variant="primary" type="submit" form={formId} disabled={busy}>
            저장
          </Button>
        </>
      }
    >
      <form
        id={formId}
        noValidate
        onSubmit={(e) => {
          e.preventDefault();
          void save();
        }}
      >
        <Field label="새 아이디" required error={error || undefined} hint={`영문·숫자 2~20자 (${employeeText(member)})`}>
          <TextInput value={loginId} autoComplete="off" autoFocus onChange={(e) => setLoginId(e.target.value)} />
        </Field>
      </form>
    </Modal>
  );
}

/** 비밀번호 초기화: 임시 비밀번호를 정함 → 그 회원은 다음 로그인 때 바꿔야 함 */
function ResetPasswordModal({ member, onClose }: { member: Member; onClose: () => void }) {
  const toast = useToast();
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const formId = useId();
  const requestClose = useGuardedClose(password, onClose, busy);

  const save = async () => {
    if (busy) return;
    setBusy(true);
    setError("");
    try {
      await api.post(`/api/members/${member.id}/reset-password`, { password });
      toast(`${member.loginId}의 비밀번호를 초기화했습니다.`);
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
      title={`비밀번호 초기화 — ${member.loginId}`}
      onClose={requestClose}
      footer={
        <>
          <Button onClick={requestClose} disabled={busy}>
            닫기
          </Button>
          <Button variant="primary" type="submit" form={formId} disabled={busy}>
            초기화
          </Button>
        </>
      }
    >
      <form
        id={formId}
        noValidate
        onSubmit={(e) => {
          e.preventDefault();
          void save();
        }}
      >
        <Field
          label="임시 비밀번호"
          required
          error={error || undefined}
          hint="4자 이상. 로그인 중이던 것은 끊기고, 다음 로그인 때 새 비밀번호로 바꿔야 합니다."
        >
          <TextInput value={password} autoComplete="off" autoFocus onChange={(e) => setPassword(e.target.value)} />
        </Field>
      </form>
    </Modal>
  );
}
