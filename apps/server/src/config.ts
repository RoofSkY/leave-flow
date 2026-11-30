import { existsSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import path from "node:path";
import { isTimeString, type BackupSchedule } from "@leave-flow/shared";

const DEFAULT_PORT = 8082;

export interface Config {
  /** 설치 폴더 (config.json, data/, backups/ 가 있는 곳) */
  homeDir: string;
  host: string;
  port: number;
  dataDir: string;
  dbPath: string;
  /** 로컬 백업 폴더 */
  backupDir: string;
  /** NAS 백업 폴더 (예: \\NAS주소\backup\leave-flow). 없으면 null */
  nasBackupDir: string | null;
  /** 자동 백업 방식·보관 일수 (설정 화면에서 바꾸면 재시작 없이 적용) */
  backupSchedule: BackupSchedule;
  /** 빌드된 화면 폴더. 없으면 null (개발 중에는 Vite가 화면을 제공) */
  webDir: string | null;
  /** 자동 업데이트용 공개 GitHub 저장소 "owner/repo". 없으면 업데이트 기능 끔 */
  updateRepo: string | null;
  autoUpdate: boolean;
  /** 업데이트 확인 주기(시간) */
  updateCheckHours: number;
  /**
   * API 접속을 허용할 추가 호스트 이름 (소문자, 포트 제외. 예: ["leave.office.lan"]).
   * IP 주소·localhost·이 PC 이름은 항상 허용. 그 밖의 이름으로 접속하면 403 (DNS 리바인딩 차단).
   */
  allowedHosts: string[];
  logger: boolean;
}

/** config.json 에 쓸 수 있는 값 (모두 선택) */
interface ConfigFile {
  host?: string;
  port?: number;
  dataDir?: string;
  backupDir?: string;
  nasBackupDir?: string | null;
  /** 서버가 시작될 때마다 백업 */
  backupOnStart?: boolean;
  /** N시간마다 백업 (1~24), null = 끔 */
  backupIntervalHours?: number | null;
  /** 매일 백업 시각들 ["HH:MM", …]. [] = 끔 */
  backupTimes?: string[];
  /** 예전 설정: 매일 백업 시각 하나 (backupTimes 가 없을 때만 씀) */
  backupTime?: string;
  /** 0 = 지우지 않음 */
  backupKeepDays?: number;
  updateRepo?: string | null;
  autoUpdate?: boolean;
  updateCheckHours?: number;
  /** IP 주소·localhost·이 PC 이름 외에 접속을 허용할 호스트 이름 */
  allowedHosts?: string[];
  logger?: boolean;
}

function readConfigFile(homeDir: string): ConfigFile {
  const file = path.join(homeDir, "config.json");
  if (!existsSync(file)) return {};
  try {
    return JSON.parse(readFileSync(file, "utf8").replace(/^\uFEFF/, "")) as ConfigFile;
  } catch (err) {
    throw new Error(`config.json 을 읽을 수 없습니다: ${(err as Error).message}`);
  }
}

/** config.json 의 값 하나만 바꿔 저장 (나머지 값은 그대로) */
export function saveConfigValue<K extends keyof ConfigFile>(homeDir: string, key: K, value: ConfigFile[K]): void {
  saveConfigValues(homeDir, { [key]: value });
}

/**
 * config.json 의 값 여러 개를 바꿔 저장 (나머지 값은 그대로, undefined 인 값은 지움).
 * 임시 파일에 쓴 뒤 바꿔서 반쯤 쓴 파일이 남지 않게 함
 */
export function saveConfigValues(homeDir: string, values: Partial<ConfigFile>): void {
  const file = { ...readConfigFile(homeDir), ...values };
  const target = path.join(homeDir, "config.json");
  writeFileSync(`${target}.tmp`, `${JSON.stringify(file, null, 2)}\n`, "utf8");
  renameSync(`${target}.tmp`, target);
}

/** 업데이트 확인 주기(시간): 1~576으로 보정, 숫자가 아니면 6 (setInterval 한계 약 596시간) */
function checkUpdateHours(v: unknown): number {
  if (typeof v !== "number" || !Number.isFinite(v)) return 6;
  return Math.min(576, Math.max(1, v));
}

/** 자동 백업 방식 읽기. 기본: 매일 12:30, 30일 보관. backupTimes 가 없으면 예전 backupTime 하나 */
function readBackupSchedule(file: ConfigFile): BackupSchedule {
  const times = file.backupTimes ?? [file.backupTime ?? "12:30"];
  if (!Array.isArray(times) || !times.every((t) => typeof t === "string" && isTimeString(t))) {
    throw new Error(`backupTimes 형식이 올바르지 않습니다: ${JSON.stringify(times)}`);
  }
  const hours = file.backupIntervalHours ?? null;
  if (hours !== null && !(Number.isInteger(hours) && hours >= 1 && hours <= 24)) {
    throw new Error(`backupIntervalHours 는 1~24 사이 정수여야 합니다: ${hours}`);
  }
  const keepDays = file.backupKeepDays ?? 30;
  if (!Number.isInteger(keepDays) || keepDays < 0) {
    throw new Error(`backupKeepDays 는 0 이상 정수여야 합니다: ${keepDays}`);
  }
  return {
    onStart: file.backupOnStart === true,
    intervalHours: hours,
    times: [...new Set(times)].sort(),
    keepDays,
  };
}

export function loadConfig(
  env: NodeJS.ProcessEnv = process.env,
  defaults: { webDir?: string | null } = {},
): Config {
  const homeDir = path.resolve(env.LEAVE_FLOW_HOME ?? process.cwd());
  const file = readConfigFile(homeDir);
  const resolve = (p: string) => path.resolve(homeDir, p);

  const port = Number(env.LEAVE_FLOW_PORT ?? file.port ?? DEFAULT_PORT);
  if (!Number.isInteger(port) || port <= 0 || port > 65535) {
    throw new Error(`포트 값이 올바르지 않습니다: ${port}`);
  }

  const backupSchedule = readBackupSchedule(file);

  const dataDir = resolve(env.LEAVE_FLOW_DATA_DIR ?? file.dataDir ?? "data");
  const webDirRaw = env.LEAVE_FLOW_WEB_DIR ?? defaults.webDir ?? null;
  const webDir = webDirRaw && existsSync(path.join(webDirRaw, "index.html")) ? path.resolve(webDirRaw) : null;
  const repo = (file.updateRepo ?? "").trim();

  return {
    homeDir,
    // 사무실 LAN의 다른 PC가 접속해야 하므로 기본은 모든 인터페이스
    host: env.LEAVE_FLOW_HOST ?? file.host ?? "0.0.0.0",
    port,
    dataDir,
    dbPath: path.join(dataDir, "leave-flow.db"),
    backupDir: resolve(file.backupDir ?? "backups"),
    nasBackupDir: file.nasBackupDir?.trim() ? file.nasBackupDir.trim() : null,
    backupSchedule,
    webDir,
    updateRepo: /^[\w.-]+\/[\w.-]+$/.test(repo) ? repo : null,
    autoUpdate: file.autoUpdate ?? true,
    updateCheckHours: checkUpdateHours(file.updateCheckHours),
    allowedHosts: Array.isArray(file.allowedHosts)
      ? file.allowedHosts
          .filter((h): h is string => typeof h === "string")
          .map((h) => h.trim().toLowerCase())
          .filter(Boolean)
      : [],
    logger: file.logger ?? true,
  };
}
