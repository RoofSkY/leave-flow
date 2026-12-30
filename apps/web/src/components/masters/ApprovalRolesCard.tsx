import { useState, type FormEvent } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { APPROVAL_ROLE_MAX, approvalRoleInput, type ApprovalRole } from "@leave-flow/shared";
import { Button, Checkbox, ErrorText, Spinner, TextInput, useConfirm, useToast } from "../ui/index.tsx";
import { api, errorMessage } from "../../lib/api.ts";
import { invalidateLeaveData, qk, useApprovalRoles } from "../../lib/queries.ts";
import { GripIcon } from "../ui/icons.tsx";
import { useDragReorder } from "./dragReorder.ts";

/** 결재칸 이름 검사 (서버와 같은 규칙) */
function nameError(name: string): string | null {
  const r = approvalRoleInput.shape.name.safeParse(name);
  return r.success ? null : (r.error.issues[0]?.message ?? "결재칸 이름을 확인하세요.");
}

/** 설정: 출력 양식의 결재칸 (휴가원은 직원마다 고름, 시간외근무 신청서에 나올 칸은 여기서 켬) */
export function ApprovalRolesCard() {
  const qc = useQueryClient();
  const toast = useToast();
  const confirm = useConfirm();
  const roles = useApprovalRoles();
  const list = roles.data ?? [];
  const [newName, setNewName] = useState("");
  const [editing, setEditing] = useState<{ id: number; name: string } | null>(null);

  const refresh = () =>
    Promise.all([
      qc.invalidateQueries({ queryKey: qk.approvalRoles() }),
      // 이름·순서·삭제는 직원에게 저장된 결재칸과 출력 데이터에도 반영됨
      qc.invalidateQueries({ queryKey: ["employees"] }),
      invalidateLeaveData(qc),
    ]);

  const add = useMutation({
    mutationFn: (name: string) =>
      api.post<ApprovalRole>("/api/approval-roles", {
        name,
        employeeDefault: false,
        overtime: false,
        sortOrder: list.reduce((max, r) => Math.max(max, r.sortOrder), 0) + 1,
      }),
    onSuccess: async (r) => {
      setNewName("");
      toast(`'${r.name}' 결재칸을 추가했습니다.`);
      await refresh();
    },
    onError: (err) => toast(errorMessage(err), "error"),
  });

  const update = useMutation({
    mutationFn: ({ id, name, employeeDefault, overtime, sortOrder }: ApprovalRole) =>
      api.put<ApprovalRole>(`/api/approval-roles/${id}`, { name, employeeDefault, overtime, sortOrder }),
    onSuccess: async () => {
      setEditing(null);
      await refresh();
    },
    onError: (err) => toast(errorMessage(err), "error"),
  });

  const remove = useMutation({
    mutationFn: (id: number) => api.del<void>(`/api/approval-roles/${id}`),
    onSuccess: async () => {
      toast("결재칸을 삭제했습니다.");
      await refresh();
    },
    onError: (err) => toast(errorMessage(err), "error"),
  });

  const submitNew = (e: FormEvent) => {
    e.preventDefault();
    const name = newName.trim();
    const err = nameError(name);
    if (err) return toast(err, "error");
    add.mutate(name);
  };

  const saveEdit = async (r: ApprovalRole) => {
    if (!editing) return;
    const name = editing.name.trim();
    const err = nameError(name);
    if (err) return toast(err, "error");
    if (name === r.name) return setEditing(null);
    if (
      r.employeeCount > 0 &&
      !(await confirm({
        title: "결재칸 이름 바꾸기",
        message: `'${r.name}' → '${name}'\n이 칸을 고른 직원 ${r.employeeCount}명의 결재칸도 함께 바뀝니다.\n이미 작성한 휴가원도 다시 출력하면 새 이름으로 나옵니다.`,
        confirmLabel: "바꾸기",
      }))
    ) {
      return;
    }
    update.mutate({ ...r, name });
  };

  const drag = useDragReorder({ items: list, url: "/api/approval-roles/order", queryKey: qk.approvalRoles(), refresh });

  const askRemove = async (r: ApprovalRole) => {
    const effects = [
      r.employeeCount > 0 && `이 칸을 고른 직원 ${r.employeeCount}명의 휴가원 결재란에서 빠집니다.`,
      r.overtime && "시간외근무 신청서 결재란에서 빠집니다.",
    ].filter(Boolean);
    const ok = await confirm({
      title: "결재칸 삭제",
      message: [`'${r.name}' 결재칸을 삭제할까요?`, ...effects].join("\n"),
      confirmLabel: "삭제",
      danger: true,
    });
    if (ok) remove.mutate(r.id);
  };

  return (
    <section className="card">
      <h2 className="section-title">결재칸</h2>
      <p className="settings-item-desc">
        출력 양식의 결재란에 나오는 칸입니다. 위에서부터 순서대로 양식의 왼쪽부터 나옵니다. 휴가원에는 직원 정보에서
        직원마다 고른 칸이, 시간외근무 신청서에는 &apos;시간외근무&apos;를 켠 칸이 나옵니다. &apos;새 직원 기본&apos;을 켠
        칸은 직원을 추가할 때 처음부터 골라져 있습니다. {APPROVAL_ROLE_MAX}개까지 만들 수 있습니다.
      </p>

      <form className="row" onSubmit={submitNew} style={{ marginBottom: 12 }}>
        <TextInput
          value={newName}
          placeholder="새 결재칸 이름 (예: 부장)"
          aria-label="새 결재칸 이름"
          maxLength={10}
          onChange={(e) => setNewName(e.target.value)}
        />
        <Button type="submit" variant="primary" disabled={add.isPending || !newName.trim()}>
          추가
        </Button>
      </form>

      {roles.isPending ? (
        <Spinner />
      ) : roles.error ? (
        <ErrorText error={roles.error} />
      ) : (
        <ul className="dept-list" {...drag.listProps}>
          {list.map((r) => (
            <li
              key={r.id}
              className={["dept-row", drag.rowClass(r.id)].filter(Boolean).join(" ")}
              {...drag.rowProps(r.id)}
            >
              {editing?.id === r.id ? (
                <form
                  className="row dept-edit"
                  onSubmit={(e) => {
                    e.preventDefault();
                    void saveEdit(r);
                  }}
                >
                  <TextInput
                    autoFocus
                    value={editing.name}
                    maxLength={10}
                    aria-label="결재칸 이름"
                    onChange={(e) => setEditing({ id: r.id, name: e.target.value })}
                    onKeyDown={(e) => {
                      if (e.key === "Escape") {
                        e.stopPropagation();
                        setEditing(null);
                      }
                    }}
                  />
                  <Button type="submit" size="sm" variant="primary" disabled={update.isPending}>
                    저장
                  </Button>
                  <Button size="sm" onClick={() => setEditing(null)}>
                    취소
                  </Button>
                </form>
              ) : (
                <>
                  <span {...drag.handleProps(r.id)}>
                    <GripIcon />
                  </span>
                  <span className="dept-name">{r.name}</span>
                  <span className="muted dept-count">직원 {r.employeeCount}명</span>
                  <span className="spacer" />
                  <Checkbox
                    label="새 직원 기본"
                    checked={r.employeeDefault}
                    disabled={update.isPending}
                    onChange={(on) => update.mutate({ ...r, employeeDefault: on })}
                  />
                  <Checkbox
                    label="시간외근무"
                    checked={r.overtime}
                    disabled={update.isPending}
                    onChange={(on) => update.mutate({ ...r, overtime: on })}
                  />
                  <Button size="sm" onClick={() => setEditing({ id: r.id, name: r.name })}>
                    이름 바꾸기
                  </Button>
                  <Button size="sm" disabled={remove.isPending} onClick={() => void askRemove(r)}>
                    삭제
                  </Button>
                </>
              )}
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
