// API 입력 검사 (화면과 서버가 같은 규칙을 씀). 오류 메시지는 화면에 그대로 보여주므로 한국어로 작성.
import { z } from "zod";
import { dailyWorkMinutes } from "./leave.ts";
import {
  LEAVE_STEP_MINUTES,
  YEAR_RANGE_MESSAGE,
  isDateString,
  isDateTimeString,
  isInYearRange,
  isTimeString,
  parseTime,
} from "./time.ts";
import type { FooterAlign } from "./types.ts";

// 아래 규칙에서 빠진 메시지(형식이 다른 값 등)도 한국어로 나오도록 기본 메시지를 한국어로
z.config(z.locales.ko());

const trimmed = (max: number, label: string) =>
  z.string().trim().max(max, `${label}은(는) ${max}자 이하로 입력하세요.`);

export const dateString = z
  .string()
  .refine(isDateString, "날짜 형식이 올바르지 않습니다. (YYYY-MM-DD)")
  .refine(isInYearRange, YEAR_RANGE_MESSAGE);
const timeString = z.string().refine(isTimeString, "시각 형식이 올바르지 않습니다. (HH:MM)");
export const dateTimeString = z
  .string()
  .refine(isDateTimeString, "일시 형식이 올바르지 않습니다. (YYYY-MM-DDTHH:MM)")
  .refine(isInYearRange, YEAR_RANGE_MESSAGE);
const idSchema = z.coerce
  .number({ error: "항목을 선택하세요." })
  .int("항목을 선택하세요.")
  .positive("항목을 선택하세요.");
