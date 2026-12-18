import { useQuery } from "@tanstack/react-query";
import type { AuditEntity, AuditLogPage } from "@leave-flow/shared";
import { useState } from "react";
import { api, qs } from "../../lib/api.ts";
import { formatTimestamp } from "../../lib/format.ts";
import { qk } from "../../lib/queries.ts";
import { Badge, ErrorText, Spinner } from "../ui/index.tsx";
import { AuditDiff } from "./AuditDiff.tsx";
import { ACTION_LABELS, actionTone } from "./labels.ts";

/** 한 번에 불러오는 기록 수 (서버 최대) */
const PAGE_SIZE = 200;

/**
 * 문서 하나(휴가원 등)의 변경 이력. 접어 두고 "기록 n건"을 누르면 최근순 목록, 줄을 누르면 변경 전·후 값.
 * 계정·접속 PC의 IP 로 누가 고쳤는지 알 수 있음
 */
export function DocHistory({ entity, entityId }: { entity: AuditEntity; entityId: number }) {
  const [open, setOpen] = useState(false);
  const [openId, setOpenId] = useState<number | null>(null);
  const params = { entity, entityId, pageSize: PAGE_SIZE };
  const logs = useQuery({
    queryKey: qk.auditLogs(params),
    queryFn: () => api.get<AuditLogPage>(`/api/audit-logs${qs(params)}`),
  });
  const total = logs.data?.total;

  return (
    <section className="doc-history">
      <button
        type="button"
        className="doc-history-toggle"
        aria-expanded={open}
        onClick={() => setOpen((v) => !v)}
      >
        <span className={["doc-history-caret", open && "is-open"].filter(Boolean).join(" ")} aria-hidden>
          ▸
        </span>
        기록 {total === undefined ? "" : `${total.toLocaleString("ko-KR")}건`}
        <span className="faint">작성·수정·출력·취소 일시와 계정·접속 PC</span>
      </button>
      {open &&
        (logs.isPending ? (
          <Spinner />
        ) : logs.error ? (
          <ErrorText error={logs.error} />
        ) : logs.data.rows.length === 0 ? (
          <div className="muted">기록이 없습니다.</div>
        ) : (
          <ul className="doc-history-list">
            {logs.data.rows.map((log) => {
              const rowOpen = openId === log.id;
              return (
                <li key={log.id}>
                  <button
                    type="button"
                    className="doc-history-row"
                    aria-expanded={rowOpen}
                    title="변경 전·후 값 보기"
                    onClick={() => setOpenId(rowOpen ? null : log.id)}
                  >
                    <span className="num nowrap">{formatTimestamp(log.at)}</span>
                    <Badge tone={actionTone(log.action)}>{ACTION_LABELS[log.action] ?? log.action}</Badge>
                    <span className="doc-history-summary">{log.summary}</span>
                    <span className="mono faint nowrap">
                      {log.memberName ? `${log.memberName} · ` : ""}
                      {log.ip || "-"}
                    </span>
                  </button>
                  {rowOpen && <AuditDiff before={log.before} after={log.after} />}
                </li>
              );
            })}
            {logs.data.total > logs.data.rows.length && (
              <li className="faint">최근 {logs.data.rows.length}건만 보입니다. 나머지는 관리 → 변경 이력에서 보세요.</li>
            )}
          </ul>
        ))}
    </section>
  );
}
