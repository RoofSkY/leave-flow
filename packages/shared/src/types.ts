// 화면과 서버가 주고받는 데이터 형태 (API 응답). 입력 형태는 schemas.ts 참고.
import type { FilterScreen } from "./schemas.ts";

/** 연도별 / 누적 / 정한 날짜에 소멸 / 부여 후 기간이 지나면 소멸 / 소진 (누적처럼 쌓이고, 남은 양이 없으면 휴가원에서 숨길 수 있음) */
export type BalanceMode = "yearly" | "cumulative" | "expire_date" | "grant_period" | "used_up";
export type DocStatus = "active" | "cancelled";

export interface Employee {
  id: number;
  name: string;
  department: string;
  /** "#RRGGBB" */
  color: string;
  /** 근무 요일 (0=일 … 6=토), 오름차순 */
  workDays: number[];
  /** "HH:MM" */
  workStart: string;
  workEnd: string;
  emergencyContact: string;
  /** 휴가원 결재칸 이름 (관리 > 설정의 결재칸 목록 순서) */
  approvalRoles: string[];
  /** 구분 이름 (관리 > 설정의 구분 목록, 빈 값 = 구분 없음) */
  category: string;
  /** 구분이 "사회복무요원 특별휴가 대상"인지 (구분 설정에서 계산, 저장하지 않음) */
  isSocialServiceAgent: boolean;
  /** 입사일 (부여 규칙의 근속 기준). null = 입력하지 않음 → 규칙으로 부여하지 않음 */
  hiredOn: string | null;
  active: boolean;
  createdAt: string;
  updatedAt: string;
}

/**
 * 휴가 종류 적용 대상 (leaveTypeAppliesTo): 소속·구분 조건에 맞거나(고른 칸끼리 모두 맞아야, 칸 안에서는 하나만),
 * 따로 고른 직원이면 대상. 소속·구분은 조건이라 새 직원이나 소속·구분이 바뀐 직원에게도 바로 적용됨.
 */
export interface LeaveTypeTarget {
  /** 소속 이름 (소속 목록 순서) */
  departments: string[];
  /** 구분 이름 (구분 목록 순서) */
  categories: string[];
  /** 따로 고른 직원 ID (오름차순) */
  employeeIds: number[];
}

export interface LeaveType {
  id: number;
  /** 관리 이름 (활성 종류끼리 겹치면 안 됨, 예: "연차(강사)") */
  name: string;
  /**
   * 표시 이름: 휴가원 작성·양식·목록·달력에 보이는 이름 (예: "연차"). 빈 값 = 관리 이름 그대로.
   * 여러 종류가 같은 표시 이름을 쓸 수 있지만 한 직원에게 둘 이상 적용되면 안 됨
   */
  displayName: string;
  /** 잔여에서 차감하는지 (예: 공가 = false) */
  deducts: boolean;
  balanceMode: BalanceMode;
  /** 정한 날짜 소멸: 소멸일 (월·일). 다른 방식은 null */
  expireMonth: number | null;
  expireDay: number | null;
  /** 부여 후 기간 소멸: 부여일부터 쓸 수 있는 개월 수. 다른 방식은 null */
  validMonths: number | null;
  /** 남은 양이 없으면 숨김: 잔여가 0 이하인 직원의 휴가원 작성 목록·휴가원 양식에서 숨김 (차감하는 종류만) */
  hideWhenEmpty: boolean;
  /** 특정 날짜 후 숨김: 휴가원 제출일이 이 날보다 뒤면 휴가원 작성 목록·휴가원 양식에서 숨김. null = 숨기지 않음 */
  hideAfterDate: string | null;
  /**
   * 첫 부여 후 기간 숨김: 그 직원이 이 종류를 처음 부여받은 날부터 이 개월 수가 지난 뒤에 낸 휴가원에서는 숨김
   * (부여받은 적이 없으면 이 조건으로는 숨기지 않음). null = 숨기지 않음
   */
  hideAfterMonths: number | null;
  /** 적용 대상. null = 전체 직원 */
  target: LeaveTypeTarget | null;
  /** 부여 규칙 (근속이 짧은 줄부터). 빈 배열 = 규칙 없음 */
  grantRules: GrantRule[];
  /** 규칙 적용 시작일: 부여일이 이 날부터인 것만. 규칙이 없으면 null */
  grantRulesFrom: string | null;
  sortOrder: number;
  active: boolean;
  /** 부여·사용 기록이 있으면 true → 잔여 방식을 바꿀 때 직원별 잔여 변화 확인 필요 */
  inUse: boolean;
  createdAt: string;
  updatedAt: string;
}

