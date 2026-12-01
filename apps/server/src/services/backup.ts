// DB 백업(로컬 backups/ + NAS)·보관 기간 정리·백업 복구.
import { copyFileSync, existsSync, mkdirSync, renameSync, rmSync, statSync, unlinkSync } from "node:fs";
import { copyFile, mkdir, readdir, rename, rm, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { addDays, localTimestamp, type BackupFile } from "@leave-flow/shared";
import type { Config } from "../config.ts";
import type { AppContext } from "../context.ts";
import { execute, queryAll, queryOne, transaction, type Db } from "../db/index.ts";
import { migrations } from "../db/migrations.ts";
import { ApiError, badRequest, notFound } from "../lib/errors.ts";
import { writeAudit } from "./audit.ts";
import { SYSTEM_KEYS, setValue } from "./settings.ts";

/** 백업 사유 (파일 이름 끝에 붙음) */
type BackupReason = "daily" | "interval" | "startup" | "manual" | "pre-restore" | "pre-update" | "pre-delete";

/** leave-flow-YYYYMMDD-HHMMSS[-사유][-번호].db */
const NAME_RE = /^leave-flow-(\d{4})(\d{2})(\d{2})-(\d{2})(\d{2})(\d{2})(?:-([a-z]+(?:-[a-z]+)*))?(?:-(\d+))?\.db$/;

/** 복구 대기 파일 (서버 시작 시 DB 자리로 옮김) */
export const PENDING_RESTORE_NAME = "restore-pending.db";

/** NAS 폴더 목록을 기다리는 최대 시간 (꺼져 있으면 Windows가 오래 기다림) */
const NAS_LIST_TIMEOUT_MS = 8_000;
/** 자동 백업 실패 후 다시 시도하기까지 */
const RETRY_MS = 60 * 60_000;

interface ParsedBackupName {
  /** "YYYYMMDD" */
  day: string;
  /** "YYYY-MM-DD HH:MM:SS" */
  at: string;
  reason: string | null;
}

export function parseBackupName(name: string): ParsedBackupName | null {
  const m = NAME_RE.exec(name);
  if (!m) return null;
  return {
    day: `${m[1]}${m[2]}${m[3]}`,
    at: `${m[1]}-${m[2]}-${m[3]} ${m[4]}:${m[5]}:${m[6]}`,
    reason: m[7] ?? null,
  };
}

export function isBackupName(name: string): boolean {
  return NAME_RE.test(name);
}

const errText = (err: unknown) => (err instanceof Error ? err.message : String(err));

/** "2026-10-19 09:00:00" → "20261019-090000" */
function stamp(now: string): string {
  return `${now.slice(0, 10).replaceAll("-", "")}-${now.slice(11, 19).replaceAll(":", "")}`;
}

/** 같은 초에 여러 번 백업해도 겹치지 않는 이름 */
function uniqueName(dir: string, now: string, reason: BackupReason): string {
  const base = `leave-flow-${stamp(now)}-${reason}`;
  let name = `${base}.db`;
  for (let n = 2; existsSync(path.join(dir, name)); n++) name = `${base}-${n}.db`;
  return name;
}

/** 실행 중인 DB의 일관된 단일 파일 복사본 (VACUUM INTO). target 은 없어야 함 */
function snapshotDatabase(db: Db, target: string): void {
  db.exec(`VACUUM INTO '${target.replaceAll("'", "''")}'`);
}

/** 다른 드라이브로도 옮길 수 있는 이동 */
function moveFileSync(from: string, to: string): void {
  try {
    renameSync(from, to);
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== "EXDEV") throw err;
    copyFileSync(from, to);
    unlinkSync(from);
  }
}

/** 임시 이름으로 복사한 뒤 바꿔서, 복사 중인 파일이 백업 목록에 보이지 않게 함 */
async function copyInto(source: string, dir: string, name: string): Promise<void> {
  await mkdir(dir, { recursive: true });
  const target = path.join(dir, name);
  const partial = `${target}.partial`;
  try {
    await copyFile(source, partial);
    await rename(partial, target);
  } catch (err) {
    await rm(partial, { force: true }).catch(() => {});
    throw err;
  }
}

