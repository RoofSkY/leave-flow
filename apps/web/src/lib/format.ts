// 화면 표시용 형식 (출력 양식용 형식은 @leave-flow/shared 의 formatPeriod·formatDotDate 사용)
import { WEEKDAY_LABELS, addDays, formatLeaveMinutes, localToday, weekdayOf, type BalanceRow } from "@leave-flow/shared";

/** "2026-10-01" → "10월 1일 (목)" */
export function formatDateKo(date: string, withYear = false): string {
  const y = Number(date.slice(0, 4));
  const m = Number(date.slice(5, 7));
  const d = Number(date.slice(8, 10));
  const wd = WEEKDAY_LABELS[weekdayOf(date)];
  return `${withYear ? `${y}년 ` : ""}${m}월 ${d}일 (${wd})`;
}

/** "2026-10-01T10:00" → "10월 1일 (목) 10:00" */
function formatDateTimeKo(dateTime: string, withYear = false): string {
  return `${formatDateKo(dateTime.slice(0, 10), withYear)} ${dateTime.slice(11, 16)}`;
}

/** 기간: 같은 날이면 "10월 1일 (목) 10:00~19:00" (withYear 면 "2026년 10월 1일 (목) …") */
export function formatRangeKo(startAt: string, endAt: string, withYear = false): string {
  if (startAt.slice(0, 10) === endAt.slice(0, 10)) {
    return `${formatDateKo(startAt.slice(0, 10), withYear)} ${startAt.slice(11, 16)}~${endAt.slice(11, 16)}`;
  }
  return `${formatDateTimeKo(startAt, withYear)} ~ ${formatDateTimeKo(endAt, withYear)}`;
}

/** 목록(표)의 날짜: "2026-10-01" → "2026.10.01 (목)" */
export function formatDateList(date: string): string {
  return `${date.slice(0, 10).replaceAll("-", ".")} (${WEEKDAY_LABELS[weekdayOf(date.slice(0, 10))]})`;
}

/** 목록(표)의 기간: 같은 날이면 "2026.10.01 (목) 10:00~19:00" */
export function formatRangeList(startAt: string, endAt: string): string {
  const start = `${formatDateList(startAt)} ${startAt.slice(11, 16)}`;
  return startAt.slice(0, 10) === endAt.slice(0, 10)
    ? `${start}~${endAt.slice(11, 16)}`
    : `${start} ~ ${formatDateList(endAt)} ${endAt.slice(11, 16)}`;
}

/** 기록 일시 "2026-10-19 09:00:00" → "2026.10.19 09:00" */
export function formatTimestamp(ts: string | null | undefined): string {
  if (!ts) return "-";
  return `${ts.slice(0, 4)}.${ts.slice(5, 7)}.${ts.slice(8, 10)} ${ts.slice(11, 16)}`;
}

/** 분 → "2시간 30분" (단위 없이 시간으로) */
export function formatHoursKo(minutes: number): string {
  const h = Math.floor(Math.abs(minutes) / 60);
  const m = Math.abs(minutes) % 60;
  const sign = minutes < 0 ? "-" : "";
  if (h && m) return `${sign}${h}시간 ${m}분`;
  if (h) return `${sign}${h}시간`;
  return `${sign}${m}분`;
}

export function currentYear(): number {
  return Number(localToday().slice(0, 4));
}

export { localToday };

/** 이 날 수 안에 소멸하면 "곧 소멸"로 강조 */
const EXPIRY_SOON_DAYS = 60;

/**
 * 잔여 옆에 보일 소멸 예정 (BalanceRow.nextExpiry): "6.22 소멸 3일" (올해가 아니면 "2027.2.28 소멸 3일").
 * 부여 후 기간 소멸은 부여분마다 날이 달라 늘 보이고, 연도별·정한 날짜 소멸은 기간이 머리글에 있으므로 60일 안에 들 때만.
 * soon = 60일 안. dayMinutes: 1일 = 그 직원의 하루 근무시간
 */
export function expiryNote(
  row: Pick<BalanceRow, "balanceMode" | "nextExpiry">,
  dayMinutes: number,
  today = localToday(),
): { text: string; soon: boolean } | null {
  const next = row.nextExpiry;
  if (!next) return null;
  const soon = next.date <= addDays(today, EXPIRY_SOON_DAYS);
  if (row.balanceMode !== "grant_period" && !soon) return null;
  const md = `${Number(next.date.slice(5, 7))}.${Number(next.date.slice(8, 10))}`;
  const date = next.date.slice(0, 4) === today.slice(0, 4) ? md : `${next.date.slice(0, 4)}.${md}`;
  return { text: `${date} 소멸 ${formatLeaveMinutes(next.minutes, dayMinutes)}`, soon };
}