/** 부여 주기: 한 번 / 매월(입사일과 같은 날) / 매년 입사일 / 매년 1월 1일 */
export type GrantCycle = "once" | "monthly" | "hire_year" | "jan1";

/** 부여 규칙 한 줄: 근속 fromMonths 개월부터 다음 줄 전까지 cycle 마다 부여할 양 (1일 = 그 직원의 하루 근무시간) */
export interface GrantRule {
  fromMonths: number;
  cycle: GrantCycle;
  days: number;
  hours: number;
  minutes: number;
}

/** 규칙에 따라 할 부여 (아직 부여하거나 건너뛰지 않음) */
export interface DueGrant {
  employee: Employee;
  leaveTypeId: number;
  leaveTypeName: string;
  /** 몇 번째 부여인지 (ruleGrants) */
  key: string;
  dueOn: string;
  /** 부여할 양(분) */
  minutes: number;
}

/** 부여 규칙의 상태 (GET /api/grant-rules, 관리자) */
export interface GrantRuleStatus {
  /** 부여 방식: true = 자동으로 부여 */
  auto: boolean;
  /** 할 부여: 오늘부터 GRANT_AHEAD_DAYS 뒤까지 (날짜순) */
  due: DueGrant[];
  /** 자동으로 부여했고 아직 확인하지 않은 것 (날짜순) */
  unseen: { employee: Employee; leaveTypeName: string; grant: Grant }[];
}

/** 휴가 종류의 잔여 방식을 바꾸면 오늘 잔여나 소멸 예정이 달라지는 직원 */
export interface LeaveTypeRuleChange {
  employee: Employee;
  before: BalanceRow;
  after: BalanceRow;
}

type GrantSource = "manual" | "overtime";

