// 날짜로 이동(.) 창에 쓴 말을 날짜로 바꿈
import { addDays, isDateString, isInYearRange } from "@leave-flow/shared";

const pad = (n: number) => String(n).padStart(2, "0");

/** 연·월·일로 날짜. 없는 날이면 null */
function makeDate(y: number, m: number, d: number): string | null {
  const date = `${String(y).padStart(4, "0")}-${pad(m)}-${pad(d)}`;
  return isDateString(date) && isInYearRange(date) ? date : null;
}

/** n달 뒤 같은 날 (그 달에 없는 날이면 그 달 마지막 날) */
function addMonths(date: string, n: number): string {
  const total = Number(date.slice(0, 4)) * 12 + Number(date.slice(5, 7)) - 1 + n;
  const y = Math.floor(total / 12);
  const m = (total % 12) + 1;
  const last = new Date(Date.UTC(y, m, 0)).getUTCDate();
  return `${y}-${pad(m)}-${pad(Math.min(Number(date.slice(8, 10)), last))}`;
}

const WORDS: Record<string, number> = { 그저께: -2, 그제: -2, 어제: -1, 오늘: 0, 내일: 1, 모레: 2 };
const NEAR: Record<string, number> = { 지난: -1, 저번: -1, 이번: 0, 다음: 1 };

/**
 * 예: "11월 5일", "2027년 3월", "5일", "2026-11-05", "11/5", "10주 후", "3일 전", "다음 달", "내일".
 * 연도를 빼면 올해, 일을 빼면 1일. 알아볼 수 없으면 null
 */
export function parseJumpDate(input: string, today: string): string | null {
  const s = input.replace(/\s+/g, "").replace(/\.$/, "");
  if (!s) return null;
  const year = Number(today.slice(0, 4));

  if (s in WORDS) return addDays(today, WORDS[s]!);

  let m = /^(\d+)(일|주|달|개월|년)(후|뒤|전)$/.exec(s);
  if (m) {
    const n = Number(m[1]) * (m[3] === "전" ? -1 : 1);
    const date =
      m[2] === "일" ? addDays(today, n) : m[2] === "주" ? addDays(today, n * 7) : addMonths(today, m[2] === "년" ? n * 12 : n);
    return isInYearRange(date) ? date : null;
  }

  m = /^(지난|저번|이번|다음)(주|달)$/.exec(s);
  if (m) {
    const n = NEAR[m[1]!]!;
    return m[2] === "주" ? addDays(today, n * 7) : `${addMonths(today, n).slice(0, 7)}-01`;
  }

  // 2026년 11월 5일 / 11월 5일 / 2027년 3월 / 5일
  m = /^(?:(\d{4})년)?(?:(\d{1,2})월)?(?:(\d{1,2})일)?$/.exec(s);
  if (m && (m[1] || m[2] || m[3])) {
    return makeDate(m[1] ? Number(m[1]) : year, m[2] ? Number(m[2]) : m[1] ? 1 : Number(today.slice(5, 7)), Number(m[3] ?? 1));
  }

  // 2026-11-05 / 2026.11.5 / 11/5 / 20261105
  m = /^(?:(\d{4})[-./])?(\d{1,2})[-./](\d{1,2})$/.exec(s) ?? /^(\d{4})(\d{2})(\d{2})$/.exec(s);
  if (m) return makeDate(m[1] ? Number(m[1]) : year, Number(m[2]), Number(m[3]));

  return null;
}
