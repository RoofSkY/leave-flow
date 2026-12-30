// DB 구조 변경은 여기에 버전을 하나씩 추가한다. 이미 배포된 버전의 SQL은 절대 수정하지 않는다.
// 시각은 시간대 없는 로컬 문자열("YYYY-MM-DD", "HH:MM", "YYYY-MM-DDTHH:MM"),
// 기록용 일시(created_at 등)는 로컬 "YYYY-MM-DD HH:MM:SS".
// 처음 설치 시 결재칸(v16)을 뺀 모든 테이블은 비어 있다 (휴가 종류·공휴일도 미리 넣지 않음).

import { dayMinutesOf, localTimestamp, localToday } from "@leave-flow/shared";
import { SUPER_LOGIN_ID, initialAdminHash } from "../services/auth.ts";
import { buildPrintData, savePrintFigures } from "../services/leaveRequests.ts";
import { getLeaveRequests } from "../services/queries.ts";
import { execute, queryAll, type Db } from "./index.ts";

interface Migration {
  version: number;
  name: string;
  sql: string;
  /** SQL 다음에 같은 트랜잭션에서 실행할 자료 변환 (SQL로 하기 어려운 계산) */
  run?: (db: Db) => void;
  /** 표를 다시 만드는 버전 (다른 표가 참조하는 표를 지우고 다시 만듦): 적용하는 동안 외래 키 검사를 끔 */
  foreignKeysOff?: boolean;
}