function backupDirOf(config: Config, location: BackupFile["location"]): string | null {
  return location === "local" ? config.backupDir : config.nasBackupDir;
}

/** 이 폴더에 실제로 쓸 수 있는지 시험 (폴더 만들기 + 시험 파일 쓰기·지우기). 반환: 실패 이유 (쓸 수 있으면 null) */
export async function checkWritableDir(dir: string): Promise<string | null> {
  const probe = path.join(dir, `.leave-flow-write-test-${process.pid}`);
  const attempt = (async () => {
    await mkdir(dir, { recursive: true });
    await writeFile(probe, "");
    await rm(probe, { force: true });
    return null;
  })().catch(errText);
  return withTimeout(attempt, NAS_LIST_TIMEOUT_MS, `${NAS_LIST_TIMEOUT_MS / 1000}초 안에 응답이 없습니다.`);
}

/** 로컬 backups/ 의 백업 파일을 NAS 폴더로 복사. 반환: 실패 이유 (성공했거나 NAS를 쓰지 않으면 null) */
async function copyToNas(config: Config, name: string): Promise<string | null> {
  if (!config.nasBackupDir) return null;
  try {
    await copyInto(path.join(config.backupDir, name), config.nasBackupDir, name);
    return null;
  } catch (err) {
    return `NAS 복사 실패: ${errText(err)}`;
  }
}

/**
 * 지금 DB를 백업. 로컬 backups/ 에 만든 뒤 NAS 폴더로 복사.
 * NAS 복사 실패는 로컬 백업을 실패시키지 않고 lastBackupError 에 기록.
 * 수동 백업(manual)만 변경 이력에 남김.
 */
export async function createBackup(
  ctx: AppContext,
  reason: BackupReason,
  opts: { ip?: string } = {},
): Promise<BackupFile> {
  return (await backupWithNasResult(ctx, reason, opts)).file;
}

/** createBackup + NAS 복사 결과 (자동 백업이 NAS 복사만 나중에 다시 하려고 씀) */
async function backupWithNasResult(
  ctx: AppContext,
  reason: BackupReason,
  opts: { ip?: string },
): Promise<{ file: BackupFile; nasError: string | null }> {
  const { db, config } = ctx;
  const now = ctx.now();
  let file = "";
  try {
    mkdirSync(config.backupDir, { recursive: true });
    file = path.join(config.backupDir, uniqueName(config.backupDir, now, reason));
    rmSync(`${file}.partial`, { force: true });
    snapshotDatabase(db, `${file}.partial`);
    renameSync(`${file}.partial`, file);
  } catch (err) {
    if (file) rmSync(`${file}.partial`, { force: true });
    transaction(db, () => setValue(db, SYSTEM_KEYS.lastBackupError, `백업 실패: ${errText(err)}`));
    throw new ApiError(500, `백업하지 못했습니다. (${errText(err)})`);
  }
  const name = path.basename(file);

  const nasError = await copyToNas(config, name);

  transaction(db, () => {
    setValue(db, SYSTEM_KEYS.lastBackupAt, now);
    setValue(db, SYSTEM_KEYS.lastBackupError, nasError);
    if (reason === "manual") {
      writeAudit(
        db,
        opts.ip ?? "",
        {
          entity: "system",
          action: "backup",
          summary: `수동 백업: ${name}${nasError ? " (NAS 복사 실패)" : ""}`,
          after: { name, nas: config.nasBackupDir ? !nasError : null },
        },
        now,
      );
    }
  });

  await pruneBackups(config, ctx.today());
  return { file: { name, location: "local", size: statSync(file).size, modifiedAt: now }, nasError };
}

