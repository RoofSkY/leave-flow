import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  balanceScopeText,
  dayMinutesOf,
  distinctLeaveTypeLabels,
  formatLeaveMinutes,
  localToday,
  type BalanceRow,
  type EmployeeLedger,
  type LedgerEntry,
} from "@leave-flow/shared";
import { useRef, useState } from "react";
import { Link, useNavigate, useParams, useSearchParams } from "react-router";
import { YearSelect } from "../components/admin-reports/YearSelect.tsx";
import { LeaveDetailModal } from "../components/leave/LeaveDetailModal.tsx";
import { LeaveEditor, type EditorTarget } from "../components/leave/LeaveEditor.tsx";
import { overtimeHref } from "../components/overtime/labels.ts";
import { Badge, Button, Callout, ColorDot, EmptyState, ErrorText, PageHeader, Spinner } from "../components/ui/index.tsx";
import { api, qs } from "../lib/api.ts";
import { currentYear, expiryNote, formatDateKo, formatRangeKo } from "../lib/format.ts";
import { qk, useLeaveTypes } from "../lib/queries.ts";
import "./EmployeeLedgerPage.css";

const EXCLUDED_BADGE: Record<NonNullable<LedgerEntry["excluded"]>, { label: string; title: string }> = {
  covered: {
    label: "기존 잔여에 포함",
    title: "기존 잔여량 기준일자까지의 기록이라 그 입력의 총 부여·기존 사용에 이미 들어 있습니다.",
  },
  no_deduct: { label: "미차감", title: "이 휴가원의 사용은 잔여에서 빼지 않습니다." },
};

/** "2026-07-09" → "7.9" (year 와 해가 다르거나 year 를 주지 않으면 "2026.7.9") */
function shortDate(date: string, year?: number): string {
  const md = `${Number(date.slice(5, 7))}.${Number(date.slice(8, 10))}`;
  return date.slice(0, 4) === String(year) ? md : `${date.slice(0, 4)}.${md}`;
}

/**
 * 직원 한 명의 그 해 휴가 기록 (/balances/:employeeId?year=&type=): 부여·기존 잔여량·휴가 사용을 날짜순으로.
 * 종류를 고르면 줄마다 그 종류의 남은 양(누계). 잔여 현황·직원 관리에서 이름을 눌러 들어옴
 */