export const migrations: Migration[] = [
  {
    version: 1,
    name: "initial",
    sql: `
-- 영구 삭제(deleted = 1): 휴가원·시간외근무 신청서가 가리키고 있어 행을 지울 수 없을 때 번호만 남김.
-- 직원은 이름·연락처를 비우고, 휴가 종류는 휴가원 항목에 보일 이름만 남김. 어디에도 나오지 않음
CREATE TABLE employees (
  id                INTEGER PRIMARY KEY,
  name              TEXT    NOT NULL,
  department        TEXT    NOT NULL DEFAULT '',
  category          TEXT    NOT NULL DEFAULT '',
  color             TEXT    NOT NULL DEFAULT '#4f7cff',
  work_days         TEXT    NOT NULL DEFAULT '[1,2,3,4,5]', -- JSON 배열, 0=일 … 6=토
  work_start        TEXT    NOT NULL DEFAULT '09:00',
  work_end          TEXT    NOT NULL DEFAULT '18:00',
  emergency_contact TEXT    NOT NULL DEFAULT '',
  approval_roles    TEXT    NOT NULL DEFAULT '["담당","센터장"]', -- 휴가원 결재칸 JSON 배열 (담당·팀장·센터장·대표 중)
  active            INTEGER NOT NULL DEFAULT 1 CHECK (active IN (0, 1)),
  deleted           INTEGER NOT NULL DEFAULT 0 CHECK (deleted IN (0, 1)),
  created_at        TEXT    NOT NULL,
  updated_at        TEXT    NOT NULL
);

-- 소속·구분 목록 (관리 > 설정에서 추가·수정). 직원·휴가원·적용 대상에는 이름(문자열)을 그대로 저장
CREATE TABLE departments (
  id         INTEGER PRIMARY KEY,
  name       TEXT    NOT NULL UNIQUE,
  sort_order INTEGER NOT NULL DEFAULT 0,
  created_at TEXT    NOT NULL,
  updated_at TEXT    NOT NULL
);

CREATE TABLE categories (
  id                   INTEGER PRIMARY KEY,
  name                 TEXT    NOT NULL UNIQUE,
  social_service_agent INTEGER NOT NULL DEFAULT 0 CHECK (social_service_agent IN (0, 1)), -- 사회복무요원 특별휴가 대상
  sort_order           INTEGER NOT NULL DEFAULT 0,
  created_at           TEXT    NOT NULL,
  updated_at           TEXT    NOT NULL
);

-- 관리 이름(name)은 활성 종류끼리 겹치면 안 되지만 표시 이름은 겹쳐도 됨 (예: 연차(직원)·연차(강사) → 둘 다 "연차")
CREATE TABLE leave_types (
  id                 INTEGER PRIMARY KEY,
  name               TEXT    NOT NULL,
  display_name       TEXT    NOT NULL DEFAULT '',  -- 휴가원 작성·양식·목록·달력에 보이는 이름 (빈 값 = 관리 이름)
  deducts            INTEGER NOT NULL DEFAULT 1 CHECK (deducts IN (0, 1)),   -- 잔여에서 차감 여부
  balance_mode       TEXT    NOT NULL
                     CHECK (balance_mode IN ('yearly', 'cumulative', 'expire_date', 'grant_period', 'used_up')),
  expire_month       INTEGER CHECK (expire_month BETWEEN 1 AND 12),        -- expire_date: 소멸일 월
  expire_day         INTEGER CHECK (expire_day BETWEEN 1 AND 31),          -- expire_date: 소멸일 일
  valid_months       INTEGER CHECK (valid_months BETWEEN 1 AND 120),       -- grant_period: 부여일부터 쓸 수 있는 개월 수
  -- used_up(소진): 잔여가 0 이하인 직원의 휴가원 작성 목록·휴가원 양식에서 숨김. 다른 방식은 0
  hide_when_empty    INTEGER NOT NULL DEFAULT 0 CHECK (hide_when_empty IN (0, 1)),
  target_departments TEXT    NOT NULL DEFAULT '[]', -- 적용 대상 소속 이름 JSON 배열
  target_categories  TEXT    NOT NULL DEFAULT '[]', -- 적용 대상 구분 이름 JSON 배열
  sort_order         INTEGER NOT NULL DEFAULT 0,
  active             INTEGER NOT NULL DEFAULT 1 CHECK (active IN (0, 1)),
  deleted            INTEGER NOT NULL DEFAULT 0 CHECK (deleted IN (0, 1)),
  created_at         TEXT    NOT NULL,
  updated_at         TEXT    NOT NULL
);

-- 적용 대상으로 고른 직원
CREATE TABLE leave_type_employees (
  leave_type_id INTEGER NOT NULL REFERENCES leave_types(id) ON DELETE CASCADE,
  employee_id   INTEGER NOT NULL REFERENCES employees(id),
  PRIMARY KEY (leave_type_id, employee_id)
) WITHOUT ROWID;

CREATE TABLE overtime_requests (
  id              INTEGER PRIMARY KEY,
  -- general = 일반, soldier = 사회복무요원 특별휴가, award = 사회복무요원 특별휴가(시상)
  kind            TEXT    NOT NULL CHECK (kind IN ('general', 'soldier', 'award')),
  work_start_at   TEXT,                       -- 일반: 근무 시작일시
  work_end_at     TEXT,                       -- 일반: 근무 종료일시
  minutes         INTEGER,                    -- 일반: 금일발생(분, 대상 전원 동일)
  cumulative_note TEXT    NOT NULL DEFAULT '',-- 일반: 누적 (선택, 출력 안 함)
  category        TEXT    NOT NULL CHECK (category IN ('official_event', 'special_work', 'special_leave', 'award')),
  work_details    TEXT    NOT NULL DEFAULT '',
  paid_on         TEXT,                       -- 요원·시상: 지급일자
  submitted_on    TEXT,                       -- 일반: 제출일 = 처음 출력한 날 (NULL = 미제출·미적립)
  status          TEXT    NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'cancelled')),
  cancelled_at    TEXT,
  last_printed_at TEXT,
  created_at      TEXT    NOT NULL,
  updated_at      TEXT    NOT NULL
);

CREATE TABLE overtime_targets (
  id                  INTEGER PRIMARY KEY,
  overtime_request_id INTEGER NOT NULL REFERENCES overtime_requests(id) ON DELETE CASCADE,
  employee_id         INTEGER NOT NULL REFERENCES employees(id),
  employee_name       TEXT    NOT NULL,       -- 작성 시점 값
  minutes             INTEGER NOT NULL,       -- 적립량(분). 요원 = 일수 × 그 요원의 하루 근무시간
  days                INTEGER,                -- 요원: 발생 일수
  month               INTEGER,                -- 요원: 발생 월
  leave_type_id       INTEGER REFERENCES leave_types(id), -- 적립한 휴가 종류 (처음 적립할 때 기록)
  sort_order          INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX overtime_targets_request ON overtime_targets (overtime_request_id);

-- 부여 내역 (분 단위). source = overtime 이면 시간외근무 신청서가 관리 (직접 수정·삭제 불가)
CREATE TABLE leave_grants (
  id                  INTEGER PRIMARY KEY,
  employee_id         INTEGER NOT NULL REFERENCES employees(id),
  leave_type_id       INTEGER NOT NULL REFERENCES leave_types(id),
  grant_date          TEXT    NOT NULL,
  minutes             INTEGER NOT NULL,
  note                TEXT    NOT NULL DEFAULT '',
  source              TEXT    NOT NULL DEFAULT 'manual' CHECK (source IN ('manual', 'overtime')),
  overtime_request_id INTEGER REFERENCES overtime_requests(id) ON DELETE CASCADE,
  created_at          TEXT    NOT NULL,
  updated_at          TEXT    NOT NULL,
  CHECK ((source = 'overtime') = (overtime_request_id IS NOT NULL))
);
CREATE INDEX leave_grants_employee ON leave_grants (employee_id, leave_type_id, grant_date);
CREATE INDEX leave_grants_overtime ON leave_grants (overtime_request_id);

-- 도입 시 기존 잔여량. 총 부여량은 부여로, (총 부여량 − 현재 잔여량)은 기존 사용량으로 반영
CREATE TABLE opening_balances (
  id                    INTEGER PRIMARY KEY,
  employee_id           INTEGER NOT NULL REFERENCES employees(id),
  leave_type_id         INTEGER NOT NULL REFERENCES leave_types(id),
  year                  INTEGER NOT NULL,
  base_date             TEXT    NOT NULL,
  total_granted_minutes INTEGER NOT NULL,     -- 총 부여량(분)
  remaining_minutes     INTEGER NOT NULL,     -- 입력 당시 잔여(분)
  used_minutes          INTEGER NOT NULL,     -- 기존 사용량(분)
  created_at            TEXT    NOT NULL,
  updated_at            TEXT    NOT NULL,
  UNIQUE (employee_id, leave_type_id, year)
);

CREATE TABLE leave_requests (
  id                INTEGER PRIMARY KEY,
  employee_id       INTEGER NOT NULL REFERENCES employees(id),
  employee_name     TEXT    NOT NULL,         -- 신청 시점 값
  department        TEXT    NOT NULL,         -- 신청 시점 값
  applied_on        TEXT    NOT NULL,         -- 신청일자
  work_days         TEXT    NOT NULL,         -- 신청(수정) 시점 근무 요일 JSON (재계산 기준)
  work_start        TEXT    NOT NULL,
  work_end          TEXT    NOT NULL,
  reason            TEXT    NOT NULL DEFAULT '',
  emergency_contact TEXT    NOT NULL DEFAULT '',
  handover_note     TEXT    NOT NULL DEFAULT '',
  status            TEXT    NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'cancelled')),
  cancelled_at      TEXT,
  last_printed_at   TEXT,
  created_at        TEXT    NOT NULL,
  updated_at        TEXT    NOT NULL
);
CREATE INDEX leave_requests_employee ON leave_requests (employee_id, status);

-- 휴가원 항목: 한 휴가원에 여러 종류를 섞을 수 있음
CREATE TABLE leave_request_items (
  id              INTEGER PRIMARY KEY,
  request_id      INTEGER NOT NULL REFERENCES leave_requests(id) ON DELETE CASCADE,
  leave_type_id   INTEGER NOT NULL REFERENCES leave_types(id),
  start_at        TEXT    NOT NULL,
  end_at          TEXT    NOT NULL,
  minutes         INTEGER NOT NULL,           -- 계산된 사용 시간(분)
  minutes_by_year TEXT    NOT NULL DEFAULT '{}', -- JSON {"2026": 480}
  -- 날짜별 사용 시간(분) JSON {"2026-10-06": 480}. 저장할 때 계산해 두고 잔여(정한 날짜 소멸·부여 후 기간 소멸·
  -- 기존 잔여 기준일자 나누기)와 부재자가 씀. 지난 날짜의 공휴일·휴무일이 바뀌어도 사용 시간과 잔여가 어긋나지 않게
  minutes_by_date TEXT    NOT NULL DEFAULT '{}',
  sort_order      INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX leave_request_items_request ON leave_request_items (request_id);
CREATE INDEX leave_request_items_range ON leave_request_items (start_at, end_at);

-- 출력 기록 (휴가원·시간외근무 신청서 공통)
CREATE TABLE print_logs (
  id         INTEGER PRIMARY KEY,
  doc_type   TEXT    NOT NULL CHECK (doc_type IN ('leave', 'overtime')),
  doc_id     INTEGER NOT NULL,
  printed_at TEXT    NOT NULL
);
CREATE INDEX print_logs_doc ON print_logs (doc_type, doc_id);

CREATE TABLE holidays (
  id         INTEGER PRIMARY KEY,
  date       TEXT    NOT NULL,
  name       TEXT    NOT NULL,
  kind       TEXT    NOT NULL CHECK (kind IN ('public', 'center')),
  source     TEXT    NOT NULL CHECK (source IN ('auto', 'manual')),
  active     INTEGER NOT NULL DEFAULT 1 CHECK (active IN (0, 1)), -- 자동 등록분을 지우면 0 (재등록 방지)
  created_at TEXT    NOT NULL,
  UNIQUE (date, kind, name)
);
CREATE INDEX holidays_date ON holidays (date, active);

CREATE TABLE audit_logs (
  id          INTEGER PRIMARY KEY,
  at          TEXT    NOT NULL,
  ip          TEXT    NOT NULL DEFAULT '',
  entity      TEXT    NOT NULL,
  entity_id   INTEGER,
  employee_id INTEGER,                        -- 관련 직원 (필터용)
  action      TEXT    NOT NULL,
  summary     TEXT    NOT NULL DEFAULT '',    -- 사람이 읽는 한 줄 설명
  before_json TEXT,
  after_json  TEXT
);
CREATE INDEX audit_logs_at ON audit_logs (at);
CREATE INDEX audit_logs_entity ON audit_logs (entity, entity_id);
CREATE INDEX audit_logs_employee ON audit_logs (employee_id);

-- 설정·시스템 값 (key → JSON)
CREATE TABLE settings (
  key   TEXT PRIMARY KEY,
  value TEXT NOT NULL
);
`,
  },
  {
    version: 2,
    name: "leave_request_no_deduct",
    sql: `
-- 미차감 휴가원: 차감하는 종류라도 이 휴가원의 사용은 잔여에 넣지 않음
ALTER TABLE leave_requests ADD COLUMN no_deduct INTEGER NOT NULL DEFAULT 0 CHECK (no_deduct IN (0, 1));
`,
  },
  {
    version: 3,
    name: "leave_item_manual_minutes",
    sql: `
-- 직접 입력한 사용 시간(분). NULL = 계산값을 씀. 있으면 minutes = 이 값이고, 연도별·날짜별은 계산값 비율로 나눔.
-- 공휴일 재계산·복구에도 합계는 그대로
ALTER TABLE leave_request_items ADD COLUMN manual_minutes INTEGER;
`,
  },
  {
    version: 4,
    name: "drop_print_logs",
    sql: `
-- 출력 기록 표는 쓰기만 하고 읽는 곳이 없었음. 최근 출력일시는 문서의 last_printed_at, 출력 이력은 audit_logs(action = print)
DROP TABLE print_logs;
`,
  },
  {
    version: 5,
    name: "reset_auto_holidays",
    sql: `
-- 예전 버전은 date-holidays 라이브러리로 공휴일을 자동 등록했는데 음력 날짜가 틀린 경우가 있었음.
-- 올해 이후의 자동 등록분을 지우고 서버를 켤 때 구글 캘린더에서 다시 가져옴.
-- 관리자가 지운 자동 등록분(active = 0)은 남겨서 다시 가져오지 않게 하고, 직접 추가한 것도 그대로 둠
INSERT INTO audit_logs (at, entity, action, summary)
SELECT strftime('%Y-%m-%d %H:%M:%S', 'now', 'localtime'), 'holiday', 'delete',
       '예전 자동 등록 공휴일 ' || COUNT(*) || '건 삭제 (구글 캘린더에서 다시 가져옴)'
FROM holidays
WHERE source = 'auto' AND active = 1 AND date >= strftime('%Y-01-01', 'now', 'localtime')
HAVING COUNT(*) > 0;
DELETE FROM holidays WHERE source = 'auto' AND active = 1 AND date >= strftime('%Y-01-01', 'now', 'localtime');
`,
  },
  {
    version: 6,
    name: "leave_type_hide_after_date",
    sql: `
-- 특정 날짜 후 숨김: 이 날짜보다 뒤의 휴가에는 휴가원 작성 목록·휴가원 양식에서 숨김. NULL = 숨기지 않음.
-- 남은 양이 없으면 숨김(hide_when_empty)은 이제 소진뿐 아니라 차감하는 모든 방식에서 쓸 수 있음
ALTER TABLE leave_types ADD COLUMN hide_after_date TEXT;
`,
  },
  {
    version: 7,
    name: "leave_type_hide_after_months",
    sql: `
-- 첫 부여 후 기간 숨김: 그 직원이 이 종류를 처음 부여받은 날부터 이 개월 수가 지난 뒤의 휴가에는 숨김. NULL = 숨기지 않음
ALTER TABLE leave_types ADD COLUMN hide_after_months INTEGER CHECK (hide_after_months BETWEEN 1 AND 120);
`,
  },
  {
    version: 8,
    name: "overtime_grant_date_work_date",
    sql: `
-- 일반 시간외근무 적립의 부여일을 제출일에서 근무일(근무 시작일)로 바꿈 (적립은 그대로 제출할 때).
-- 휴가 날짜까지 받은 부여만 잔여에 넣으므로, 근무한 날부터 그 적립을 쓸 수 있게 이미 적립된 부여도 옮김
UPDATE leave_grants
   SET grant_date = (SELECT substr(o.work_start_at, 1, 10) FROM overtime_requests o WHERE o.id = leave_grants.overtime_request_id)
 WHERE source = 'overtime'
   AND overtime_request_id IN (SELECT id FROM overtime_requests WHERE kind = 'general' AND work_start_at IS NOT NULL);
`,
  },
  {
    version: 9,
    name: "overtime_accrue_on_save",
    sql: `
-- 일반 시간외근무도 요원·시상처럼 저장할 때 적립 (부여일 = 근무일). 출력은 제출일(양식의 제출일자)만 정함.
-- 아직 출력하지 않아 적립되지 않은 신청 상태 신청서를 지금 적립 (영구 삭제된 직원은 제외)
INSERT INTO audit_logs (at, entity, action, summary)
SELECT strftime('%Y-%m-%d %H:%M:%S', 'now', 'localtime'), 'overtime_request', 'accrue',
       '미제출 시간외근무 신청서 ' || COUNT(*) || '건 적립 (적립 시점을 저장할 때로 바꿈)'
FROM overtime_requests o
WHERE o.kind = 'general' AND o.status = 'active' AND o.work_start_at IS NOT NULL
  AND NOT EXISTS (SELECT 1 FROM leave_grants g WHERE g.overtime_request_id = o.id)
  AND EXISTS (
    SELECT 1 FROM overtime_targets ot JOIN employees e ON e.id = ot.employee_id
     WHERE ot.overtime_request_id = o.id AND e.deleted = 0 AND ot.leave_type_id IS NOT NULL
  )
HAVING COUNT(*) > 0;
INSERT INTO leave_grants (employee_id, leave_type_id, grant_date, minutes, note, source, overtime_request_id,
  created_at, updated_at)
SELECT ot.employee_id, ot.leave_type_id, substr(o.work_start_at, 1, 10), ot.minutes,
       '시간외근무 ' || replace(substr(o.work_start_at, 1, 10), '-', '.') || '. ' || substr(o.work_start_at, 12, 5) || ' ~ ' ||
       CASE WHEN substr(o.work_start_at, 1, 10) = substr(o.work_end_at, 1, 10) THEN ''
            ELSE replace(substr(o.work_end_at, 1, 10), '-', '.') || '. ' END || substr(o.work_end_at, 12, 5),
       'overtime', o.id,
       strftime('%Y-%m-%d %H:%M:%S', 'now', 'localtime'), strftime('%Y-%m-%d %H:%M:%S', 'now', 'localtime')
FROM overtime_targets ot
JOIN overtime_requests o ON o.id = ot.overtime_request_id
JOIN employees e ON e.id = ot.employee_id
WHERE o.kind = 'general' AND o.status = 'active' AND o.work_start_at IS NOT NULL
  AND e.deleted = 0 AND ot.leave_type_id IS NOT NULL
  AND NOT EXISTS (SELECT 1 FROM leave_grants g WHERE g.overtime_request_id = o.id)
ORDER BY o.id, ot.sort_order, ot.id;
`,
  },
  {
    version: 10,
    name: "lookup_indexes",
    sql: `
-- 자주 찾는 열 인덱스: 휴가 종류 사용 여부(관리 화면·잔여 계산마다), 직원별 적용 대상·시간외근무 대상,
-- 아직 끝나지 않은 휴가원 (공휴일이 바뀐 뒤 다시 계산)
CREATE INDEX leave_request_items_type ON leave_request_items (leave_type_id);
CREATE INDEX leave_request_items_end ON leave_request_items (end_at);
CREATE INDEX leave_grants_type ON leave_grants (leave_type_id);
CREATE INDEX opening_balances_type ON opening_balances (leave_type_id);
CREATE INDEX leave_type_employees_employee ON leave_type_employees (employee_id);
CREATE INDEX overtime_targets_employee ON overtime_targets (employee_id);
`,
  },
  {
    version: 11,
    name: "print_snapshot",
    sql: `
-- 출력한 양식의 숫자 (1일 길이·항목 사용 시간·휴가현황 표, JSON). 지금 계산과 다르면 "휴가현황 바뀜"으로 알림. NULL = 출력 전
ALTER TABLE leave_requests ADD COLUMN print_snapshot TEXT;
`,
    // 이미 출력한 휴가원은 업데이트 때의 숫자를 출력한 숫자로 저장 (그 뒤 바뀌면 "휴가현황 바뀜").
    // 주의: 지금의 서비스 코드(출력 데이터)를 그대로 부름. 뒤 버전에서 이 코드가 읽는 표를 바꾸면 v10 DB에서도 돌아가는지 확인
    run: (db) => {
      const printed = queryAll<{ id: number }>(
        db,
        "SELECT id FROM leave_requests WHERE status = 'active' AND last_printed_at IS NOT NULL",
      ).map((r) => Number(r.id));
      for (const r of getLeaveRequests(db, printed)) savePrintFigures(db, buildPrintData(db, r, localToday()));
    },
  },
  {
    version: 12,
    name: "members_login",
    sql: `
-- 계정 (가입 신청 포함). admin 은 직원과 연결되지 않음. 한 직원에 계정·가입 신청은 하나
CREATE TABLE members (
  id                   INTEGER PRIMARY KEY,
  login_id             TEXT    NOT NULL UNIQUE COLLATE NOCASE,
  password_hash        TEXT    NOT NULL,
  employee_id          INTEGER UNIQUE REFERENCES employees (id),
  is_admin             INTEGER NOT NULL DEFAULT 0 CHECK (is_admin IN (0, 1)),
  status               TEXT    NOT NULL CHECK (status IN ('pending', 'active')),
  must_change_password INTEGER NOT NULL DEFAULT 0 CHECK (must_change_password IN (0, 1)),
  signup_contact       TEXT    NOT NULL DEFAULT '',   -- 가입 신청 때 입력한 비상연락처
  created_at           TEXT    NOT NULL,
  updated_at           TEXT    NOT NULL
);

-- 로그인 세션 (토큰은 SHA-256 으로만 저장)
CREATE TABLE sessions (
  token_hash TEXT    PRIMARY KEY,
  member_id  INTEGER NOT NULL REFERENCES members (id) ON DELETE CASCADE,
  expires_at TEXT    NOT NULL,
  created_at TEXT    NOT NULL
);
CREATE INDEX sessions_member ON sessions (member_id);

-- 변경 이력에 작업한 계정 (자동 작업·예전 기록은 비어 있음)
ALTER TABLE audit_logs ADD COLUMN member_id INTEGER;
ALTER TABLE audit_logs ADD COLUMN member_name TEXT NOT NULL DEFAULT '';
`,
    // 처음 계정 admin (비밀번호 admin, 처음 로그인하면 바꿔야 함)
    run: (db) => {
      const now = localTimestamp();
      execute(
        db,
        `INSERT INTO members (login_id, password_hash, is_admin, status, must_change_password, created_at, updated_at)
         VALUES (?, ?, 1, 'active', 1, ?, ?)`,
        [SUPER_LOGIN_ID, initialAdminHash(), now, now],
      );
    },
  },
  {
    version: 13,
    name: "members_by_admin",
    sql: `
-- 회원가입을 없애고 관리자가 계정을 추가함: 가입 신청(수락 전)은 지우고 가입 관련 열을 뺌
DELETE FROM members WHERE status = 'pending';
ALTER TABLE members DROP COLUMN status;
ALTER TABLE members DROP COLUMN signup_contact;

-- admin 계정도 아이디를 바꿀 수 있어 따로 표시 (아이디 admin 은 이 계정만 씀)
ALTER TABLE members ADD COLUMN is_super INTEGER NOT NULL DEFAULT 0 CHECK (is_super IN (0, 1));
UPDATE members SET is_super = 1 WHERE login_id = 'admin';

-- 접속 코드 없앰
DELETE FROM settings WHERE key IN ('auth.accessCode', 'auth.secret');

-- 가입 수락·거절 기록은 계정 추가·삭제로
UPDATE audit_logs SET action = 'create' WHERE entity = 'member' AND action = 'approve';
UPDATE audit_logs SET action = 'delete' WHERE entity = 'member' AND action = 'reject';
`,
  },
  {
    version: 14,
    name: "overtime_target_minutes_other",
    foreignKeysOff: true,
    sql: `
-- 일반 시간외근무의 금일발생을 대상자마다 넣음 (overtime_targets.minutes). 신청서의 금일발생 열은 뺌
-- (지금까지는 대상 전원이 같은 값이라 대상자 줄에 이미 같은 값이 있음).
-- 상세내용에 기타(내용 직접 입력)를 더함. CHECK 를 바꾸려면 표를 다시 만들어야 함
CREATE TABLE overtime_requests_new (
  id              INTEGER PRIMARY KEY,
  -- general = 일반, soldier = 사회복무요원 특별휴가, award = 사회복무요원 특별휴가(시상)
  kind            TEXT    NOT NULL CHECK (kind IN ('general', 'soldier', 'award')),
  work_start_at   TEXT,                       -- 일반: 근무 시작일시
  work_end_at     TEXT,                       -- 일반: 근무 종료일시
  cumulative_note TEXT    NOT NULL DEFAULT '',-- 일반: 누적 (선택, 출력 안 함)
  category        TEXT    NOT NULL CHECK (category IN ('official_event', 'special_work', 'other', 'special_leave', 'award')),
  category_other  TEXT    NOT NULL DEFAULT '',-- 일반: 상세내용이 기타일 때 적은 내용
  work_details    TEXT    NOT NULL DEFAULT '',
  paid_on         TEXT,                       -- 요원·시상: 지급일자
  submitted_on    TEXT,                       -- 일반: 제출일 = 처음 출력한 날 (NULL = 미제출)
  status          TEXT    NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'cancelled')),
  cancelled_at    TEXT,
  last_printed_at TEXT,
  created_at      TEXT    NOT NULL,
  updated_at      TEXT    NOT NULL
);
INSERT INTO overtime_requests_new (id, kind, work_start_at, work_end_at, cumulative_note, category, work_details, paid_on,
  submitted_on, status, cancelled_at, last_printed_at, created_at, updated_at)
SELECT id, kind, work_start_at, work_end_at, cumulative_note, category, work_details, paid_on,
  submitted_on, status, cancelled_at, last_printed_at, created_at, updated_at
FROM overtime_requests;
DROP TABLE overtime_requests;
ALTER TABLE overtime_requests_new RENAME TO overtime_requests;

-- 대상자마다 1일 길이(분): 적립량을 일·시간·분으로 보여 줄 때 저장 당시 값을 씀 (나중에 근무시간이 바뀌어도 양식이 그대로).
-- 요원·시상은 적립량 = 일수 × 1일 이라 그대로 나눔. 일반은 아래 run 에서 지금 근무시간으로 채움
ALTER TABLE overtime_targets ADD COLUMN day_minutes INTEGER NOT NULL DEFAULT 480;
UPDATE overtime_targets SET day_minutes = minutes / days WHERE days > 0;
`,
    run: (db) => {
      const rows = queryAll<{ id: number; work_start: string; work_end: string }>(
        db,
        `SELECT ot.id, e.work_start, e.work_end FROM overtime_targets ot
           JOIN employees e ON e.id = ot.employee_id
          WHERE ot.days IS NULL`,
      );
      for (const r of rows) {
        execute(db, "UPDATE overtime_targets SET day_minutes = ? WHERE id = ?", [
          dayMinutesOf({ workStart: String(r.work_start), workEnd: String(r.work_end) }),
          r.id,
        ]);
      }
    },
  },
  {
    version: 15,
    name: "member_filters",
    sql: `
-- 계정마다 기억하는 화면별 필터 (JSON 객체: 화면 이름 → 그 화면의 필터)
ALTER TABLE members ADD COLUMN filters TEXT NOT NULL DEFAULT '{}';
`,
  },
  {
    version: 16,
    name: "approval_roles",
    sql: `
-- 결재칸 목록 (관리 > 설정에서 추가·수정). 직원(employees.approval_roles)에는 고른 칸의 이름을 목록 순서대로 저장.
-- 지금까지 고정되어 있던 네 칸으로 시작 (처음 설치도 같음)
CREATE TABLE approval_roles (
  id               INTEGER PRIMARY KEY,
  name             TEXT    NOT NULL UNIQUE,
  employee_default INTEGER NOT NULL DEFAULT 0 CHECK (employee_default IN (0, 1)), -- 새 직원에게 처음부터 골라 둠 (휴가원)
  overtime         INTEGER NOT NULL DEFAULT 0 CHECK (overtime IN (0, 1)),         -- 시간외근무 신청서 결재란에 나옴
  sort_order       INTEGER NOT NULL DEFAULT 0,
  created_at       TEXT    NOT NULL,
  updated_at       TEXT    NOT NULL
);
INSERT INTO approval_roles (name, employee_default, overtime, sort_order, created_at, updated_at)
SELECT column1, column2, column3, column4,
       strftime('%Y-%m-%d %H:%M:%S', 'now', 'localtime'), strftime('%Y-%m-%d %H:%M:%S', 'now', 'localtime')
FROM (VALUES ('담당', 1, 1, 1), ('팀장', 0, 1, 2), ('센터장', 1, 1, 3), ('대표', 0, 0, 4));
`,
  },
  {
    version: 17,
    name: "print_notice_cleared",
    sql: `
-- 알림을 삭제한 일시: 출력한 뒤 바뀜(결재받은 종이를 고친 뒤 다시 출력하지 않고 지움), 출력 안 함(출력할 필요가 없는 문서)
ALTER TABLE leave_requests ADD COLUMN notice_cleared_at TEXT;
ALTER TABLE overtime_requests ADD COLUMN notice_cleared_at TEXT;
`,
  },
  {
    version: 18,
    name: "grant_rules",
    sql: `
-- 입사일 (부여 규칙의 근속 기준)
ALTER TABLE employees ADD COLUMN hired_on TEXT;
-- 부여 규칙: 근속 기간마다 [{fromMonths, cycle, days, hours, minutes}] 와 적용 시작일
ALTER TABLE leave_types ADD COLUMN grant_rules TEXT NOT NULL DEFAULT '[]';
ALTER TABLE leave_types ADD COLUMN grant_rules_from TEXT;
-- 규칙에 따라 부여했거나(grant_id) 건너뛴(NULL) 것 → 다시 부여하지 않음.
-- 부여 내역을 지워도 행은 남음 (지운 부여를 자동으로 다시 넣지 않게)
CREATE TABLE rule_grants (
  employee_id   INTEGER NOT NULL REFERENCES employees(id) ON DELETE CASCADE,
  leave_type_id INTEGER NOT NULL REFERENCES leave_types(id) ON DELETE CASCADE,
  rule_key      TEXT    NOT NULL,                                            -- 근속 개월 'm12' 또는 연도 'y2027'
  grant_id      INTEGER REFERENCES leave_grants(id) ON DELETE SET NULL,
  unseen        INTEGER NOT NULL DEFAULT 0 CHECK (unseen IN (0, 1)),         -- 자동으로 부여했고 관리자가 아직 확인하지 않음
  created_at    TEXT    NOT NULL,
  PRIMARY KEY (employee_id, leave_type_id, rule_key)
);
CREATE INDEX rule_grants_grant ON rule_grants (grant_id);
`,
  },
  {
    version: 19,
    name: "admin_notice_clears",
    sql: `
-- 관리자가 삭제한 알림: 그 계정에서만 사라지고 다른 사람의 알림은 그대로 둠.
-- (일반 계정이 삭제한 것은 문서의 notice_cleared_at → 모두에게서 사라짐)
CREATE TABLE leave_notice_clears (
  member_id      INTEGER NOT NULL REFERENCES members(id) ON DELETE CASCADE,
  request_id     INTEGER NOT NULL REFERENCES leave_requests(id) ON DELETE CASCADE,
  cleared_at     TEXT    NOT NULL,
  print_snapshot TEXT,                                             -- 삭제할 때 양식의 숫자 (출력하지 않은 휴가원은 NULL)
  PRIMARY KEY (member_id, request_id)
);
CREATE INDEX leave_notice_clears_request ON leave_notice_clears (request_id);
CREATE TABLE overtime_notice_clears (
  member_id  INTEGER NOT NULL REFERENCES members(id) ON DELETE CASCADE,
  request_id INTEGER NOT NULL REFERENCES overtime_requests(id) ON DELETE CASCADE,
  cleared_at TEXT    NOT NULL,
  PRIMARY KEY (member_id, request_id)
);
CREATE INDEX overtime_notice_clears_request ON overtime_notice_clears (request_id);
-- 관리자가 이미 삭제해 모두에게서 사라진 알림은 그 관리자에게서만 사라진 것으로 옮김 (누가 지웠는지는 변경 이력에서)
INSERT INTO leave_notice_clears (member_id, request_id, cleared_at, print_snapshot)
SELECT DISTINCT m.id, r.id, r.notice_cleared_at, r.print_snapshot
  FROM leave_requests r
  JOIN audit_logs a ON a.entity = 'leave_request' AND a.entity_id = r.id AND a.action = 'clear_notice' AND a.at = r.notice_cleared_at
  JOIN members m ON m.id = a.member_id AND m.is_admin = 1;
UPDATE leave_requests SET notice_cleared_at = NULL WHERE id IN (SELECT request_id FROM leave_notice_clears);
INSERT INTO overtime_notice_clears (member_id, request_id, cleared_at)
SELECT DISTINCT m.id, r.id, r.notice_cleared_at
  FROM overtime_requests r
  JOIN audit_logs a ON a.entity = 'overtime_request' AND a.entity_id = r.id AND a.action = 'clear_notice' AND a.at = r.notice_cleared_at
  JOIN members m ON m.id = a.member_id AND m.is_admin = 1;
UPDATE overtime_requests SET notice_cleared_at = NULL WHERE id IN (SELECT request_id FROM overtime_notice_clears);
`,
  },
  {
    version: 20,
    name: "notice_clears_by_member",
    sql: `
-- 알림은 누가 삭제하든 그 계정에서만 사라짐: 문서에 적던 삭제일시(모두에게서 사라짐)를 없앰.
-- 남아 있던 것은 삭제한 계정의 기록으로 옮김 (누가 지웠는지는 변경 이력에서. 계정이 없으면 다시 알림)
INSERT OR REPLACE INTO leave_notice_clears (member_id, request_id, cleared_at, print_snapshot)
SELECT DISTINCT m.id, r.id, r.notice_cleared_at, r.print_snapshot
  FROM leave_requests r
  JOIN audit_logs a ON a.entity = 'leave_request' AND a.entity_id = r.id AND a.action = 'clear_notice' AND a.at = r.notice_cleared_at
  JOIN members m ON m.id = a.member_id;
INSERT OR REPLACE INTO overtime_notice_clears (member_id, request_id, cleared_at)
SELECT DISTINCT m.id, r.id, r.notice_cleared_at
  FROM overtime_requests r
  JOIN audit_logs a ON a.entity = 'overtime_request' AND a.entity_id = r.id AND a.action = 'clear_notice' AND a.at = r.notice_cleared_at
  JOIN members m ON m.id = a.member_id;
ALTER TABLE leave_requests DROP COLUMN notice_cleared_at;
ALTER TABLE overtime_requests DROP COLUMN notice_cleared_at;
`,
  },
];