/** 보관 일수(backupSchedule.keepDays, 0 = 지우지 않음)보다 오래된 백업 삭제 (이름 규칙에 맞는 파일만). 반환: 지운 파일 이름 */
export async function pruneBackups(config: Config, today: string): Promise<string[]> {
  const keepDays = config.backupSchedule.keepDays;
  if (keepDays < 1) return [];
  const cutoff = addDays(today, -keepDays).replaceAll("-", "");
  const removed: string[] = [];
  for (const dir of [config.backupDir, config.nasBackupDir]) {
    if (!dir) continue;
    const names = await readdir(dir).catch(() => [] as string[]);
    for (const name of names) {
      const parsed = parseBackupName(name);
      if (!parsed || parsed.day >= cutoff) continue;
      try {
        await rm(path.join(dir, name), { force: true });
        // 복구 때 옮겨 둔 WAL 파일도 함께
        await rm(path.join(dir, `${name}-wal`), { force: true });
        removed.push(name);
      } catch {
        // 다음 정리 때 다시 시도
      }
    }
  }
  return removed;
}

/** 백업 파일 목록. 파일 정보는 한꺼번에 요청 (NAS는 하나씩 기다리면 파일이 많을 때 NAS_LIST_TIMEOUT_MS 를 넘김) */
async function listDir(dir: string, location: BackupFile["location"]): Promise<BackupFile[]> {
  const names = await readdir(dir).catch(() => [] as string[]);
  const files = await Promise.all(
    names.map(async (name): Promise<BackupFile | null> => {
      const parsed = parseBackupName(name);
      if (!parsed) return null;
      try {
        const s = await stat(path.join(dir, name));
        return s.isFile() ? { name, location, size: s.size, modifiedAt: parsed.at } : null;
      } catch {
        return null; // 목록을 읽는 사이 지워진 파일
      }
    }),
  );
  return files.filter((f): f is BackupFile => f !== null);
}

function withTimeout<T>(p: Promise<T>, ms: number, fallback: T): Promise<T> {
  return new Promise((resolve) => {
    const timer = setTimeout(() => resolve(fallback), ms);
    p.then(
      (v) => {
        clearTimeout(timer);
        resolve(v);
      },
      () => {
        clearTimeout(timer);
        resolve(fallback);
      },
    );
  });
}

/** 백업 목록 (최근순, 같은 시각이면 로컬 먼저). NAS에 접근할 수 없으면 로컬만 */
export async function listBackups(config: Config): Promise<BackupFile[]> {
  const local = await listDir(config.backupDir, "local");
  const nas = config.nasBackupDir
    ? await withTimeout(listDir(config.nasBackupDir, "nas"), NAS_LIST_TIMEOUT_MS, [])
    : [];
  const desc = (x: string, y: string) => (x < y ? 1 : x > y ? -1 : 0);
  return [...local, ...nas].sort(
    (a, b) =>
      desc(a.modifiedAt, b.modifiedAt) ||
      desc(a.name, b.name) ||
      (a.location === b.location ? 0 : a.location === "local" ? -1 : 1),
  );
}

/** 이 프로그램이 아는 마지막 마이그레이션 번호 */
const LATEST_MIGRATION = Math.max(...migrations.map((m) => m.version));

const NOT_LEAVE_FLOW_DB = "올바른 leave-flow 백업 파일이 아닙니다.";

/** leave-flow DB인지 확인 (무결성 검사 + 마이그레이션 표 + 이 프로그램보다 새 버전 DB가 아닌지) */
function checkBackupFile(file: string): void {
  let latest: number | null | undefined;
  try {
    const db = new DatabaseSync(file);
    try {
      const check = queryOne<{ quick_check: string }>(db, "PRAGMA quick_check");
      if (check?.quick_check !== "ok") throw new Error("무결성 검사 실패");
      latest = queryOne<{ v: number | null }>(db, "SELECT MAX(version) AS v FROM schema_migrations")?.v;
    } finally {
      db.close();
    }
  } catch {
    throw badRequest(NOT_LEAVE_FLOW_DB);
  }
  if (latest != null && latest > LATEST_MIGRATION) {
    throw badRequest("이 프로그램보다 새 버전에서 만든 DB 파일입니다. 프로그램을 먼저 업데이트하세요.");
  }
}

/**
 * 복구할 파일에 지금의 시스템 상태(최근 백업·업데이트 기록, system.*)를 옮기고 복구 기록을 남긴 뒤 WAL 없이 닫음.
 * 백업·업데이트 기록은 업무 데이터가 아니라서 복구로 되돌아가면 안 됨.
 */