export function EmployeeLedgerPage() {
  const employeeId = Number(useParams().employeeId);
  const validId = Number.isInteger(employeeId) && employeeId > 0;
  const [params, setParams] = useSearchParams();
  const yearParam = Number(params.get("year"));
  const year = Number.isInteger(yearParam) && yearParam >= 2000 && yearParam <= 2100 ? yearParam : currentYear();
  const setParam = (key: string, value: string | null) =>
    setParams(
      (prev) => {
        const next = new URLSearchParams(prev);
        if (value === null) next.delete(key);
        else next.set(key, value);
        return next;
      },
      { replace: true },
    );
  const navigate = useNavigate();
  const qc = useQueryClient();
  const leaveTypes = useLeaveTypes(true);
  const ledger = useQuery({
    queryKey: qk.ledger(employeeId, year),
    queryFn: () => api.get<EmployeeLedger>(`/api/balances/ledger${qs({ employeeId, year })}`),
    enabled: validId,
  });

  const [editor, setEditor] = useState<{ key: number; target: EditorTarget } | null>(null);
  const [detailId, setDetailId] = useState<number | null>(null);
  const editorSeq = useRef(0);
  const openEditor = (target: EditorTarget) => {
    setDetailId(null);
    setEditor({ key: ++editorSeq.current, target });
  };

  // 들어온 화면(잔여 현황·직원 관리)으로. 주소로 바로 열었거나 새 탭이면 잔여 현황.
  // react-router 가 history.state 에 두는 idx 는 앱 안에서 이동해 온 만큼 커지고, 연도·종류를 바꾸는 replace 로는 그대로
  const backButton = (
    <Button
      onClick={() => ((window.history.state as { idx?: number } | null)?.idx ?? 0) > 0 ? navigate(-1) : navigate("/balances")}
    >
      뒤로
    </Button>
  );
  if (!validId) {
    return (
      <div className="page">
        <EmptyState title="직원을 찾을 수 없습니다.">{backButton}</EmptyState>
      </div>
    );
  }
  if (ledger.isPending) {
    return (
      <div className="page">
        <Spinner />
      </div>
    );
  }
  if (ledger.error) {
    return (
      <div className="page">
        <ErrorText error={ledger.error} />
        {backButton}
      </div>
    );
  }

  const data = ledger.data;
  const { employee } = data;
  const dayMinutes = dayMinutesOf(employee);
  const f = (m: number) => formatLeaveMinutes(m, dayMinutes);
  const label = distinctLeaveTypeLabels(data.balances);
  const balanceById = new Map(data.balances.map((b) => [b.leaveTypeId, b]));
  const typeInfo = new Map(data.types.map((t) => [t.leaveTypeId, t]));
  const ruleById = new Map((leaveTypes.data ?? []).map((t) => [t.id, t]));
  const scopeOf = (b: BalanceRow) => {
    const rule = ruleById.get(b.leaveTypeId);
    return rule ? balanceScopeText(rule, year, localToday()) : "";
  };

  // 고른 종류 (?type=). 그 해 잔여에 없는 종류면 전체
  const typeParam = Number(params.get("type"));
  const selected = balanceById.get(typeParam) ?? null;
  const setType = (id: number | null) => setParam("type", id === null ? null : String(id));
  const selectedInfo = selected ? typeInfo.get(selected.leaveTypeId) : undefined;
  const showBalance = selectedInfo !== undefined && selectedInfo.carryMinutes !== null;
  const rows = selected ? data.entries.filter((e) => e.leaveTypeId === selected.leaveTypeId) : data.entries;
  // 누적·소진: 지난해까지 남은 양부터 이어서
  const carryRow = showBalance && selected && selected.balanceMode !== "yearly" && selected.balanceMode !== "expire_date";

  return (
    <div className="page">
      <PageHeader
        title={`${employee.name} 휴가 기록`}
        description="그 해의 부여·기존 잔여량·휴가 사용을 날짜순으로 보여 줍니다. 위에서 종류를 고르면 줄마다 그 종류의 남은 양을 보여 줍니다. (1일 = 이 직원의 하루 근무시간)"
        actions={backButton}
      />
      <div className="ledger-who">
        <ColorDot color={employee.color} />
        <strong>{employee.name}</strong>
        <span className="muted">{[employee.department || "소속 없음", employee.category].filter(Boolean).join(" · ")}</span>
        {!employee.active && <Badge>비활성</Badge>}
        <span className="spacer" />
        <YearSelect value={year} onChange={(y) => setParam("year", y === currentYear() ? null : String(y))} />
      </div>

      {data.balances.length === 0 ? (
        <EmptyState title="이 직원에게 적용되는 휴가 종류가 없습니다." />
      ) : (
        <>
          <div className="ledger-cards" role="group" aria-label="휴가 종류 고르기">
            <button
              type="button"
              className={["ledger-card", !selected && "is-on"].filter(Boolean).join(" ")}
              aria-pressed={!selected}
              onClick={() => setType(null)}
            >
              <span className="ledger-card-name">전체</span>
              <span className="ledger-card-value">{data.entries.length}건</span>
              <span className="ledger-card-sub">모든 종류의 기록</span>
            </button>
            {data.balances.map((b) => {
              const on = selected?.leaveTypeId === b.leaveTypeId;
              const note = expiryNote(b, dayMinutes);
              return (
                <button
                  key={b.leaveTypeId}
                  type="button"
                  className={[
                    "ledger-card",
                    on && "is-on",
                    b.remainingMinutes !== null && b.remainingMinutes < 0 && "is-negative",
                  ]
                    .filter(Boolean)
                    .join(" ")}
                  aria-pressed={on}
                  title={b.name}
                  onClick={() => setType(on ? null : b.leaveTypeId)}
                >
                  <span className="ledger-card-name">{label(b)}</span>
                  <span className="ledger-card-value">
                    {b.remainingMinutes === null ? `사용 ${f(b.usedMinutes)}` : `잔여 ${f(b.remainingMinutes)}`}
                  </span>
                  <span className="ledger-card-sub">
                    {b.remainingMinutes === null ? "차감 안 함" : `부여 ${f(b.grantedMinutes)} · 사용 ${f(b.usedMinutes)}`}
                  </span>
                  {b.remainingMinutes !== null && <span className="ledger-card-sub">{scopeOf(b)}</span>}
                  {note && <span className={["ledger-card-expiry", note.soon && "is-soon"].filter(Boolean).join(" ")}>{note.text}</span>}
                </button>
              );
            })}
          </div>

          {selected && selectedInfo && selectedInfo.carryMinutes === null && (
            <div className="ledger-hint">
              <Callout>
                {selected.deducts
                  ? "부여 후 기간이 지나면 소멸하는 종류라 부여마다 쓸 수 있는 날이 달라 줄마다 남은 양을 셀 수 없습니다. 부여 줄의 '까지 사용'을 보세요."
                  : "잔여에서 빼지 않는 종류라 사용만 보여 줍니다."}
              </Callout>
            </div>
          )}
          {selected && selectedInfo && (selectedInfo.from !== `${year}-01-01` || selectedInfo.to !== `${year}-12-31`) && (
            <p className="muted ledger-range">
              {label(selected)} 기록 범위: {shortDate(selectedInfo.from)} ~ {shortDate(selectedInfo.to)}
            </p>
          )}

          {rows.length === 0 && !carryRow ? (
            <EmptyState title={selected ? `${year}년에 ${label(selected)} 기록이 없습니다.` : `${year}년에 기록이 없습니다.`} />
          ) : (
            <div className="table-wrap">
              <table className="table ledger-table">
                <thead>
                  <tr>
                    <th>날짜</th>
                    {!selected && <th>종류</th>}
                    <th>내용</th>
                    <th className="num">부여</th>
                    <th className="num">사용</th>
                    {showBalance && <th className="num">잔여</th>}
                  </tr>
                </thead>
                <tbody>
                  {carryRow && (
                    <tr className="ledger-carry">
                      <td className="nowrap">{year}.1.1</td>
                      <td>
                        <span className="ledger-what">지난해까지 남은 양</span>
                      </td>
                      <td />
                      <td />
                      <td className={["num nowrap", selectedInfo.carryMinutes! < 0 && "ledger-neg"].filter(Boolean).join(" ")}>
                        {f(selectedInfo.carryMinutes!)}
                      </td>
                    </tr>
                  )}
                  {rows.map((e, i) => {
                    const b = balanceById.get(e.leaveTypeId);
                    return (
                      <tr key={`${e.kind}-${e.leaveTypeId}-${e.date}-${i}`} className={e.excluded ? "is-excluded" : undefined}>
                        <td className="nowrap">{formatDateKo(e.date, e.date.slice(0, 4) !== String(year))}</td>
                        {!selected && <td className="nowrap">{b ? label(b) : "-"}</td>}
                        <td>
                          <EntryText entry={e} year={year} onOpen={setDetailId} />
                        </td>
                        <td className="num nowrap">{e.grantedMinutes ? f(e.grantedMinutes) : ""}</td>
                        <td className="num nowrap">{e.usedMinutes ? f(e.usedMinutes) : ""}</td>
                        {showBalance && (
                          <td className={["num nowrap", (e.balanceAfter ?? 0) < 0 && "ledger-neg"].filter(Boolean).join(" ")}>
                            {e.balanceAfter === null ? <span className="faint">-</span> : f(e.balanceAfter)}
                          </td>
                        )}
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </>
      )}

      {editor && (
        <LeaveEditor
          key={editor.key}
          target={editor.target}
          onClose={() => setEditor(null)}
          onSaved={(request) => {
            setEditor(null);
            qc.setQueryData(qk.leaveRequest(request.id), request);
            setDetailId(request.id);
          }}
        />
      )}
      {detailId !== null && (
        <LeaveDetailModal
          requestId={detailId}
          onClose={() => setDetailId(null)}
          onEdit={(request) => openEditor({ mode: "edit", request })}
        />
      )}
    </div>
  );
}

/** 기록 한 줄의 내용: 휴가(기간·사유, 누르면 상세) / 부여(비고, 적립이면 신청서 링크) / 기존 잔여량 입력 */
function EntryText({ entry: e, year, onOpen }: { entry: LedgerEntry; year: number; onOpen: (requestId: number) => void }) {
  const excluded = e.excluded && (
    <Badge title={EXCLUDED_BADGE[e.excluded].title}>{EXCLUDED_BADGE[e.excluded].label}</Badge>
  );
  const until = e.expiresOn && <span className="faint">{shortDate(e.expiresOn, year)}까지 사용</span>;
  if (e.kind === "leave" && e.requestId !== null && e.startAt && e.endAt) {
    const crossYear = e.startAt.slice(0, 4) !== String(year) || e.endAt.slice(0, 4) !== String(year);
    return (
      <div className="ledger-text">
        <span className="ledger-what">휴가</span>
        <button type="button" className="ledger-link" onClick={() => onOpen(e.requestId!)} title="휴가원 상세 보기">
          {formatRangeKo(e.startAt, e.endAt, crossYear)}
        </button>
        {e.note && <span className="muted ledger-note">{e.note}</span>}
        {excluded}
      </div>
    );
  }
  if (e.kind === "opening") {
    return (
      <div className="ledger-text">
        <span className="ledger-what">기존 잔여량 입력</span>
        <span className="faint">이날까지의 총 부여·기존 사용</span>
        {until}
        {excluded}
      </div>
    );
  }
  const overtime = e.source === "overtime" && e.overtimeKind && e.overtimeRequestId;
  return (
    <div className="ledger-text">
      <span className="ledger-what">{e.source === "overtime" ? "시간외근무 적립" : "부여"}</span>
      {e.note && <span className="muted ledger-note">{e.note}</span>}
      {until}
      {overtime && (
        <Link className="ledger-link" to={overtimeHref(e.overtimeKind!, e.date, e.overtimeRequestId!)}>
          신청서 보기
        </Link>
      )}
      {excluded}
    </div>
  );
}
