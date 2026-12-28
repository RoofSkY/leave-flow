import { isDateString, needsReprint, yearOf, type OvertimePrintData } from "@leave-flow/shared";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useMemo, useState } from "react";
import { flushSync } from "react-dom";
import { Link, useParams } from "react-router";
import { DateInput } from "../../components/form/index.tsx";
import { overtimeApi } from "../../components/overtime/api.ts";
import { KIND_LABEL, dotDate } from "../../components/overtime/labels.ts";
import { GeneralOvertimeSheet, SoldierOvertimeSheet } from "../../components/overtime/OvertimeSheets.tsx";
import { PrintShell } from "../../components/print/PrintShell.tsx";
import { ErrorText, Spinner } from "../../components/ui/index.tsx";
import { formatTimestamp } from "../../lib/format.ts";
import { invalidateLeaveData, qk } from "../../lib/queries.ts";

/** 시간외근무 신청서 출력. 일반 신청서는 고른 제출일(저장된 제출일, 미제출이면 오늘부터 시작)이 인쇄할 때 저장됨 (적립은 저장할 때) */
export function OvertimePrintPage() {
  const id = Number(useParams().id);
  const validId = Number.isInteger(id) && id > 0;
  const qc = useQueryClient();
  const query = useQuery({
    queryKey: [...qk.overtime(id), "print-data"],
    queryFn: () => overtimeApi.printData(id),
    enabled: validId,
  });
  // 인쇄 직전 서버가 돌려준 값 (제출일·출력일시가 정해진 상태)으로 다시 그림
  const [printed, setPrinted] = useState<OvertimePrintData | null>(null);
  /** 고른 제출일 (일반만, null = 저장된 제출일 그대로·미제출이면 오늘). 인쇄할 때 저장 */
  const [submittedOn, setSubmittedOn] = useState<string | null>(null);
  const saved = printed ?? query.data;
  const data = useMemo(
    () => (saved && submittedOn ? { ...saved, submitDate: submittedOn, year: yearOf(submittedOn) } : saved),
    [saved, submittedOn],
  );

  // PDF 로 저장할 때 파일 이름
  useEffect(() => {
    if (!data) return;
    const prev = document.title;
    const paidOn = dotDate(data.request.paidOn ?? data.submitDate);
    document.title =
      data.request.kind === "general"
        ? `시간외근무신청서 ${dotDate(data.submitDate)}`
        : data.request.kind === "award"
          ? `시간외근무신청서(특별휴가 시상) ${paidOn}`
          : `시간외근무신청서(특별휴가) ${paidOn}`;
    return () => {
      document.title = prev;
    };
  }, [data]);

  if (!validId || query.error || (!query.isPending && !data)) {
    return (
      <div className="page stack">
        <ErrorText error={query.error ?? "시간외근무 신청서를 찾을 수 없습니다."} />
        <div>
          <Link to="/overtime">시간외근무 목록으로</Link>
        </div>
      </div>
    );
  }
  if (!data) {
    return (
      <div className="page">
        <Spinner />
      </div>
    );
  }

  const r = data.request;
  const onBeforePrint = async () => {
    const result = await overtimeApi.print(id, submittedOn ?? undefined);
    flushSync(() => {
      setPrinted(result);
      setSubmittedOn(null);
    });
    void invalidateLeaveData(qc);
  };

  const lastPrinted = r.lastPrintedAt ? `최근 출력 ${formatTimestamp(r.lastPrintedAt)}` : "출력 안 함";
  let notice: { text: string; warn?: boolean } = { text: lastPrinted };
  // 이번 인쇄가 제출이거나 제출일이 바뀜 (적립은 저장할 때 이미 함)
  if (r.kind === "general" && data.submitDate !== r.submittedOn) notice = { text: "인쇄하면 이 날짜로 제출됩니다." };
  // 출력한 뒤에 수정·복구됨 (휴가원 출력 화면과 같은 안내)
  else if (needsReprint(r)) {
    notice = { warn: true, text: `출력한 뒤에 수정되었습니다. 결재받은 종이를 고쳐 주세요. (${lastPrinted})` };
  }

  return (
    <div className="otp-root">
      <PrintShell
        title={r.kind === "general" ? "시간외근무 신청서" : `${KIND_LABEL[r.kind]} 신청서`}
        onBeforePrint={onBeforePrint}
        toolbarExtra={
          <>
            {r.kind === "general" && (
              <span className="otp-submit">
                제출일
                <DateInput
                  value={data.submitDate}
                  onChange={(v) => setSubmittedOn(isDateString(v) ? v : null)}
                  ariaLabel="제출일"
                />
              </span>
            )}
            <span className={["otp-notice", notice.warn ? "otp-notice-warn" : "muted"].join(" ")} title={notice.text}>
              {notice.text}
            </span>
          </>
        }
      >
        {r.kind === "general" ? <GeneralOvertimeSheet data={data} /> : <SoldierOvertimeSheet data={data} />}
      </PrintShell>
    </div>
  );
}