function stampRestoreFile(file: string, current: Db, ip: string, summary: string, at: string): void {
  const systemRows = queryAll<{ key: string; value: string }>(
    current,
    "SELECT key, value FROM settings WHERE key LIKE 'system.%'",
  );
  const db = new DatabaseSync(file);
  try {
    transaction(db, () => {
      execute(db, "DELETE FROM settings WHERE key LIKE 'system.%'");
      for (const r of systemRows) execute(db, "INSERT INTO settings (key, value) VALUES (?, ?)", [r.key, r.value]);
      writeAudit(db, ip, { entity: "system", action: "restore_backup", summary }, at);
    });
    db.exec("PRAGMA journal_mode = DELETE");
  } finally {
    db.close();
  }
}

/**
 * 복구 준비 공통: write 로 data/restore-pending.db.partial 을 만들고 검사한 뒤 지금 DB를 백업(pre-restore)하고
 * restore-pending.db 로 바꿈. 실제 교체는 재시작(종료 코드 76) 후 applyPendingRestore 가 함.
 */
async function stageRestore(
  ctx: AppContext,
  write: (partial: string) => Promise<void>,
  summary: string,
  after: Record<string, unknown>,
  ip: string,
): Promise<void> {
  const { config, db } = ctx;
  mkdirSync(config.dataDir, { recursive: true });
  const pending = path.join(config.dataDir, PENDING_RESTORE_NAME);
  const partial = `${pending}.partial`;
  rmSync(partial, { force: true });
  try {
    await write(partial);
  } catch (err) {
    rmSync(partial, { force: true });
    throw new ApiError(500, `복구할 파일을 복사하지 못했습니다. (${errText(err)})`);
  }
  try {
    checkBackupFile(partial);
    await createBackup(ctx, "pre-restore");
    stampRestoreFile(partial, db, ip, summary, ctx.now());
  } catch (err) {
    rmSync(partial, { force: true });
    if (err instanceof ApiError) throw err;
    throw new ApiError(500, `복구를 준비하지 못했습니다. (${errText(err)})`);
  }
  renameSync(partial, pending);
  transaction(db, () =>
    writeAudit(db, ip, { entity: "system", action: "restore_backup", summary, after }, ctx.now()),
  );
}

/** 백업 목록(로컬·NAS)에서 고른 백업으로 복구 준비 */
export async function prepareRestore(
  ctx: AppContext,
  name: string,
  location: BackupFile["location"],
  ip: string,
): Promise<void> {
  // 이름 규칙에 맞아야 함 → 경로 구분자·".." 가 들어갈 수 없음
  if (!isBackupName(name)) throw badRequest("백업 파일 이름이 올바르지 않습니다.");
  const dir = backupDirOf(ctx.config, location);
  if (!dir) throw badRequest("NAS 백업 폴더가 설정되어 있지 않습니다.");
  const source = path.join(dir, name);
  const exists = await stat(source).then(
    (s) => s.isFile(),
    () => false,
  );
  if (!exists) throw notFound("백업 파일을 찾을 수 없습니다.");
  const where = location === "local" ? "로컬" : "NAS";
  await stageRestore(ctx, (partial) => copyFile(source, partial), `백업 복구: ${name} (${where})`, { name, location }, ip);
}

/** 화면에서 직접 고른 DB 파일(내용)로 복구 준비. fileName 은 변경 이력에 남길 원래 파일 이름 */
export async function prepareUploadRestore(ctx: AppContext, data: Buffer, fileName: string, ip: string): Promise<void> {
  if (data.length === 0) throw badRequest("DB 파일을 선택하세요.");
  const name = fileName.trim().slice(0, 200) || "(이름 없음)";
  await stageRestore(
    ctx,
    (partial) => writeFile(partial, data),
    `DB 파일로 복구: ${name}`,
    { name, location: "upload", size: data.length },
    ip,
  );
}

/**
 * 서버 시작 시 DB를 열기 전에 호출. data/restore-pending.db 가 있으면 현재 DB(+ -wal/-shm)를
 * backups/ 에 보관한 뒤 restore-pending.db 를 DB 자리로 옮김. 반환: 복구했으면 true.
 */
