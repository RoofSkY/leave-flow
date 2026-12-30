import type { FooterImage, Settings } from "@leave-flow/shared";
import { execute, queryOne, type Db } from "../db/index.ts";

/** settings 테이블 값 읽기 (JSON) */
export function getValue<T>(db: Db, key: string, fallback: T): T {
  const row = queryOne<{ value: string }>(db, "SELECT value FROM settings WHERE key = ?", [key]);
  if (!row) return fallback;
  try {
    return JSON.parse(row.value) as T;
  } catch {
    return fallback;
  }
}

export function setValue(db: Db, key: string, value: unknown): void {
  execute(
    db,
    "INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value",
    [key, JSON.stringify(value)],
  );
}

const WORK_START_KEY = "employee.defaultWorkStart";
const WORK_END_KEY = "employee.defaultWorkEnd";

/** 직원 근무시간 기본값 (설정하지 않았을 때) */
const DEFAULT_WORK_START = "09:00";
const DEFAULT_WORK_END = "18:00";

export function getSettings(db: Db): Settings {
  return {
    defaultWorkStart: getValue<string>(db, WORK_START_KEY, DEFAULT_WORK_START),
    defaultWorkEnd: getValue<string>(db, WORK_END_KEY, DEFAULT_WORK_END),
  };
}

export function saveSettings(db: Db, s: Settings): void {
  setValue(db, WORK_START_KEY, s.defaultWorkStart);
  setValue(db, WORK_END_KEY, s.defaultWorkEnd);
}

const AUTO_GRANT_KEY = "grants.auto";

/** 부여 규칙의 부여 방식: true = 자동으로 부여, false(기본) = 관리자가 확인하고 부여 */
export const getAutoGrant = (db: Db): boolean => getValue<boolean>(db, AUTO_GRANT_KEY, false);
export const saveAutoGrant = (db: Db, auto: boolean): void => setValue(db, AUTO_GRANT_KEY, auto);

const FOOTER_IMAGE_KEY = "print.footerImage";
const FOOTER_LAYOUT_KEY = "print.footerLayout";

/** 푸터 이미지 크기·위치 기본값 (원본 양식의 로고) */
const DEFAULT_FOOTER_LAYOUT: Omit<FooterImage, "image"> = { heightMm: 11, align: "right" };

/** 출력 양식의 푸터 이미지·크기·위치 */
export function getFooterImage(db: Db): FooterImage {
  return {
    image: getValue<string | null>(db, FOOTER_IMAGE_KEY, null),
    ...getValue(db, FOOTER_LAYOUT_KEY, DEFAULT_FOOTER_LAYOUT),
  };
}

export function saveFooterImage(db: Db, { image, heightMm, align }: FooterImage): void {
  setValue(db, FOOTER_IMAGE_KEY, image);
  setValue(db, FOOTER_LAYOUT_KEY, { heightMm, align });
}

/** 시스템 상태 값 키 (백업·업데이트 기록) */
export const SYSTEM_KEYS = {
  lastBackupAt: "system.lastBackupAt",
  lastBackupError: "system.lastBackupError",
  lastUpdateCheckAt: "system.lastUpdateCheckAt",
  lastUpdatedAt: "system.lastUpdatedAt",
  latestVersion: "system.latestVersion",
} as const;
