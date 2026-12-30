import type { SQLInputValue } from "node:sqlite";
import {
  addDays,
  clearUnprintedInput,
  dayMinutesOf,
  editBaseInput,
  formatDotDate,
  formatPeriod,
  leaveAppliedOnInput,
  leavePreviewInput,
  leaveRequestInput,
  needsPrint,
  needsReprint,
  type LeavePrintData,
  type LeaveRequest,
  type LeaveSaveResult,
  type Warning,
} from "@leave-flow/shared";
import type { FastifyInstance, FastifyRequest } from "fastify";
import type { AppContext } from "../context.ts";
import { execute, queryAll, transaction } from "../db/index.ts";
import { assertOwnLeave, meOf } from "../lib/access.ts";
import { badRequest, conflict, notFound } from "../lib/errors.ts";
import { clientIp, dateQuery, parseId, parseInput, queryInt, queryStr } from "../lib/http.ts";
import { writeAudit } from "../services/audit.ts";
import {
  assertItemsValid,
  buildPreview,
  buildPrintData,
  collectWarnings,
  describeRequest,
  evaluateItems,
  insertItems,
  overlapMessage,
  overlappingLeaves,
  savePrintFigures,
  savedRequestWarnings,
  scheduleOf,
  warningItemsOf,
} from "../services/leaveRequests.ts";
import { byDateJson, itemUsage } from "../services/leaveUsage.ts";
import { recordNoticeCleared, recordPrint } from "../services/print.ts";
import { deleteLeaveRequest } from "../services/purge.ts";
import { getEmployee, getLeaveRequest, getLeaveRequests } from "../services/queries.ts";
import { getFooterImage } from "../services/settings.ts";