const colorString = z.string().regex(/^#[0-9a-fA-F]{6}$/, "색상 형식이 올바르지 않습니다. (#RRGGBB)");

/** 10분 단위 시간(분) */
const stepMinutes = (label: string) =>
  z
    .number({ error: `${label}을(를) 숫자로 입력하세요.` })
    .int(`${label}은(는) 10분 단위로 입력하세요.`)
    .min(LEAVE_STEP_MINUTES, `${label}은(는) 10분 이상이어야 합니다.`)
    .refine((v) => v % LEAVE_STEP_MINUTES === 0, `${label}은(는) 10분 단위로 입력하세요.`);

/**
 * 근무시간 검사 (직원 근무시간, 설정의 근무시간 기본값 공통).
 * 시각 형식이 틀리면 각 필드 자체 오류로 알리고 여기서는 건너뜀. 종료 ≤ 시작이면 그 메시지 하나만.
 */
function addWorkHourIssues(
  start: string,
  end: string,
  ctx: z.RefinementCtx,
  startPath: string,
  endPath: string,
): void {
  if (!isTimeString(start) || !isTimeString(end)) return;
  if (parseTime(end) <= parseTime(start)) {
    ctx.addIssue({ code: "custom", message: "근무 종료시각은 시작시각보다 뒤여야 합니다.", path: [endPath] });
    return;
  }
  if (parseTime(start) % LEAVE_STEP_MINUTES !== 0 || parseTime(end) % LEAVE_STEP_MINUTES !== 0) {
    ctx.addIssue({ code: "custom", message: "근무시간은 10분 단위로 입력하세요.", path: [startPath] });
  }
  if (dailyWorkMinutes({ workStart: start, workEnd: end }) <= 0) {
    ctx.addIssue({ code: "custom", message: "점심시간(12:00~13:00)을 빼면 근무시간이 없습니다.", path: [endPath] });
  }
}

export const employeeInput = z
  .object({
    name: trimmed(50, "성명").min(1, "성명을 입력하세요."),
    department: trimmed(50, "소속"),
    color: colorString,
    workDays: z
      .array(
        z
          .number({ error: "근무 요일이 올바르지 않습니다." })
          .int("근무 요일이 올바르지 않습니다.")
          .min(0, "근무 요일이 올바르지 않습니다.")
          .max(6, "근무 요일이 올바르지 않습니다."),
      )
      .min(1, "근무 요일을 하나 이상 선택하세요.")
      .transform((days) => [...new Set(days)].sort((a, b) => a - b)),
    workStart: timeString,
    workEnd: timeString,
    emergencyContact: trimmed(50, "비상연락처"),
    /** 결재칸 이름. 결재칸 목록에 있는지와 순서는 서버가 맞춤 */
    approvalRoles: z
      .array(z.string({ error: "결재칸이 올바르지 않습니다." }))
      .min(1, "결재칸을 하나 이상 선택하세요."),
    category: trimmed(30, "구분"),
    /** 입사일 (부여 규칙의 근속 기준). null(또는 생략) = 모름 */
    hiredOn: dateString.nullish().transform((v) => v ?? null),
  })
  .superRefine((v, ctx) => addWorkHourIssues(v.workStart, v.workEnd, ctx, "workStart", "workEnd"));
export type EmployeeInput = z.infer<typeof employeeInput>;

/**
 * 관리 화면에서 직접 입력하는 부여량: 일 + 시간 + 분(10분 단위).
 * 서버가 직원마다 "1일 = 그 직원의 하루 근무시간"으로 분으로 바꿔 저장한다.
 */
const grantAmountFields = {
  days: z
    .number({ error: "부여량(일)을 숫자로 입력하세요." })
    .int("부여량(일)은 정수로 입력하세요.")
    .min(0, "부여량은 0 이상이어야 합니다.")
    .max(9999, "부여량(일)은 9999 이하로 입력하세요."),
  hours: z
    .number({ error: "부여량(시간)을 숫자로 입력하세요." })
    .int("부여량(시간)은 정수로 입력하세요.")
    .min(0, "부여량은 0 이상이어야 합니다.")
    .max(99999, "부여량(시간)이 너무 큽니다."),
  minutes: z
    .number({ error: "부여량(분)을 숫자로 입력하세요." })
    .int("부여량(분)은 정수로 입력하세요.")
    .min(0, "부여량은 0 이상이어야 합니다.")
    .max(99999, "부여량(분)이 너무 큽니다.")
    .refine((m) => m % LEAVE_STEP_MINUTES === 0, "부여량(분)은 10분 단위로 입력하세요.")
    .default(0),
};
const grantAmountPositive = (v: { days: number; hours: number; minutes: number }) =>
  v.days > 0 || v.hours > 0 || v.minutes > 0;
const GRANT_AMOUNT_REQUIRED = { error: "부여량을 입력하세요.", path: ["days"] };

const GRANT_FROM_MESSAGE = "근속은 0개월~50년 사이로 입력하세요.";
/** 부여 규칙 한 줄: 근속 fromMonths 개월부터 다음 줄 전까지 cycle 마다 그 양을 부여 */
export const grantRuleInput = z
  .object({
    fromMonths: z.number({ error: GRANT_FROM_MESSAGE }).int(GRANT_FROM_MESSAGE).min(0, GRANT_FROM_MESSAGE).max(600, GRANT_FROM_MESSAGE),
    cycle: z.enum(["once", "monthly", "hire_year", "jan1"], { error: "주기를 선택하세요." }),
    ...grantAmountFields,
  })
  .refine(grantAmountPositive, GRANT_AMOUNT_REQUIRED);

const optionalInt = z.number({ error: "숫자로 입력하세요." }).int("정수로 입력하세요.").nullable().optional();

export const leaveTypeInput = z
  .object({
    name: trimmed(30, "휴가 종류 이름").min(1, "휴가 종류 이름을 입력하세요."),
    /** 표시 이름 (선택, 빈 값 = 이름 그대로) */
    displayName: trimmed(30, "표시 이름").default(""),
    deducts: z.boolean(),
    balanceMode: z.enum(["yearly", "cumulative", "expire_date", "grant_period", "used_up"], {
      error: "잔여 방식을 선택하세요.",
    }),
    /** 정한 날짜 소멸: 소멸일 (월·일) */
    expireMonth: optionalInt,
    expireDay: optionalInt,
    /** 부여 후 기간 소멸: 부여일부터 쓸 수 있는 개월 수 (1~120) */
    validMonths: optionalInt,
    /** 남은 양이 없으면 숨김: 잔여가 0 이하인 직원의 휴가원 작성 목록·휴가원 양식에서 숨김 (차감하는 종류만, 생략하면 소진만 숨김) */
    hideWhenEmpty: z.boolean().optional(),
    /** 특정 날짜 후 숨김: 휴가원 제출일이 이 날보다 뒤면 숨김. null(또는 생략) = 숨기지 않음 */
    hideAfterDate: dateString.nullish(),
    /** 첫 부여 후 기간 숨김: 처음 부여받은 날부터 이 개월 수(1~120)가 지나면 숨김. null(또는 생략) = 숨기지 않음 */
    hideAfterMonths: optionalInt,
    /** 적용 대상 (규칙은 leaveTypeAppliesTo). null(또는 생략) = 전체 직원 */
    target: z
      .object({
        departments: z
          .array(z.string().trim().min(1).max(30), { error: "소속을 선택하세요." })
          .max(100, "소속이 너무 많습니다.")
          .refine((v) => new Set(v).size === v.length, "같은 소속이 중복 선택되었습니다.")
          .default([]),
        categories: z
          .array(z.string().trim().min(1).max(30), { error: "구분을 선택하세요." })
          .max(100, "구분이 너무 많습니다.")
          .refine((v) => new Set(v).size === v.length, "같은 구분이 중복 선택되었습니다.")
          .default([]),
        employeeIds: z
          .array(idSchema, { error: "직원을 선택하세요." })
          .max(500, "적용 대상 직원이 너무 많습니다.")
          .refine((ids) => new Set(ids).size === ids.length, "같은 직원이 중복 선택되었습니다.")
          .default([]),
      })
      .refine((t) => t.departments.length + t.categories.length + t.employeeIds.length > 0, {
        error: "적용 대상으로 소속·구분·직원 중 하나 이상을 고르세요.",
      })
      .nullish(),
    /** 부여 규칙 (근속 기간마다 한 줄). 빈 배열(또는 생략) = 규칙 없음 */
    grantRules: z
      .array(grantRuleInput)
      .max(30, "부여 규칙은 30줄까지 넣을 수 있습니다.")
      .refine((rules) => new Set(rules.map((r) => r.fromMonths)).size === rules.length, "근속이 같은 줄이 있습니다.")
      .default([]),
    /** 규칙 적용 시작일: 부여일이 이 날부터인 것만 규칙으로 부여 (규칙이 있으면 필수) */
    grantRulesFrom: dateString.nullish(),
    sortOrder: z
      .number({ error: "표시 순서를 숫자로 입력하세요." })
      .int("표시 순서는 정수로 입력하세요.")
      .min(0, "표시 순서는 0~9999 사이로 입력하세요.")
      .max(9999, "표시 순서는 0~9999 사이로 입력하세요."),
    /** 수정: 기록이 있는 종류의 잔여 방식(소멸일·기간 포함)을 바꾸는 것을 확인함 (없이 바꾸면 409) */
    confirmRuleChange: z.boolean().optional(),
  })
  .superRefine((v, ctx) => {
    if (v.grantRules.length > 0 && !v.grantRulesFrom) {
      ctx.addIssue({ code: "custom", message: "규칙 적용 시작일을 입력하세요.", path: ["grantRulesFrom"] });
    }
    if (v.balanceMode === "expire_date") {
      const m = v.expireMonth ?? 0;
      if (m < 1 || m > 12) {
        ctx.addIssue({ code: "custom", message: "소멸일의 월을 1~12로 입력하세요.", path: ["expireMonth"] });
        return;
      }
      const last = new Date(Date.UTC(2000, m, 0)).getUTCDate(); // 2월은 29일까지 (윤년이 아니면 말일로 봄)
      const d = v.expireDay ?? 0;
      if (d < 1 || d > last) {
        ctx.addIssue({ code: "custom", message: `소멸일의 일을 1~${last}로 입력하세요.`, path: ["expireDay"] });
      }
    }
    if (v.balanceMode === "grant_period") {
      const n = v.validMonths ?? 0;
      if (n < 1 || n > 120) {
        ctx.addIssue({ code: "custom", message: "쓸 수 있는 기간을 1~120개월로 입력하세요.", path: ["validMonths"] });
      }
    }
    if (v.hideAfterMonths != null && (v.hideAfterMonths < 1 || v.hideAfterMonths > 120)) {
      ctx.addIssue({ code: "custom", message: "숨김 기간을 1~120개월로 입력하세요.", path: ["hideAfterMonths"] });
    }
    // 잔여가 있어야 다 썼는지 알 수 있음
    if (v.balanceMode === "used_up" && !v.deducts) {
      ctx.addIssue({
        code: "custom",
        message: "소진은 잔여에서 차감하는 종류만 고를 수 있습니다.",
        path: ["balanceMode"],
      });
    }
  })
  // 방식에 쓰지 않는 값은 비움
  .transform((v) => ({
    ...v,
    expireMonth: v.balanceMode === "expire_date" ? (v.expireMonth ?? null) : null,
    expireDay: v.balanceMode === "expire_date" ? (v.expireDay ?? null) : null,
    validMonths: v.balanceMode === "grant_period" ? (v.validMonths ?? null) : null,
    // 잔여가 없는(차감하지 않는) 종류는 다 썼는지 알 수 없음
    hideWhenEmpty: v.deducts ? (v.hideWhenEmpty ?? v.balanceMode === "used_up") : false,
    hideAfterDate: v.hideAfterDate ?? null,
    hideAfterMonths: v.hideAfterMonths ?? null,
    grantRules: [...v.grantRules].sort((a, b) => a.fromMonths - b.fromMonths),
    grantRulesFrom: v.grantRules.length > 0 ? (v.grantRulesFrom ?? null) : null,
    target: v.target
      ? {
          departments: v.target.departments,
          categories: v.target.categories,
          employeeIds: [...v.target.employeeIds].sort((a, b) => a - b),
        }
      : null,
  }));
export type LeaveTypeInput = z.infer<typeof leaveTypeInput>;

export const grantInput = z
  .object({
    employeeId: idSchema,
    leaveTypeId: idSchema,
    grantDate: dateString,
    ...grantAmountFields,
    note: trimmed(200, "비고"),
  })
  .refine(grantAmountPositive, GRANT_AMOUNT_REQUIRED);
export type GrantInput = z.infer<typeof grantInput>;

/** 일괄 부여의 종류 한 줄: 종류 + 양 */
export const grantBulkItem = z.object({ leaveTypeId: idSchema, ...grantAmountFields }).refine(grantAmountPositive, GRANT_AMOUNT_REQUIRED);

/**
 * 여러 직원 × 여러 종류를 한 번에 (종류마다 양이 다를 수 있음, 직원 × 종류마다 부여 1건).
 * 양은 직원마다 그 사람의 1일로 계산
 */
export const grantBulkInput = z.object({
  employeeIds: z
    .array(idSchema, { error: "직원을 선택하세요." })
    .min(1, "직원을 한 명 이상 선택하세요.")
    .max(200, "한 번에 200명까지 부여할 수 있습니다.")
    .refine((ids) => new Set(ids).size === ids.length, "같은 직원이 중복 선택되었습니다."),
  items: z
    .array(grantBulkItem, { error: "휴가 종류를 선택하세요." })
    .min(1, "휴가 종류를 하나 이상 넣으세요.")
    .max(30, "한 번에 30종류까지 부여할 수 있습니다.")
    .refine((items) => new Set(items.map((i) => i.leaveTypeId)).size === items.length, "같은 휴가 종류가 중복되었습니다."),
  grantDate: dateString,
  note: trimmed(200, "비고"),
});
export type GrantBulkInput = z.infer<typeof grantBulkInput>;

/** 영구 삭제: 기록이 있으면 확인용으로 이름을 그대로 입력 */
export const deleteInput = z.object({
  confirmName: z.string().trim().max(100).default(""),
});

export const openingBalanceInput = z
  .object({
    employeeId: idSchema,
    leaveTypeId: idSchema,
    year: z
      .number({ error: "연도를 숫자로 입력하세요." })
      .int("연도는 2000~2100 사이로 입력하세요.")
      .min(2000, "연도는 2000~2100 사이로 입력하세요.")
      .max(2100, "연도는 2000~2100 사이로 입력하세요."),
    baseDate: dateString,
    /** 올해 총 부여량(분, 10분 단위). 화면에서 그 직원의 1일 기준으로 일·시간을 분으로 바꿔 보냄 */
    totalGrantedMinutes: z
      .number({ error: "총 부여량을 숫자로 입력하세요." })
      .int("총 부여량은 10분 단위로 입력하세요.")
      .min(0, "총 부여량은 0 이상이어야 합니다.")
      .max(9999 * 24 * 60, "총 부여량이 너무 큽니다.")
      .refine((v) => v % LEAVE_STEP_MINUTES === 0, "총 부여량은 10분 단위로 입력하세요."),
    /** 현재 잔여량(분, 10분 단위) */
    remainingMinutes: z
      .number({ error: "잔여량을 숫자로 입력하세요." })
      .int("잔여량은 10분 단위로 입력하세요.")
      .min(0, "잔여량은 0 이상이어야 합니다.")
      .refine((v) => v % LEAVE_STEP_MINUTES === 0, "잔여량은 10분 단위로 입력하세요."),
  })
  .refine((v) => Number(v.baseDate.slice(0, 4)) === v.year, {
    error: "기준일자는 해당 연도 안의 날짜여야 합니다.",
    path: ["baseDate"],
  });
export type OpeningBalanceInput = z.infer<typeof openingBalanceInput>;

/** 설정 저장 (근무시간 기본값) */
export const settingsInput = z
  .object({
    /** 직원 추가 시 근무시간 기본값 */
    defaultWorkStart: timeString,
    defaultWorkEnd: timeString,
  })
  .superRefine((v, ctx) => addWorkHourIssues(v.defaultWorkStart, v.defaultWorkEnd, ctx, "defaultWorkStart", "defaultWorkEnd"));

/** 부여 규칙의 부여 방식 저장: true = 부여일이 되면 자동으로 부여, false = 관리자가 확인하고 부여 */
export const grantModeInput = z.object({ auto: z.boolean({ error: "부여 방식을 고르세요." }) });

/** 부여 규칙으로 할 부여 하나 (서버가 보낸 DueGrant 를 가리킴) */
const dueGrantRef = z.object({ employeeId: idSchema, leaveTypeId: idSchema, key: z.string(), dueOn: dateString });
const DUE_GRANT_REQUIRED = "부여할 휴가를 하나 이상 고르세요.";

/** 확인하고 부여: 고른 것 + 고친 양 */
export const ruleGrantInput = z.object({
  items: z
    .array(dueGrantRef.extend(grantAmountFields).refine(grantAmountPositive, GRANT_AMOUNT_REQUIRED))
    .min(1, DUE_GRANT_REQUIRED),
});
export type RuleGrantInput = z.infer<typeof ruleGrantInput>;

/** 규칙에 따른 부여를 건너뜀 (다시 나오지 않음) */
export const ruleGrantSkipInput = z.object({ items: z.array(dueGrantRef).min(1, DUE_GRANT_REQUIRED) });
export type RuleGrantSkipInput = z.infer<typeof ruleGrantSkipInput>;

/** 자동으로 부여한 것을 확인함 (알림에서 뺌) */
export const autoGrantSeenInput = z.object({ grantIds: z.array(idSchema).min(1) });

/** 푸터 이미지 파일 최대 크기 (서버 bodyLimit 2MB 안에 base64 로 들어가야 함) */
export const FOOTER_IMAGE_MAX_BYTES = 1024 * 1024;

/** 푸터 이미지 출력 높이(mm) */
export const FOOTER_HEIGHT_MIN_MM = 5;
export const FOOTER_HEIGHT_MAX_MM = 40;
const FOOTER_HEIGHT_MESSAGE = `높이는 ${FOOTER_HEIGHT_MIN_MM}~${FOOTER_HEIGHT_MAX_MM}mm 정수로 입력하세요.`;

export const FOOTER_ALIGN_LABEL: Record<FooterAlign, string> = { left: "왼쪽", center: "가운데", right: "오른쪽" };

/** 푸터 이미지·크기·위치 저장 */
export const footerImageInput = z.object({
  /** PNG·JPG 의 data: URL. null = 기본 이미지로 */
  image: z
    .string({ error: "푸터 이미지를 고르세요." })
    .max(
      "data:image/jpeg;base64,".length + Math.ceil(FOOTER_IMAGE_MAX_BYTES / 3) * 4,
      "푸터 이미지는 1MB 이하만 쓸 수 있습니다.",
    )
    .regex(/^data:image\/(?:png|jpeg);base64,[A-Za-z0-9+/]+={0,2}$/, "푸터 이미지는 PNG·JPG 파일만 쓸 수 있습니다.")
    .nullable(),
  heightMm: z
    .number({ error: FOOTER_HEIGHT_MESSAGE })
    .int(FOOTER_HEIGHT_MESSAGE)
    .min(FOOTER_HEIGHT_MIN_MM, FOOTER_HEIGHT_MESSAGE)
    .max(FOOTER_HEIGHT_MAX_MM, FOOTER_HEIGHT_MESSAGE),
  align: z.enum(["left", "center", "right"], { error: "위치를 고르세요." }),
});

/** NAS 백업 폴더 저장. 빈 값 = NAS 백업 끔 */
export const nasBackupDirInput = z.object({
  nasBackupDir: trimmed(260, "NAS 백업 폴더").refine(
    (v) => v === "" || /^(?:[\\/]{2}[^\\/]+[\\/][^\\/]+|[A-Za-z]:[\\/])/.test(v),
    "NAS 백업 폴더는 \\\\NAS주소\\공유폴더 형식으로 입력하세요.",
  ),
});

/** 자동 백업 방식 저장 */
export const backupScheduleInput = z.object({
  onStart: z.boolean(),
  intervalHours: z
    .number({ error: "백업 간격을 숫자로 입력하세요." })
    .int("백업 간격은 정수로 입력하세요.")
    .min(1, "백업 간격은 1~24시간으로 입력하세요.")
    .max(24, "백업 간격은 1~24시간으로 입력하세요.")
    .nullable(),
  times: z
    .array(timeString)
    .max(24, "백업 시각은 24개까지 정할 수 있습니다.")
    .transform((times) => [...new Set(times)].sort()),
  keepDays: z
    .number({ error: "보관 일수를 숫자로 입력하세요." })
    .int("보관 일수는 정수로 입력하세요.")
    .min(0, "보관 일수는 0~3650일로 입력하세요.")
    .max(3650, "보관 일수는 0~3650일로 입력하세요."),
});

export const departmentInput = z.object({
  name: trimmed(50, "소속 이름").min(1, "소속 이름을 입력하세요."),
  sortOrder: z
    .number({ error: "표시 순서를 숫자로 입력하세요." })
    .int("표시 순서는 정수로 입력하세요.")
    .min(0, "표시 순서는 0~9999 사이로 입력하세요.")
    .max(9999, "표시 순서는 0~9999 사이로 입력하세요."),
});

export const categoryInput = z.object({
  name: trimmed(30, "구분 이름").min(1, "구분 이름을 입력하세요."),
  /** 이 구분인 직원이 사회복무요원 특별휴가 신청서의 대상 */
  socialServiceAgent: z.boolean(),
  sortOrder: z
    .number({ error: "표시 순서를 숫자로 입력하세요." })
    .int("표시 순서는 정수로 입력하세요.")
    .min(0, "표시 순서는 0~9999 사이로 입력하세요.")
    .max(9999, "표시 순서는 0~9999 사이로 입력하세요."),
});

/** 결재칸 최대 개수 (양식 너비에 들어가는 만큼) */
export const APPROVAL_ROLE_MAX = 8;

export const approvalRoleInput = z.object({
  name: trimmed(10, "결재칸 이름").min(1, "결재칸 이름을 입력하세요."),
  /** 새 직원에게 처음부터 골라 둠 */
  employeeDefault: z.boolean(),
  /** 시간외근무 신청서 결재란에 나옴 */
  overtime: z.boolean(),
  sortOrder: z
    .number({ error: "표시 순서를 숫자로 입력하세요." })
    .int("표시 순서는 정수로 입력하세요.")
    .min(0, "표시 순서는 0~9999 사이로 입력하세요.")
    .max(9999, "표시 순서는 0~9999 사이로 입력하세요."),
});

/** 순서 바꾸기 (휴가 종류·소속·구분·결재칸): 목록 전부의 id를 새 순서대로 */
export const orderInput = z.object({
  ids: z.array(idSchema).min(1, "순서를 바꿀 항목이 없습니다."),
});

const leaveRequestItemInput = z.object({
  leaveTypeId: idSchema,
  startAt: dateTimeString,
  endAt: dateTimeString,
  /** 직접 입력한 사용 시간(분, 0 이상 10분 단위). 없으면 기간으로 계산 */
  manualMinutes: z
    .number({ error: "사용 시간을 숫자로 입력하세요." })
    .int("사용 시간은 10분 단위로 입력하세요.")
    .min(0, "사용 시간은 0 이상이어야 합니다.")
    .refine((v) => v % LEAVE_STEP_MINUTES === 0, "사용 시간은 10분 단위로 입력하세요.")
    .nullable()
    .optional(),
});
export type LeaveRequestItemInput = z.infer<typeof leaveRequestItemInput>;

export const leaveRequestInput = z.object({
  employeeId: idSchema,
  items: z
    .array(leaveRequestItemInput)
    .min(1, "휴가 항목을 하나 이상 추가하세요.")
    .max(20, "휴가 항목은 20개까지 추가할 수 있습니다."),
  reason: trimmed(500, "휴가사유").min(1, "휴가사유를 입력하세요."),
  emergencyContact: trimmed(50, "비상연락처").min(1, "비상연락처를 입력하세요."),
  handoverNote: trimmed(2000, "업무인계 및 기타사항"),
  /** 미차감: 이 휴가원의 사용은 잔여에서 빼지 않음 */
  noDeduct: z.boolean().default(false),
  /** 제출일. 생략하면 새 휴가원은 저장한 날, 수정은 그대로 */
  appliedOn: dateString.optional(),
});

/**
 * 수정 저장(휴가원·시간외근무 신청서)에 함께 보내는 값: 수정을 시작할 때 본 문서의 updatedAt.
 * 그 사이 다른 사람이 고쳤으면(updatedAt 이 달라졌으면) 덮어쓰지 않고 거절함
 */
export const editBaseInput = z.object({
  baseUpdatedAt: z
    .string({ error: "수정을 시작한 시점 정보가 없습니다. 창을 닫고 다시 열어 주세요." })
    .min(1, "수정을 시작한 시점 정보가 없습니다. 창을 닫고 다시 열어 주세요."),
});

/** '출력 안 함' 알림을 한 번에 지울 문서들. 화면에서 본 updatedAt 도 보내, 그사이 고친 문서는 지우지 않게 함 */
export const clearUnprintedInput = z.object({
  docs: z.array(editBaseInput.extend({ id: z.number().int().positive() })).min(1, "알림을 삭제할 문서가 없습니다."),
});
export type ClearUnprintedInput = z.infer<typeof clearUnprintedInput>;

/** 휴가원 제출일만 수정 (항목·근무 일정은 그대로) */
export const leaveAppliedOnInput = z.object({
  appliedOn: dateString,
});

/** 일반 시간외근무 신청서 제출일만 수정 (적립은 그대로) */
export const overtimeSubmittedOnInput = z.object({
  submittedOn: dateString,
});

/** 시간외근무 신청서 출력. submittedOn: 일반 신청서의 제출일 (없으면 저장된 제출일 그대로, 미제출이면 오늘) */
export const overtimePrintInput = z.object({
  submittedOn: dateString.optional(),
});

export const leavePreviewInput = z.object({
  employeeId: idSchema,
  items: z.array(leaveRequestItemInput).max(20, "휴가 항목은 20개까지 추가할 수 있습니다."),
  /** 수정 중인 휴가원 (잔여·겹침 계산에서 제외) */
  excludeRequestId: idSchema.nullable().optional(),
  /** 미차감 휴가원 (신청 후 잔여 = 신청 전 잔여, 잔여 부족 경고 없음) */
  noDeduct: z.boolean().optional(),
  /** items 각각의 화면 항목 번호(1부터). 덜 채운 항목을 빼고 보낼 때 겹침 오류 문구의 번호를 화면과 맞춤. 없으면 받은 순서 */
  itemNos: z.array(z.number().int().positive()).optional(),
  /** 잔여 기준 제출일. 생략하면 새 휴가원은 오늘, 수정 중이면 그 휴가원의 제출일 */
  appliedOn: dateString.optional(),
});

/** 시간외근무 적립 휴가 종류 (신청서에서 대상자마다 고름) */
const accrualLeaveTypeId = z.coerce
  .number({ error: "적립할 휴가 종류를 선택하세요." })
  .int("적립할 휴가 종류를 선택하세요.")
  .positive("적립할 휴가 종류를 선택하세요.");

export const overtimeGeneralInput = z
  .object({
    kind: z.literal("general"),
    targets: z
      .array(
        z.object({
          employeeId: idSchema,
          leaveTypeId: accrualLeaveTypeId,
          /** 금일발생(분, 10분 단위, 대상자마다) */
          minutes: stepMinutes("금일발생"),
        }),
      )
      .min(1, "대상 직원을 한 명 이상 선택하세요.")
      .max(50, "대상은 50명까지 선택할 수 있습니다."),
    workStartAt: dateTimeString,
    workEndAt: dateTimeString,
    cumulativeNote: trimmed(100, "누적"),
    category: z.enum(["official_event", "special_work", "other"], { error: "상세내용을 선택하세요." }),
    /** 상세내용이 기타일 때 내용 (그 밖에는 저장하지 않음) */
    categoryOther: trimmed(30, "기타 내용"),
    workDetails: trimmed(3000, "근무내역"),
    /** 제출일. 생략하면 새 신청서는 미제출(출력할 때 정함), 수정은 그대로 */
    submittedOn: dateString.optional(),
  })
  .refine((v) => v.workEndAt > v.workStartAt, {
    error: "근무 종료일시는 시작일시보다 뒤여야 합니다.",
    path: ["workEndAt"],
  })
  .refine((v) => v.category !== "other" || v.categoryOther !== "", {
    error: "기타 내용을 입력하세요.",
    path: ["categoryOther"],
  })
  .refine((v) => new Set(v.targets.map((t) => t.employeeId)).size === v.targets.length, {
    error: "같은 직원이 중복 선택되었습니다.",
    path: ["targets"],
  });
export type OvertimeGeneralInput = z.infer<typeof overtimeGeneralInput>;

export const overtimeSoldierInput = z
  .object({
    kind: z.literal("soldier"),
    targets: z
      .array(
        z.object({
          employeeId: idSchema,
          leaveTypeId: accrualLeaveTypeId,
          /** 발생 일수 (기본 1) */
          days: z
            .number({ error: "발생 일수를 숫자로 입력하세요." })
            .int("발생 일수는 정수로 입력하세요.")
            .min(1, "발생 일수는 1~31 사이로 입력하세요.")
            .max(31, "발생 일수는 1~31 사이로 입력하세요."),
          /** 발생 월 1~12 */
          month: z
            .number({ error: "발생 월을 숫자로 입력하세요." })
            .int("발생 월은 1~12 사이로 입력하세요.")
            .min(1, "발생 월은 1~12 사이로 입력하세요.")
            .max(12, "발생 월은 1~12 사이로 입력하세요."),
        }),
      )
      .min(1, "대상 요원을 한 명 이상 선택하세요.")
      .max(50, "대상은 50명까지 선택할 수 있습니다."),
    paidOn: dateString,
    category: z.enum(["official_event", "special_leave"], { error: "상세내용을 선택하세요." }),
    workDetails: trimmed(3000, "근무내역"),
  })
  .refine((v) => new Set(v.targets.map((t) => t.employeeId)).size === v.targets.length, {
    error: "같은 요원이 중복 선택되었습니다.",
    path: ["targets"],
  });
export type OvertimeSoldierInput = z.infer<typeof overtimeSoldierInput>;

/** 사회복무요원 특별휴가(시상): 요원 특별휴가와 같고 발생 월이 없음. 상세내용은 시상 하나 */
export const overtimeAwardInput = z
  .object({
    kind: z.literal("award"),
    targets: z
      .array(
        z.object({
          employeeId: idSchema,
          leaveTypeId: accrualLeaveTypeId,
          /** 발생 일수 (기본 1) */
          days: z
            .number({ error: "발생 일수를 숫자로 입력하세요." })
            .int("발생 일수는 정수로 입력하세요.")
            .min(1, "발생 일수는 1~31 사이로 입력하세요.")
            .max(31, "발생 일수는 1~31 사이로 입력하세요."),
        }),
      )
      .min(1, "대상 요원을 한 명 이상 선택하세요.")
      .max(50, "대상은 50명까지 선택할 수 있습니다."),
    paidOn: dateString,
    category: z.literal("award").default("award"),
    workDetails: trimmed(3000, "근무내역"),
  })
  .refine((v) => new Set(v.targets.map((t) => t.employeeId)).size === v.targets.length, {
    error: "같은 요원이 중복 선택되었습니다.",
    path: ["targets"],
  });
export type OvertimeAwardInput = z.infer<typeof overtimeAwardInput>;

const overtimeInput = z.union([overtimeGeneralInput, overtimeSoldierInput, overtimeAwardInput]);
export type OvertimeInput = z.infer<typeof overtimeInput>;

export const holidayInput = z.object({
  date: dateString,
  name: trimmed(50, "이름").min(1, "이름을 입력하세요."),
  kind: z.enum(["public", "center"], { error: "구분을 선택하세요." }),
});
export type HolidayInput = z.infer<typeof holidayInput>;

/** 사회복무요원 특별휴가 근무내역 기본 문구 */
const SOLDIER_WORK_DETAILS_INTRO =
  "사회복지사업법 제 2조 4호에 따른 사회복지시설에서 근무하는 사회복무요원에게 월 1회 특별휴가 (연10일의) 특별휴가를 부여함.(시행일 25년 2월)";

export function soldierWorkDetails(targets: { name: string; month: number; days: number }[]): string {
  const lines = targets.map((t) => `- ${t.name} ${t.month}월 총 ${t.days}개 발생`);
  return [SOLDIER_WORK_DETAILS_INTRO, "", ...lines].join("\n");
}

/** 사회복무요원 특별휴가(시상) 근무내역 기본 문구 */
export function awardWorkDetails(targets: { name: string; days: number }[]): string {
  return targets.map((t) => `- ${t.name} 시상 특별휴가 ${t.days}일 지급`).join("\n");
}

/** 사회복무요원 특별휴가·특별휴가(시상) 양식 부서명 (고정) */
export const SOLDIER_FORM_DEPARTMENT = "희망세움지역아동센터";

/** 비밀번호: 4자 이상 */
const passwordSchema = z
  .string({ error: "비밀번호를 입력하세요." })
  .min(4, "비밀번호는 4자 이상으로 정하세요.")
  .max(100, "비밀번호는 100자 이하로 정하세요.");

/** 아이디: 영문·숫자 2~20자 (대소문자는 구별하지 않음) */
export const LOGIN_ID_PATTERN = /^[A-Za-z0-9]{2,20}$/;
const loginIdSchema = z
  .string({ error: "아이디를 입력하세요." })
  .trim()
  .regex(LOGIN_ID_PATTERN, "아이디는 영문·숫자 2~20자로 정하세요.");

export const loginInput = z.object({
  loginId: z.string({ error: "아이디를 입력하세요." }).trim().min(1, "아이디를 입력하세요.").max(50),
  password: z.string({ error: "비밀번호를 입력하세요." }).min(1, "비밀번호를 입력하세요.").max(100),
  remember: z.boolean().default(false),
});
export type LoginInput = z.infer<typeof loginInput>;

/**
 * 본인 계정 설정: 지금 비밀번호를 확인하고 아이디·비밀번호를 바꿈.
 * loginId 는 바꿀 때만 (없으면 그대로: 창을 연 사이 관리자가 바꾼 아이디를 예전 값으로 되돌리지 않게), newPassword "" = 그대로
 */
export const accountChangeInput = z.object({
  loginId: loginIdSchema.optional(),
  currentPassword: z.string({ error: "지금 비밀번호를 입력하세요." }).min(1, "지금 비밀번호를 입력하세요."),
  newPassword: z
    .string()
    .max(100, "비밀번호는 100자 이하로 정하세요.")
    .refine((v) => v === "" || v.length >= 4, "비밀번호는 4자 이상으로 정하세요.")
    .default(""),
});
export type AccountChangeInput = z.infer<typeof accountChangeInput>;

/** 계정마다 필터를 기억하는 화면 (서버에 저장 → 다른 PC에서 로그인해도 같음). 필터 내용은 화면이 정함 */
export const FILTER_SCREENS = [
  "calendar",
  "leaveList",
  "balances",
  "overtime",
  "employees",
  "grants",
  "openingBalances",
  "usage",
  "auditLogs",
] as const;
export type FilterScreen = (typeof FILTER_SCREENS)[number];
export const filterScreenSchema = z.enum(FILTER_SCREENS, { error: "필터를 기억하는 화면이 아닙니다." });

/** 한 화면의 필터 (JSON 객체나 배열) */
export const savedFilterInput = z
  .union([z.record(z.string(), z.unknown()), z.array(z.unknown())], { error: "필터 형식이 올바르지 않습니다." })
  .refine((v) => JSON.stringify(v).length <= 20_000, "필터가 너무 깁니다.");

/** 관리자가 계정 추가: 아이디·임시 비밀번호(처음 로그인 때 바꿔야 함)·연결할 직원 */
export const memberCreateInput = z.object({
  loginId: loginIdSchema,
  password: passwordSchema,
  employeeId: z.coerce.number({ error: "직원을 고르세요." }).int("직원을 고르세요.").positive("직원을 고르세요."),
});
export type MemberCreateInput = z.infer<typeof memberCreateInput>;

/** 관리자가 아이디 변경 */
export const memberLoginIdInput = z.object({ loginId: loginIdSchema });

/** 관리자가 정하는 임시 비밀번호 */
export const passwordResetInput = z.object({ password: passwordSchema });

export const memberAdminInput = z.object({ isAdmin: z.boolean({ error: "관리자 권한 값이 없습니다." }) });