export interface Grant {
  id: number;
  employeeId: number;
  leaveTypeId: number;
  grantDate: string;
  /** 부여량(분). 직접 입력분은 일·시간을 그 직원의 1일 기준으로 바꾼 값 */
  minutes: number;
  note: string;
  source: GrantSource;
  /** 시간외근무 적립이면 그 신청서와 종류 (신청서로 가는 링크). 직접 입력은 null */
  overtimeRequestId: number | null;
  overtimeKind: OvertimeKind | null;
  /** 부여 규칙으로 부여함 */
  byRule: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface OpeningBalance {
  id: number;
  employeeId: number;
  leaveTypeId: number;
  year: number;
  baseDate: string;
  /** 올해 총 부여량(분) */
  totalGrantedMinutes: number;
  /** 입력 당시 잔여량(분) */
  remainingMinutes: number;
  /** 기존 사용량(분) = 총 부여(분) − 잔여(분) */
  usedMinutes: number;
  createdAt: string;
  updatedAt: string;
}

export interface Settings {
  /** 직원 추가 시 근무 시작·종료 기본값 "HH:MM" */
  defaultWorkStart: string;
  defaultWorkEnd: string;
}

export type FooterAlign = "left" | "center" | "right";

/** 출력 양식 맨 아래 이미지 */
export interface FooterImage {
  /** data: URL. null = 기본 이미지 */
  image: string | null;
  /** 출력 높이(mm). 가로는 비율대로, 양식 너비까지만 */
  heightMm: number;
  align: FooterAlign;
}

/** 소속 (관리 > 설정에서 추가·수정·삭제) */
export interface Department {
  id: number;
  name: string;
  sortOrder: number;
  /** 이 소속인 직원 수 (비활성 포함) */
  employeeCount: number;
  createdAt: string;
  updatedAt: string;
}

/** 직원 구분 (관리 > 설정에서 추가·수정·삭제) */
export interface Category {
  id: number;
  name: string;
  /** 이 구분인 직원이 사회복무요원 특별휴가·특별휴가(시상) 신청서의 대상 */
  socialServiceAgent: boolean;
  sortOrder: number;
  /** 이 구분인 직원 수 (비활성 포함) */
  employeeCount: number;
  createdAt: string;
  updatedAt: string;
}

/** 출력 양식의 결재칸 (관리 > 설정에서 추가·수정·삭제, 양식에는 표시 순서대로 나옴) */
export interface ApprovalRole {
  id: number;
  name: string;
  /** 새 직원에게 처음부터 골라 둠 (휴가원 결재칸은 직원마다 고름) */
  employeeDefault: boolean;
  /** 시간외근무 신청서 결재란에 나옴 */
  overtime: boolean;
  sortOrder: number;
  /** 휴가원 결재칸으로 고른 직원 수 (비활성 포함) */
  employeeCount: number;
  createdAt: string;
  updatedAt: string;
}

export interface BalanceRow {
  leaveTypeId: number;
  /** 관리 이름 */
  name: string;
  /** 표시 이름 (빈 값 = 관리 이름). leaveTypeLabel 로 보이는 이름을 구함 */
  displayName: string;
  deducts: boolean;
  balanceMode: BalanceMode;
  sortOrder: number;
  /** 기준 연도 (연도별: 그 해, 누적: 그 해까지 전체, 정한 날짜 소멸: 그 해 시작하는 기간) */
  year: number;
  /** 계산 기간 (연도별·정한 날짜 소멸). 누적은 시작 null, 부여 후 기간 소멸은 둘 다 null */
  periodStart: string | null;
  periodEnd: string | null;
  grantedMinutes: number;
  usedMinutes: number;
  /** 차감하지 않는 종류는 null */
  remainingMinutes: number | null;
  /** 그 직원이 이 종류를 처음 부여받은 날 (부여 내역 기준, 연도와 관계없음). 없으면 null */
  firstGrantDate: string | null;
  /**
   * 다음 소멸: 부여 후 기간 소멸 = 가장 먼저 소멸하는 부여분의 마지막 사용일과 그때 사라질 양 (이미 신청해 둔 휴가는 뺀 양),
   * 연도별·정한 날짜 소멸 = 기간 끝날과 잔여. 누적·소진·차감 안 함, 사라질 양이 없거나 오늘보다 앞이면 null
   */
  nextExpiry: { date: string; minutes: number } | null;
  /** 휴가원 출력용: 출력하는 휴가원의 몫 (양식의 금회사용). 그 휴가원을 지정해 계산할 때만 있음 */
  currentMinutes?: number;
}

/** 직원별 휴가 기록 한 줄: 부여 / 기존 잔여량 입력 / 휴가원 항목의 사용 */
export interface LedgerEntry {
  kind: "grant" | "opening" | "leave";
  leaveTypeId: number;
  /** 부여일 / 기존 잔여 기준일자 / 그 범위 안에서 휴가를 쓴 첫날 (기존 잔여 기준일자에 걸친 휴가는 기준일자 뒤 첫날) */
  date: string;
  /** 잔여에 더하는 양(분): 부여량, 기존 잔여의 총 부여량 */
  grantedMinutes: number;
  /** 잔여에서 빼는 양(분): 그 종류의 계산 범위 안에서 쓴 휴가, 기존 잔여의 기존 사용량 */
  usedMinutes: number;
  /**
   * 잔여에 넣지 않는 줄: covered = 기존 잔여량 기준일자까지의 기록이라 그 입력에 이미 들어 있음
   * (정한 날짜 소멸에서 한 기간의 기존 잔여가 둘이면 앞 것도), no_deduct = 미차감 휴가원. 넣는 줄은 null
   */
  excluded: "covered" | "no_deduct" | null;
  /** 이 줄까지의 잔여 누계. 누계를 내지 않는 종류(부여 후 기간 소멸·차감 안 함)와 excluded 줄은 null */
  balanceAfter: number | null;
  /** 휴가원 번호와 그 항목의 기간 (휴가 줄만) */
  requestId: number | null;
  startAt: string | null;
  endAt: string | null;
  /** 휴가 사유 / 부여 비고 */
  note: string;
  /** 부여 출처와 적립한 시간외근무 신청서 (부여 줄만) */
  source: "manual" | "overtime" | null;
  overtimeRequestId: number | null;
  overtimeKind: OvertimeKind | null;
  /** 부여 후 기간 소멸: 이 부여(기존 잔여)를 쓸 수 있는 마지막 날 */
  expiresOn: string | null;
}

/** 직원별 휴가 기록의 종류마다 범위와 누계 시작값 */
export interface LedgerType {
  leaveTypeId: number;
  /**
   * 기록 범위: 정한 날짜 소멸은 그 해에 시작하는 기간, 부여 후 기간 소멸은 그 해에 쓸 수 있었던 부여의 첫날부터
   * 잔여 계산이 보는 마지막 날(그 해 말이나 기준일에 살아 있는 부여의 소멸일)까지, 나머지는 그 해 1/1~12/31
   */
  from: string;
  to: string;
  /** 누계 시작값: 누적·소진 = 지난해까지의 잔여, 연도별·정한 날짜 소멸 = 0. 누계를 내지 않는 종류는 null */
  carryMinutes: number | null;
}

/** 직원 한 명의 그 해 휴가 기록 (GET /api/balances/ledger) */
export interface EmployeeLedger {
  employee: Employee;
  year: number;
  /** 그 해 잔여 (잔여 현황과 같음). 기록의 누계 끝값 = 잔여 */
  balances: BalanceRow[];
  types: LedgerType[];
  /** 날짜순 (같은 날은 부여 → 휴가 → 기존 잔여) */
  entries: LedgerEntry[];
}

export interface LeaveRequestItem {
  id: number;
  leaveTypeId: number;
  /** 관리 이름 */
  leaveTypeName: string;
  /** 보이는 이름 (표시 이름, 없으면 관리 이름) */
  leaveTypeDisplayName: string;
  /** 휴가 종류가 영구 삭제됨 (이름만 남음, 잔여 계산에서 빠짐) */
  leaveTypeDeleted: boolean;
  startAt: string;
  endAt: string;
  minutes: number;
  minutesByYear: Record<string, number>;
  /** 직접 입력한 사용 시간(분). 있으면 minutes = 이 값, null = 기간으로 계산한 값 */
  manualMinutes: number | null;
}

export interface LeaveRequest {
  id: number;
  employeeId: number;
  /** 신청 시점 값 */
  employeeName: string;
  department: string;
  /** 직원 색상 (현재 값) */
  color: string;
  /** 직원이 영구 삭제됨 → 보기·출력과 제출일 수정만 (수정·취소·복구 불가) */
  employeeDeleted: boolean;
  /** 제출일 (기본 = 작성한 날, 작성·수정 창이나 따로 고칠 수 있음). 휴가원 미리보기·출력·경고의 잔여 기준일, 낸 순서 = (제출일, 번호) */
  appliedOn: string;
  /** 신청(수정) 시점 근무 일정 */
  workDays: number[];
  workStart: string;
  workEnd: string;
  reason: string;
  emergencyContact: string;
  handoverNote: string;
  /** 미차감: 이 휴가원의 사용은 잔여에서 빼지 않음 */
  noDeduct: boolean;
  status: DocStatus;
  cancelledAt: string | null;
  lastPrintedAt: string | null;
  /**
   * 보는 계정이 출력 안 함·출력한 뒤 바뀜 알림을 마지막으로 삭제한 일시. 그 뒤에 또 바뀌면 다시 알림.
   * 다른 사람이 삭제한 것은 들어 있지 않음 (printChanged 도 보는 계정 기준)
   */
  noticeClearedAt: string | null;
  /**
   * 출력한 뒤 양식의 숫자(항목 사용 시간·휴가현황 표)가 바뀜: 출력하거나 알림을 삭제할 때 저장한 숫자와 지금 계산이 다름.
   * 먼저 낸 휴가원의 수정·취소, 부여·기존 잔여, 공휴일·휴무일, 계산 규칙 변경 등. 출력 뒤 이 휴가원을 수정·복구했으면 false (needsReprint)
   */
  printChanged: boolean;
  createdAt: string;
  updatedAt: string;
  items: LeaveRequestItem[];
  /** 전체 항목 합계(분) */
  totalMinutes: number;
}

type WarningCode =
  | "over_balance"
  | "zero_minutes"
  /** 이번 휴가(의 일부)가 제출일 기준 휴가현황(연도·기간·쓸 수 있는 부여)에 들지 않음 */
  | "outside_balance_table";

export interface Warning {
  code: WarningCode;
  message: string;
}

interface LeavePreviewItem {
  /** 오류가 있으면 minutes = 0, error에 메시지. 직접 입력한 값이 있으면 그 값 */
  minutes: number;
  /** 기간으로 계산한 사용 시간 (직접 입력과 견주어 보여 줌) */
  computedMinutes: number;
  minutesByYear: Record<string, number>;
  error: string | null;
}

export interface LeavePreview {
  items: LeavePreviewItem[];
  /** 종류별 이번 사용량 */
  totalsByType: { leaveTypeId: number; minutes: number }[];
  /** 잔여 기준일 = 제출일 (보낸 제출일. 없으면 새 휴가원은 오늘, 수정 중이면 그 휴가원의 제출일) */
  appliedOn: string;
  /** 잔여 기준 연도 (제출일의 연도) */
  year: number;
  /** 이번 신청을 반영하기 전 잔여 (제출일 기준, 그보다 먼저 낸 휴가원만. 수정 중이면 그 휴가원 제외) */
  balancesBefore: BalanceRow[];
  /** 이번 신청을 반영한 뒤 잔여 */
  balancesAfter: BalanceRow[];
  warnings: Warning[];
}

export interface LeaveSaveResult {
  request: LeaveRequest;
  warnings: Warning[];
}

export interface CalendarEvent {
  /** 휴가원 항목 id */
  itemId: number;
  requestId: number;
  employeeId: number;
  employeeName: string;
  /** 직원의 지금 소속·구분 (달력 필터용) */
  department: string;
  category: string;
  color: string;
  /** 달력 필터용 */
  leaveTypeId: number;
  leaveTypeName: string;
  startAt: string;
  endAt: string;
  minutes: number;
  status: DocStatus;
  /** 휴가원에 저장된(신청·수정 시점) 근무 일정 — 주 보기에서 날짜별 블록을 나눌 때 사용 */
  workDays: number[];
  workStart: string;
  workEnd: string;
}

export interface AbsenceRow {
  requestId: number;
  itemId: number;
  employeeId: number;
  employeeName: string;
  color: string;
  leaveTypeName: string;
  startAt: string;
  endAt: string;
  minutes: number;
  /** 표시용 1일(분) = 휴가원에 저장된 근무시간 기준 */
  dayMinutes: number;
}

export interface Absences {
  date: string;
  weekStart: string;
  weekEnd: string;
  today: AbsenceRow[];
  week: AbsenceRow[];
}

/** 휴가원 출력 데이터 */
export interface LeavePrintData {
  request: LeaveRequest;
  /** 양식 제출일자 (= 휴가원의 제출일 appliedOn) */
  submitDate: string;
  /** 휴가현황 기준 연도 (제출일의 연도) */
  year: number;
  /** 결재칸 (출력할 때의 직원 설정) */
  approvalRoles: string[];
  /** 휴가현황 표: 체크박스와 같은 종류(차감 여부 무관), 표시 순서대로. name = 보이는 이름 (양식 안에서 겹치면 관리 이름) */
  balanceTable: {
    leaveTypeId: number;
    name: string;
    /** 차감 안 하는 종류는 null */
    grantedMinutes: number | null;
    /**
     * 금회사용 = 그 줄에 든 이 휴가원 몫 (BalanceRow.currentMinutes). 미차감 휴가원은 그 종류 사용 시간 그대로.
     * null = 빈칸 (이번에 안 쓴 종류). 0 = 직접 0으로 입력한 항목 (0일로 적힘)
     */
    currentMinutes: number | null;
    /** 누적사용 (금회 포함, 이 휴가원까지 낸 휴가원만) */
    usedMinutes: number;
    /** 차감 안 하는 종류는 null */
    remainingMinutes: number | null;
  }[];
  /** 상세내용 체크박스: 그 직원에게 적용되거나 기록이 있는 활성 종류(표시 순서) + 이번에 사용한 종류 (비활성·영구 삭제 포함). name 은 휴가현황 표와 같은 규칙 */
  checkboxes: { leaveTypeId: number; name: string; checked: boolean }[];
  footerImage: FooterImage;
}

/** 일반 / 사회복무요원 특별휴가 / 사회복무요원 특별휴가(시상) */
export type OvertimeKind = "general" | "soldier" | "award";
export type OvertimeCategory = "official_event" | "special_work" | "other" | "special_leave" | "award";

export interface OvertimeTarget {
  employeeId: number;
  /** 작성 시점 값 */
  employeeName: string;
  /** 직원이 영구 삭제됨 (적립도 함께 삭제됨) */
  employeeDeleted: boolean;
  /** 적립량(분). 일반 = 대상자마다 넣은 금일발생, 요원·시상 = 일수 × 1일 */
  minutes: number;
  /** 1일(분) = 처음 대상으로 저장할 때 그 직원의 하루 근무시간 (적립량을 일·시간·분으로 보여 줄 때) */
  dayMinutes: number;
  /** 요원·시상: 발생 일수. 일반: null */
  days: number | null;
  /** 요원: 발생 월 (1~12). 일반·시상: null */
  month: number | null;
  /** 적립 휴가 종류 (신청서에서 대상자마다 고름) */
  leaveTypeId: number;
}

export interface OvertimeRequest {
  id: number;
  kind: OvertimeKind;
  /** 일반: 근무 시작·종료 일시 */
  workStartAt: string | null;
  workEndAt: string | null;
  /** 일반: 누적 (선택 입력, 출력하지 않음) */
  cumulativeNote: string;
  category: OvertimeCategory;
  /** 일반: 상세내용이 기타일 때 적은 내용 (그 밖에는 "") */
  categoryOther: string;
  workDetails: string;
  /** 요원·시상: 지급일자 */
  paidOn: string | null;
  /** 일반: 제출일. 작성·수정할 때나 출력할 때 정함 (null = 미제출) */
  submittedOn: string | null;
  status: DocStatus;
  cancelledAt: string | null;
  lastPrintedAt: string | null;
  /** 보는 계정이 출력 안 함·출력한 뒤 바뀜 알림을 마지막으로 삭제한 일시 (휴가원과 같음) */
  noticeClearedAt: string | null;
  createdAt: string;
  updatedAt: string;
  targets: OvertimeTarget[];
  /** 현재 부여 내역이 생성되어 있는지 */
  accrued: boolean;
}

export interface OvertimePrintData {
  request: OvertimeRequest;
  /** 양식 제출일자: 일반 = 저장된 제출일, 요원·시상 = 출력하는 날짜 */
  submitDate: string;
  /** 머리글·발생현황 연도 */
  year: number;
  /** 결재칸 (출력할 때의 설정) */
  approvalRoles: string[];
  footerImage: FooterImage;
}

export type HolidayKind = "public" | "center";
type HolidaySource = "auto" | "manual";

export interface Holiday {
  id: number;
  date: string;
  name: string;
  kind: HolidayKind;
  source: HolidaySource;
  active: boolean;
}

export interface RecalcChange {
  requestId: number;
  itemId: number;
  employeeName: string;
  /** 표시용 1일(분) = 휴가원에 저장된 근무시간 기준 */
  dayMinutes: number;
  leaveTypeName: string;
  startAt: string;
  endAt: string;
  beforeMinutes: number;
  afterMinutes: number;
}

export interface HolidayChangeResult {
  holiday: Holiday | null;
  recalculated: RecalcChange[];
}

export type AuditEntity =
  | "leave_request"
  | "overtime_request"
  | "employee"
  | "leave_type"
  | "leave_grant"
  | "opening_balance"
  | "holiday"
  | "department"
  | "category"
  | "approval_role"
  | "settings"
  | "system"
  | "member";

export type AuditAction =
  | "create"
  | "update"
  | "cancel"
  | "restore"
  | "activate"
  | "deactivate"
  | "delete"
  | "print"
  | "clear_notice"
  | "skip_grant"
  | "accrue"
  | "recalculate"
  | "backup"
  | "restore_backup"
  | "update_app";

export interface AuditLog {
  id: number;
  at: string;
  ip: string;
  /** 작업한 계정의 아이디 (자동 작업·예전 기록은 "") */
  memberName: string;
  entity: AuditEntity;
  entityId: number | null;
  /** 관련 직원 (필터용, 없으면 null) */
  employeeId: number | null;
  action: AuditAction;
  summary: string;
  before: unknown;
  after: unknown;
}

export interface AuditLogPage {
  rows: AuditLog[];
  total: number;
}

/** 확인할 일 알림: 본인(GET /api/notices) 또는 모든 활성 직원(GET /api/notices/all, 관리자) */
export interface Notices {
  /** 출력한 뒤 바뀐(수정됨·휴가현황 바뀜) 휴가원 먼저, 그다음 출력 안 한 휴가원 (각각 휴가 시작이 최근인 것부터) */
  leaveRequests: LeaveRequest[];
  /** 대상자로 든 시간외근무 신청서: 출력 뒤 수정됨 먼저, 그다음 출력 안 함(미제출 포함) */
  overtime: OvertimeRequest[];
  /** 잔여가 부족한 휴가 종류 먼저, 그다음 곧(60일 안) 소멸하는 종류 */
  balances: { employee: Employee; row: BalanceRow }[];
}

/** 본인 알림. 관리자는 마지막 백업 오류와 부여 규칙의 할 일도 (관리자가 아니거나 없으면 null·0) */
export interface MyNotices extends Notices {
  backupError: string | null;
  /** 부여일이 되었는데 아직 부여하지 않은 규칙 부여 수 */
  dueGrants: number;
  /** 자동으로 부여했고 아직 확인하지 않은 수 */
  unseenGrants: number;
}

export interface UsageReport {
  year: number;
  leaveTypes: LeaveType[];
  rows: {
    employee: Employee;
    balances: BalanceRow[];
  }[];
}

export interface BackupFile {
  name: string;
  location: "local" | "nas";
  size: number;
  modifiedAt: string;
}

/** 자동 백업 방식 (여러 개 함께 켤 수 있음, 모두 끄면 자동 백업 없음) */
export interface BackupSchedule {
  /** 서버(프로그램)가 시작될 때마다 */
  onStart: boolean;
  /** 마지막 백업에서 N시간 지날 때마다 (1~24). null = 끔 */
  intervalHours: number | null;
  /** 매일 이 시각들 "HH:MM" (오름차순). 빈 배열 = 끔 */
  times: string[];
  /** 보관 일수 (로컬·NAS). 0 = 지우지 않음 */
  keepDays: number;
}

export interface SystemInfo {
  version: string;
  updateRepo: string | null;
  autoUpdate: boolean;
  lastUpdateCheckAt: string | null;
  lastUpdatedAt: string | null;
  latestVersion: string | null;
  lastBackupAt: string | null;
  lastBackupError: string | null;
  nasBackupDir: string | null;
  backupDir: string;
  backupSchedule: BackupSchedule;
  /** 서버 프로세스마다 다른 값. 재시작을 기다릴 때 바뀌었는지 확인 */
  bootId: string;
  /** 새 버전이 정상 기동하지 않아 되돌린 기록 */
  updateFailure: { version: string; at: string; message: string } | null;
}

export interface UpdateCheckResult {
  latestVersion: string | null;
  updateAvailable: boolean;
  message: string;
}

/** 영구 삭제 전 확인: 함께 지워지거나 남는 기록 수 */
export interface DeleteCheck {
  /** 휴가원 (직원: 그 직원의 휴가원, 휴가 종류: 그 종류 항목이 있는 휴가원). 지우지 않고 남김 */
  leaveRequests: number;
  /** 시간외근무 신청서 (직원: 대상으로 들어간 신청서). 지우지 않고 남김 */
  overtimeRequests: number;
  /** 부여 내역 (balanceKept 이면 숨겨 보관, 아니면 함께 지움) */
  grants: number;
  /** 기존 잔여 (balanceKept 이면 숨겨 보관, 아니면 함께 지움) */
  openingBalances: number;
  /** 남는 휴가원의 휴가현황을 그대로 보이도록 부여 내역·기존 잔여를 지우지 않고 숨겨 보관 (휴가원이 있는 직원) */
  balanceKept: boolean;
  /** 삭제할 수 없는 이유 (null = 삭제 가능) */
  blockedReason: string | null;
}

/** 로그인한 계정 */
export interface Me {
  id: number;
  loginId: string;
  /** 직원 성명 (admin 처럼 직원과 연결되지 않은 계정은 아이디) */
  name: string;
  employeeId: number | null;
  isAdmin: boolean;
  /** 처음부터 있는 admin 계정 (관리자 권한 주기·빼기). 아이디를 바꿔도 그대로 */
  isSuper: boolean;
  /** 새 비밀번호를 정해야 화면이 열림 (처음 로그인한 admin, 비밀번호를 초기화한 계정) */
  mustChangePassword: boolean;
}

export interface AuthState {
  /** 로그인하지 않았으면 null */
  me: Me | null;
}

/** 계정마다 기억한 화면별 필터 (기억한 적 없는 화면은 없음) */
export type SavedFilters = Partial<Record<FilterScreen, unknown>>;

/** 회원 관리 화면의 계정 */
export interface Member {
  id: number;
  loginId: string;
  employeeId: number | null;
  /** 연결된 직원의 성명·소속 (admin 은 "") */
  employeeName: string;
  department: string;
  isAdmin: boolean;
  isSuper: boolean;
  createdAt: string;
}