export function registerLeaveRequestRoutes(app: FastifyInstance, ctx: AppContext): void {
  const { db } = ctx;

  const findRequest = (params: unknown): LeaveRequest => {
    const r = getLeaveRequest(db, parseId(params));
    if (!r) throw notFound("휴가원을 찾을 수 없습니다.");
    return r;
  };
  /** 영구 삭제된 직원의 휴가원은 보기·출력과 제출일 수정만 */
  const assertEmployeeKept = (r: LeaveRequest) => {
    if (r.employeeDeleted) {
      throw conflict("영구 삭제된 직원의 휴가원은 수정·취소·복구할 수 없습니다. (보기·출력과 제출일 수정만 가능)");
    }
  };
  /** 알림을 삭제한 일시와 이력 (트랜잭션 안에서). 삭제한 계정에서만 사라짐 */
  const saveNoticeCleared = (req: FastifyRequest, r: LeaveRequest, notice: string, now: string) => {
    recordNoticeCleared(db, "leave", r.id, now, meOf(req).id);
    writeAudit(
      db,
      clientIp(req),
      {
        entity: "leave_request",
        entityId: r.id,
        employeeId: r.employeeId,
        action: "clear_notice",
        summary: describeRequest(r, `'${notice}' 알림 삭제`),
      },
      now,
    );
  };
  const findEmployee = (id: number) => {
    const e = getEmployee(db, id);
    if (!e) throw notFound("직원을 찾을 수 없습니다.");
    return e;
  };

  // 목록: 첫 항목 시작 내림차순. from/to 는 항목 기간이 겹치는 휴가원
  // department/category 는 직원의 지금 소속·구분, leaveTypeId 는 그 종류 항목이 있는 휴가원,
  // limit/offset 은 나눠 불러오기 (달력 필터 항목별 목록)
  app.get("/leave-requests", async (req) => {
    const employeeId = queryInt(req.query, "employeeId");
    const status = queryStr(req.query, "status") ?? "active";
    if (status !== "active" && status !== "cancelled" && status !== "all") {
      throw badRequest("status 값이 올바르지 않습니다.");
    }
    const from = dateQuery(req.query, "from");
    const to = dateQuery(req.query, "to");
    const department = queryStr(req.query, "department");
    const category = queryStr(req.query, "category");
    const leaveTypeId = queryInt(req.query, "leaveTypeId");
    const limit = queryInt(req.query, "limit");
    const offset = queryInt(req.query, "offset") ?? 0;
    if (limit !== undefined && limit < 1) throw badRequest("limit 값이 올바르지 않습니다.");
    if (offset < 0) throw badRequest("offset 값이 올바르지 않습니다.");
    const where: string[] = [];
    const params: SQLInputValue[] = [];
    if (employeeId !== undefined) {
      where.push("r.employee_id = ?");
      params.push(employeeId);
    }
    if (department !== undefined) {
      where.push("r.employee_id IN (SELECT id FROM employees WHERE department = ?)");
      params.push(department);
    }
    if (category !== undefined) {
      where.push("r.employee_id IN (SELECT id FROM employees WHERE category = ?)");
      params.push(category);
    }
    if (leaveTypeId !== undefined) {
      where.push("EXISTS (SELECT 1 FROM leave_request_items i WHERE i.request_id = r.id AND i.leave_type_id = ?)");
      params.push(leaveTypeId);
    }
    if (status !== "all") {
      where.push("r.status = ?");
      params.push(status);
    }
    if (from || to) {
      where.push(
        `EXISTS (SELECT 1 FROM leave_request_items i WHERE i.request_id = r.id AND i.end_at > ? AND i.start_at < ?)`,
      );
      params.push(from ?? "", to ? addDays(to, 1) : "9999");
    }
    const ids = queryAll<{ id: number }>(
      db,
      `SELECT r.id FROM leave_requests r ${where.length ? `WHERE ${where.join(" AND ")}` : ""}
        ORDER BY (SELECT MIN(start_at) FROM leave_request_items WHERE request_id = r.id) DESC, r.id DESC
        ${limit !== undefined ? "LIMIT ? OFFSET ?" : ""}`,
      limit !== undefined ? [...params, limit, offset] : params,
    ).map((r) => Number(r.id));
    return getLeaveRequests(db, ids);
  });

  app.get("/leave-requests/:id", async (req) => findRequest(req.params));

  app.post("/leave-requests/preview", async (req) => {
    const input = parseInput(leavePreviewInput, req.body);
    const employee = findEmployee(input.employeeId);
    const excludeId = input.excludeRequestId ?? null;
    let allowInactive = new Set<number>();
    // 잔여 기준 = 제출일: 작성 창에서 고른 날, 없으면 새 휴가원은 오늘(저장한 날), 수정 중이면 그 휴가원의 제출일
    let order = { appliedOn: input.appliedOn ?? ctx.today(), id: excludeId };
    // 근무 일정: 새 휴가원은 지금 직원 일정, 수정 중이면 그 휴가원에 저장된 일정
    let schedule = scheduleOf(employee);
    if (excludeId !== null) {
      const existing = getLeaveRequest(db, excludeId);
      if (!existing) throw notFound("휴가원을 찾을 수 없습니다.");
      allowInactive = new Set(existing.items.map((i) => i.leaveTypeId));
      order = { appliedOn: input.appliedOn ?? existing.appliedOn, id: excludeId };
      schedule = scheduleOf(existing);
    }
    return buildPreview(
      db,
      employee.id,
      schedule,
      input.items,
      order,
      allowInactive,
      ctx.today(),
      input.noDeduct ?? false,
      input.itemNos,
    );
  });

  app.post("/leave-requests", async (req, reply) => {
    const input = parseInput(leaveRequestInput, req.body);
    assertOwnLeave(req, input.employeeId);
    const employee = findEmployee(input.employeeId);
    if (!employee.active) throw badRequest("비활성 직원은 휴가원을 작성할 수 없습니다.");
    const schedule = scheduleOf(employee);
    const evaluated = evaluateItems(db, employee.id, input.items, schedule);
    assertItemsValid(evaluated);

    const result = transaction(db, (): LeaveSaveResult => {
      const now = ctx.now();
      const id = execute(
        db,
        `INSERT INTO leave_requests (employee_id, employee_name, department, applied_on, work_days, work_start, work_end,
           reason, emergency_contact, handover_note, no_deduct, status, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'active', ?, ?)`,
        [
          employee.id,
          employee.name,
          employee.department,
          // 제출일: 작성 창에서 고른 날, 없으면 저장한 날
          input.appliedOn ?? ctx.today(),
          JSON.stringify(schedule.workDays),
          schedule.workStart,
          schedule.workEnd,
          input.reason,
          input.emergencyContact,
          input.handoverNote,
          input.noDeduct ? 1 : 0,
          now,
          now,
        ],
      ).lastInsertRowid;
      insertItems(db, id, evaluated);
      const request = getLeaveRequest(db, id)!;
      writeAudit(
        db,
        clientIp(req),
        {
          entity: "leave_request",
          entityId: id,
          employeeId: employee.id,
          action: "create",
          summary: describeRequest(request, "작성"),
          after: request,
        },
        now,
      );
      const order = { appliedOn: request.appliedOn, id };
      return { request, warnings: collectWarnings(db, employee.id, warningItemsOf(evaluated), order, input.noDeduct) };
    });
    return reply.status(201).send(result);
  });

  app.put("/leave-requests/:id", async (req) => {
    const before = findRequest(req.params);
    assertOwnLeave(req, before.employeeId);
    const input = parseInput(leaveRequestInput, req.body);
    const { baseUpdatedAt } = parseInput(editBaseInput, req.body);
    assertEmployeeKept(before);
    if (before.status === "cancelled") throw conflict("취소된 휴가원은 수정할 수 없습니다. 먼저 복구하세요.");
    if (before.items.some((i) => i.leaveTypeDeleted)) {
      throw conflict("영구 삭제된 휴가 종류가 들어 있는 휴가원은 수정할 수 없습니다. (취소·출력은 가능)");
    }
    // 수정 창을 연 뒤 다른 사람이 먼저 고쳤으면 덮어쓰지 않음
    if (baseUpdatedAt !== before.updatedAt) {
      throw conflict("다른 사람이 이 휴가원을 먼저 수정했습니다. 창을 닫고 다시 열어 바뀐 내용을 확인한 뒤 수정하세요.");
    }
    if (input.employeeId !== before.employeeId) {
      throw badRequest("휴가원의 직원은 바꿀 수 없습니다. 새 휴가원을 작성하세요.");
    }
    // 근무 일정은 처음 저장한 값 그대로 (직원의 근무 일정이 바뀌어도 그 전에 낸 휴가원은 그때 일정으로 검사·계산)
    const schedule = scheduleOf(before);
    const evaluated = evaluateItems(
      db,
      before.employeeId,
      input.items,
      schedule,
      new Set(before.items.map((i) => i.leaveTypeId)),
      before.id,
    );
    assertItemsValid(evaluated);
    const appliedOn = input.appliedOn ?? before.appliedOn;

    return transaction(db, (): LeaveSaveResult => {
      const now = ctx.now();
      // 성명·소속·근무 일정은 유지, 제출일은 보냈을 때만 바꿈
      execute(
        db,
        `UPDATE leave_requests SET applied_on = ?, reason = ?,
           emergency_contact = ?, handover_note = ?, no_deduct = ?, updated_at = ? WHERE id = ?`,
        [
          appliedOn,
          input.reason,
          input.emergencyContact,
          input.handoverNote,
          input.noDeduct ? 1 : 0,
          now,
          before.id,
        ],
      );
      execute(db, "DELETE FROM leave_request_items WHERE request_id = ?", [before.id]);
      insertItems(db, before.id, evaluated);
      const request = getLeaveRequest(db, before.id)!;
      writeAudit(
        db,
        clientIp(req),
        {
          entity: "leave_request",
          entityId: before.id,
          employeeId: before.employeeId,
          action: "update",
          summary:
            appliedOn === before.appliedOn
              ? describeRequest(request, "수정")
              : `${describeRequest(request, "수정")}, 제출일 ${formatDotDate(before.appliedOn)} → ${formatDotDate(appliedOn)}`,
          before,
          after: request,
        },
        now,
      );
      return {
        request,
        warnings: collectWarnings(
          db,
          before.employeeId,
          warningItemsOf(evaluated),
          { appliedOn, id: before.id },
          input.noDeduct,
        ),
      };
    });
  });

  app.post("/leave-requests/:id/cancel", async (req) => {
    const before = findRequest(req.params);
    assertOwnLeave(req, before.employeeId);
    assertEmployeeKept(before);
    if (before.status === "cancelled") throw conflict("이미 취소된 휴가원입니다.");
    return transaction(db, (): LeaveSaveResult => {
      const now = ctx.now();
      execute(db, "UPDATE leave_requests SET status = 'cancelled', cancelled_at = ?, updated_at = ? WHERE id = ?", [
        now,
        now,
        before.id,
      ]);
      const request = getLeaveRequest(db, before.id)!;
      writeAudit(
        db,
        clientIp(req),
        {
          entity: "leave_request",
          entityId: before.id,
          employeeId: before.employeeId,
          action: "cancel",
          summary: describeRequest(request, "취소"),
          before,
          after: request,
        },
        now,
      );
      return { request, warnings: [] };
    });
  });

  // 복구: 신청 상태로 돌리고 저장된 근무 일정 + 현재 공휴일·휴무일로 사용 시간 재계산.
  // 그사이 같은 기간에 다른 휴가를 신청했으면 복구하지 않음 (겹친 시간이 두 번 차감되지 않게)
  app.post("/leave-requests/:id/restore", async (req) => {
    const before = findRequest(req.params);
    assertOwnLeave(req, before.employeeId);
    assertEmployeeKept(before);
    if (before.status === "active") throw conflict("취소되지 않은 휴가원입니다.");
    const clash = overlappingLeaves(db, before.employeeId, before.items, before.id)[0];
    if (clash) throw conflict(`${overlapMessage(clash)} 그 휴가를 취소하거나 고친 뒤 복구하세요.`);
    const schedule = scheduleOf(before);
    return transaction(db, (): LeaveSaveResult => {
      const now = ctx.now();
      const zeroWarnings: Warning[] = [];
      const items = before.items.map((item, idx) => {
        const usage = itemUsage(db, item.startAt, item.endAt, schedule, item.manualMinutes);
        execute(db, "UPDATE leave_request_items SET minutes = ?, minutes_by_year = ?, minutes_by_date = ? WHERE id = ?", [
          usage.minutes,
          JSON.stringify(usage.byYear),
          byDateJson(usage.byDate),
          item.id,
        ]);
        // 직접 0으로 입력한 항목은 일부러 0이므로 알리지 않음
        if (usage.minutes === 0 && item.manualMinutes === null) {
          zeroWarnings.push({
            code: "zero_minutes",
            message: `${idx + 1}번째 항목(${item.leaveTypeName} ${formatPeriod(item.startAt, item.endAt)})은 사용 시간이 0입니다. 공휴일·휴무일을 확인하세요.`,
          });
        }
        return { leaveTypeId: item.leaveTypeId, minutesByYear: usage.byYear, byDate: usage.byDate };
      });
      execute(db, "UPDATE leave_requests SET status = 'active', cancelled_at = NULL, updated_at = ? WHERE id = ?", [
        now,
        before.id,
      ]);
      const request = getLeaveRequest(db, before.id)!;
      writeAudit(
        db,
        clientIp(req),
        {
          entity: "leave_request",
          entityId: before.id,
          employeeId: before.employeeId,
          action: "restore",
          summary: describeRequest(request, "복구"),
          before,
          after: request,
        },
        now,
      );
      // 경고 문구의 1일 = 휴가원에 저장된 근무시간 (화면·출력과 같게)
      const warnings = collectWarnings(
        db,
        before.employeeId,
        items.filter((i) => Object.keys(i.minutesByYear).length > 0),
        { appliedOn: before.appliedOn, id: before.id },
        before.noDeduct,
        dayMinutesOf(schedule),
      );
      return { request, warnings: [...warnings, ...zeroWarnings] };
    });
  });

  // 제출일만 수정 (항목·근무 일정·사용 시간은 그대로). 잔여 기준일·낸 순서가 바뀌므로 출력했으면 다시 출력 필요
  app.put("/leave-requests/:id/applied-on", async (req) => {
    const before = findRequest(req.params);
    assertOwnLeave(req, before.employeeId);
    const { appliedOn } = parseInput(leaveAppliedOnInput, req.body);
    const { baseUpdatedAt } = parseInput(editBaseInput, req.body);
    // 영구 삭제된 직원의 휴가원도 제출일만은 고칠 수 있음 (기존 휴가원의 제출일을 손으로 바로잡을 수 있게)
    if (baseUpdatedAt !== before.updatedAt) {
      throw conflict("다른 사람이 이 휴가원을 먼저 수정했습니다. 창을 닫고 다시 열어 바뀐 내용을 확인한 뒤 수정하세요.");
    }
    if (appliedOn === before.appliedOn) return { request: before, warnings: [] } satisfies LeaveSaveResult;
    return transaction(db, (): LeaveSaveResult => {
      const now = ctx.now();
      execute(db, "UPDATE leave_requests SET applied_on = ?, updated_at = ? WHERE id = ?", [appliedOn, now, before.id]);
      const request = getLeaveRequest(db, before.id)!;
      writeAudit(
        db,
        clientIp(req),
        {
          entity: "leave_request",
          entityId: before.id,
          employeeId: before.employeeId,
          action: "update",
          summary: `${describeRequest(request, "제출일 수정")} ${formatDotDate(before.appliedOn)} → ${formatDotDate(appliedOn)}`,
          before,
          after: request,
        },
        now,
      );
      return { request, warnings: savedRequestWarnings(db, request) };
    });
  });

  // 영구 삭제: 취소된 휴가원 (영구 삭제된 직원의 휴가원은 상태와 관계없이). 지우기 직전 백업
  app.post("/leave-requests/:id/delete", async (req, reply) => {
    await deleteLeaveRequest(ctx, clientIp(req), parseId(req.params));
    return reply.status(204).send();
  });

  const printable = (params: unknown): LeaveRequest => {
    const r = findRequest(params);
    if (r.status === "cancelled") throw conflict("취소된 휴가원은 출력할 수 없습니다. 먼저 복구하세요.");
    return r;
  };

  const printData = (r: LeaveRequest): LeavePrintData => ({
    ...buildPrintData(db, r, ctx.today()),
    footerImage: getFooterImage(db),
  });

  // 출력 미리보기 (기록 안 함)
  app.get("/leave-requests/:id/print-data", async (req) => printData(printable(req.params)));

  // 출력: 출력 기록 + 양식의 숫자 저장(출력 뒤 바뀌면 알리려고) + 변경 이력
  app.post("/leave-requests/:id/print", async (req) => {
    const r = printable(req.params);
    return transaction(db, () => {
      const now = ctx.now();
      recordPrint(db, "leave", r.id, now);
      savePrintFigures(db, buildPrintData(db, getLeaveRequest(db, r.id)!, ctx.today()));
      writeAudit(
        db,
        clientIp(req),
        {
          entity: "leave_request",
          entityId: r.id,
          employeeId: r.employeeId,
          action: "print",
          summary: describeRequest(r, "출력"),
        },
        now,
      );
      return printData(getLeaveRequest(db, r.id)!);
    });
  });

  // 알림 삭제. 출력한 뒤 바뀜(결재받은 종이를 고친 뒤)은 지금 숫자를 종이의 숫자로 저장해, 그 뒤에 또 바뀌면 다시 알림.
  // 출력 안 함(출력할 필요가 없는 휴가원)은 견줄 종이가 없으므로 삭제한 일시만 남김.
  // 영구 삭제된 직원의 휴가원도 제출일을 고치면 알림이 생기므로 삭제할 수 있음
  app.post("/leave-requests/:id/clear-notice", async (req): Promise<LeaveRequest> => {
    const before = findRequest(req.params);
    assertOwnLeave(req, before.employeeId);
    const { baseUpdatedAt } = parseInput(editBaseInput, req.body);
    if (baseUpdatedAt !== before.updatedAt) {
      throw conflict("다른 사람이 이 휴가원을 먼저 수정했습니다. 창을 닫고 다시 열어 바뀐 내용을 확인하세요.");
    }
    const notice = needsPrint(before)
      ? "출력 안 함"
      : needsReprint(before)
        ? "출력 후 수정됨"
        : before.printChanged
          ? "출력 후 휴가현황 바뀜"
          : null;
    if (notice === null) return before;
    return transaction(db, () => {
      const now = ctx.now();
      saveNoticeCleared(req, before, notice, now);
      if (before.lastPrintedAt !== null) savePrintFigures(db, buildPrintData(db, before, ctx.today()), meOf(req).id);
      return getLeaveRequest(db, before.id)!;
    });
  });

  // '출력 안 함' 알림 한 번에 삭제 (알림 목록). 그사이 출력·수정·취소한 휴가원은 건너뜀
  app.post("/leave-requests/clear-unprinted", async (req): Promise<{ cleared: number }> => {
    const seen = new Map(parseInput(clearUnprintedInput, req.body).docs.map((d) => [d.id, d.baseUpdatedAt]));
    const requests = getLeaveRequests(db, [...seen.keys()]);
    for (const r of requests) assertOwnLeave(req, r.employeeId);
    const targets = requests.filter((r) => needsPrint(r) && r.updatedAt === seen.get(r.id));
    transaction(db, () => {
      const now = ctx.now();
      for (const r of targets) saveNoticeCleared(req, r, "출력 안 함", now);
    });
    return { cleared: targets.length };
  });
}