export function applyPendingRestore(config: Config): boolean {
  if (config.dbPath === ":memory:") return false;
  const pending = path.join(config.dataDir, PENDING_RESTORE_NAME);
  if (!existsSync(pending)) return false;
  const dbPath = config.dbPath;

  if (existsSync(dbPath)) {
    // WAL에 남은 내용을 DB 파일에 합쳐 한 파일로 보관 (손상된 DB면 WAL 파일째 옮김)
    try {
      const old = new DatabaseSync(dbPath);
      try {
        old.exec("PRAGMA wal_checkpoint(TRUNCATE)");
        old.exec("PRAGMA journal_mode = DELETE");
      } finally {
        old.close();
      }
    } catch {
      // 그대로 옮김
    }
    mkdirSync(config.backupDir, { recursive: true });
    const target = path.join(config.backupDir, uniqueName(config.backupDir, localTimestamp(), "pre-restore"));
    moveFileSync(dbPath, target);
    if (existsSync(`${dbPath}-wal`)) moveFileSync(`${dbPath}-wal`, `${target}-wal`);
  } else if (existsSync(`${dbPath}-wal`)) {
    rmSync(`${dbPath}-wal`, { force: true });
  }
  rmSync(`${dbPath}-shm`, { force: true });

  // 복구 파일은 준비할 때 WAL 없이 닫았지만, 남아 있으면 함께 옮김
  if (existsSync(`${pending}-wal`)) moveFileSync(`${pending}-wal`, `${dbPath}-wal`);
  rmSync(`${pending}-shm`, { force: true });
  mkdirSync(path.dirname(dbPath), { recursive: true });
  moveFileSync(pending, dbPath);
  return true;
}

/** 로컬 backups/ 의 백업 (이름 규칙에 맞는 것, 만든 때 순) */
async function localBackups(config: Config): Promise<{ name: string; at: string }[]> {
  const names = await readdir(config.backupDir).catch(() => [] as string[]);
  return names
    .flatMap((name) => {
      const p = parseBackupName(name);
      return p ? [{ name, at: p.at }] : [];
    })
    .sort((a, b) => (a.at < b.at ? -1 : a.at > b.at ? 1 : a.name < b.name ? -1 : 1));
}

/** 이 백업 중 하나라도 NAS 폴더에 있는지 (NAS를 쓰지 않으면 true, 접근할 수 없으면 false) */
async function someOnNas(config: Config, names: string[]): Promise<boolean> {
  if (!config.nasBackupDir) return true;
  const onNas = await withTimeout(readdir(config.nasBackupDir), NAS_LIST_TIMEOUT_MS, [] as string[]);
  return names.some((n) => onNas.includes(n));
}

/** "YYYY-MM-DD HH:MM:SS" → 밀리초 (차이 계산용, 둘 다 같은 기준이면 됨) */
const msOf = (at: string) => Date.parse(`${at.replace(" ", "T")}Z`);

/** 오늘 지나간 백업 시각 중 가장 늦은 것 "YYYY-MM-DD HH:MM:00" (없으면 null) */
function latestSlot(times: readonly string[], now: string): string | null {
  const passed = times.filter((t) => t <= now.slice(11, 16));
  return passed.length ? `${now.slice(0, 10)} ${passed[passed.length - 1]}:00` : null;
}

/**
 * 매분 확인하는 자동 백업 작업 (config.backupSchedule, 여러 방식을 함께 켤 수 있음). 반환: 실행했으면 백업 파일.
 * - 시작할 때마다(onStart): 이 작업을 만든 뒤 첫 확인 때 한 번
 * - 일정 시각마다(times): 오늘 지나간 가장 늦은 시각 뒤에 만든 백업이 없으면 (PC가 그 시각에 꺼져 있었어도 켜진 뒤 따라잡음)
 * - 일정 시간마다(intervalHours): 마지막 백업(수동 등 모든 백업)에서 그 시간이 지났으면
 * 백업에 실패하면 RETRY_MS 뒤 다시. NAS 복사에 실패하면(NAS 재시작·절전 등) RETRY_MS 마다 NAS 복사만 다시 함.
 * 서버를 다시 켰을 때 그 시각 백업이 로컬에만 있고 NAS에 없어도 NAS로 복사.
 */
export function createAutoBackupTask(ctx: AppContext): () => Promise<BackupFile | null> {
  // 설정 화면에서 켠 "시작할 때마다"는 다음 시작부터
  let startupDue = ctx.config.backupSchedule.onStart;
  let failedAt = 0;
  let running = false;
  /** 로컬에는 만들었지만 NAS 복사가 끝나지 않은 자동 백업 */
  let nasPending: string | null = null;
  let nasFailedAt = 0;
  /** NAS에 있는지 이미 확인한 시각 (매분 NAS 폴더를 읽지 않게) */
  let nasCheckedSlot: string | null = null;

  /** NAS 복사만 다시 */
  const retryNasCopy = async (name: string) => {
    if (!existsSync(path.join(ctx.config.backupDir, name))) {
      nasPending = null;
      return;
    }
    const nasError = await copyToNas(ctx.config, name);
    transaction(ctx.db, () => setValue(ctx.db, SYSTEM_KEYS.lastBackupError, nasError));
    if (nasError) {
      nasPending = name;
      nasFailedAt = Date.now();
      console.error(`[backup] 자동 백업 ${nasError} (${RETRY_MS / 60_000}분 뒤 다시 시도)`);
      return;
    }
    nasPending = null;
    nasFailedAt = 0;
  };

  return async () => {
    if (running || (failedAt && Date.now() - failedAt < RETRY_MS)) return null;
    const { config } = ctx;
    const schedule = config.backupSchedule;
    const now = ctx.now();
    if (!config.nasBackupDir) nasPending = null;
    running = true;
    try {
      const backups = await localBackups(config);
      const slot = latestSlot(schedule.times, now);
      const sinceSlot = slot === null ? [] : backups.filter((b) => b.at >= slot);
      const last = backups[backups.length - 1];
      const reason: BackupReason | null = startupDue
        ? "startup"
        : slot !== null && sinceSlot.length === 0
          ? "daily"
          : schedule.intervalHours !== null &&
              (!last || msOf(now) - msOf(last.at) >= schedule.intervalHours * 60 * 60_000)
            ? "interval"
            : null;

      if (reason) {
        const { file, nasError } = await backupWithNasResult(ctx, reason, {});
        failedAt = 0;
        startupDue = false;
        nasCheckedSlot = slot;
        if (nasError) {
          nasPending = file.name;
          nasFailedAt = Date.now();
          console.error(`[backup] 자동 백업 ${nasError} (${RETRY_MS / 60_000}분 뒤 다시 시도)`);
        } else {
          nasPending = null;
        }
        return file;
      }

      // 서버를 다시 켰을 때: 그 시각 뒤 백업이 로컬에만 있으면 NAS로 바로 복사
      if (slot !== null && slot !== nasCheckedSlot && !nasPending && config.nasBackupDir) {
        nasCheckedSlot = slot;
        const names = sinceSlot.map((b) => b.name);
        if (!(await someOnNas(config, names))) await retryNasCopy(names[names.length - 1]!);
        return null;
      }
      if (nasPending && Date.now() - nasFailedAt >= RETRY_MS) await retryNasCopy(nasPending);
      return null;
    } catch (err) {
      failedAt = Date.now();
      console.error(`[backup] 자동 백업 실패: ${errText(err)}`);
      return null;
    } finally {
      running = false;
    }
  };
}

/**
 * 자동 백업 (config.backupSchedule) 과 보관 일수보다 오래된 백업 삭제. 매분 확인, 첫 확인은 시작 20초 뒤.
 * 반환: 타이머를 정리하는 함수.
 */
export function startBackupScheduler(ctx: AppContext): () => void {
  const tick = createAutoBackupTask(ctx);
  const first = setTimeout(() => void tick(), 20_000);
  const timer = setInterval(() => void tick(), 60_000);
  first.unref();
  timer.unref();
  return () => {
    clearTimeout(first);
    clearInterval(timer);
  };
}
