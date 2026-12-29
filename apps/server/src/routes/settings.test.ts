import { FOOTER_IMAGE_MAX_BYTES, type FooterImage, type LeavePrintData, type OvertimePrintData } from "@leave-flow/shared";
import { describe, expect, it } from "vitest";
import { queryAll } from "../db/index.ts";
import { createTestApp, insertEmployee, insertLeaveType, insertMember, loginCookie, type TestApp } from "../testing.ts";

describe("설정 API", () => {
  it("근무 시작·종료 기본값 중 하나라도 없으면 400, 기본값·변경 이력 그대로", async () => {
    const { app, db } = await createTestApp();
    for (const payload of [{}, { defaultWorkStart: "10:00" }, { defaultWorkEnd: "19:00" }]) {
      const res = await app.inject({ method: "PUT", url: "/api/settings", payload });
      expect(res.statusCode, JSON.stringify(payload)).toBe(400);
    }
    expect((await app.inject({ method: "GET", url: "/api/settings" })).json()).toEqual({
      defaultWorkStart: "09:00",
      defaultWorkEnd: "18:00",
    });
    expect(queryAll(db, "SELECT * FROM audit_logs WHERE entity = 'settings'")).toEqual([]);
  });

  it("저장 + 변경 이력", async () => {
    const { app, db } = await createTestApp();
    const res = await app.inject({
      method: "PUT",
      url: "/api/settings",
      payload: { defaultWorkStart: "10:00", defaultWorkEnd: "19:00" },
    });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ defaultWorkStart: "10:00", defaultWorkEnd: "19:00" });
    expect(queryAll(db, "SELECT summary FROM audit_logs WHERE entity = 'settings'")).toEqual([
      { summary: "설정 변경: 근무시간 기본값 10:00~19:00" },
    ]);
  });
});

describe("푸터 이미지", () => {
  const url = "/api/settings/footer-image";
  const PNG = `data:image/png;base64,${Buffer.from("png").toString("base64")}`;
  /** 정하지 않았을 때: 원본 양식의 로고 크기·위치 */
  const DEFAULT: FooterImage = { image: null, heightMm: 11, align: "right" };
  const put = (t: TestApp, patch: object) =>
    t.app.inject({ method: "PUT", url, payload: { ...DEFAULT, ...patch } });
  const saved = async (t: TestApp) => (await t.app.inject({ url })).json<FooterImage>();

  it("저장한 이미지·크기·위치가 휴가원·시간외근무 출력 데이터에 들어가고, null 이면 기본 이미지로", async () => {
    const t = await createTestApp();
    const employeeId = insertEmployee(t.db);
    const leaveTypeId = insertLeaveType(t.db);
    const leave = await t.app.inject({
      method: "POST",
      url: "/api/leave-requests",
      payload: {
        employeeId,
        reason: "개인 사정",
        emergencyContact: "010-0000-0000",
        handoverNote: "",
        items: [{ leaveTypeId, startAt: "2026-10-20T10:00", endAt: "2026-10-20T19:00" }],
      },
    });
    expect(leave.statusCode, leave.body).toBe(201);
    const leaveUrl = `/api/leave-requests/${leave.json<{ request: { id: number } }>().request.id}`;
    const overtime = await t.app.inject({
      method: "POST",
      url: "/api/overtime",
      payload: {
        kind: "general",
        workStartAt: "2026-10-17T10:00",
        workEndAt: "2026-10-17T12:00",
        cumulativeNote: "",
        category: "special_work",
        categoryOther: "",
        workDetails: "행사 준비",
        targets: [{ employeeId, leaveTypeId, minutes: 120 }],
      },
    });
    expect(overtime.statusCode, overtime.body).toBe(201);
    const overtimeUrl = `/api/overtime/${overtime.json<{ id: number }>().id}`;
    const printed = async () => [
      (await t.app.inject({ url: `${leaveUrl}/print-data` })).json<LeavePrintData>().footerImage,
      (await t.app.inject({ method: "POST", url: `${leaveUrl}/print`, payload: {} })).json<LeavePrintData>().footerImage,
      (await t.app.inject({ url: `${overtimeUrl}/print-data` })).json<OvertimePrintData>().footerImage,
      (await t.app.inject({ method: "POST", url: `${overtimeUrl}/print`, payload: {} })).json<OvertimePrintData>().footerImage,
    ];

    expect(await saved(t)).toEqual(DEFAULT);
    expect(await printed()).toEqual([DEFAULT, DEFAULT, DEFAULT, DEFAULT]);

    const custom: FooterImage = { image: PNG, heightMm: 20, align: "center" };
    expect((await put(t, custom)).json()).toEqual(custom);
    expect(await saved(t)).toEqual(custom);
    expect(await printed()).toEqual([custom, custom, custom, custom]);

    // 기본 이미지도 크기·위치를 따로 정할 수 있음
    const logo: FooterImage = { image: null, heightMm: 15, align: "left" };
    expect((await put(t, logo)).json()).toEqual(logo);
    expect(await printed()).toEqual([logo, logo, logo, logo]);

    // 이미지 내용은 변경 이력에 남기지 않음
    expect(
      queryAll<{ summary: string; before_json: string; after_json: string }>(
        t.db,
        "SELECT summary, before_json, after_json FROM audit_logs WHERE entity = 'settings' ORDER BY id",
      ).map((r) => [r.summary, JSON.parse(r.before_json), JSON.parse(r.after_json)]),
    ).toEqual([
      [
        "설정 변경: 푸터 이미지 (지정한 이미지, 높이 20mm, 가운데)",
        { image: "기본 이미지", heightMm: 11, align: "right" },
        { image: "지정한 이미지", heightMm: 20, align: "center" },
      ],
      [
        "설정 변경: 푸터 이미지 (기본 이미지, 높이 15mm, 왼쪽)",
        { image: "지정한 이미지", heightMm: 20, align: "center" },
        { image: "기본 이미지", heightMm: 15, align: "left" },
      ],
    ]);
  });

  it("이미지는 PNG·JPG 1MB, 높이는 5~40mm 정수, 위치는 셋 중 하나. 아니면 400 이고 저장된 값 그대로", async () => {
    const t = await createTestApp();
    const jpegOf = (bytes: number) => `data:image/jpeg;base64,${Buffer.alloc(bytes, 7).toString("base64")}`;
    const max = jpegOf(FOOTER_IMAGE_MAX_BYTES);
    expect((await put(t, { heightMm: 5 })).statusCode).toBe(200);
    expect((await put(t, { image: max, heightMm: 40 })).statusCode).toBe(200);
    for (const [patch, message] of [
      [{ image: jpegOf(FOOTER_IMAGE_MAX_BYTES + 3) }, "1MB 이하"],
      [{ image: "data:image/svg+xml;base64,PHN2Zz4=" }, "PNG·JPG"],
      [{ image: "https://example.com/logo.png" }, "PNG·JPG"],
      [{ image: "" }, "PNG·JPG"],
      [{ image: undefined }, "고르세요"],
      [{ heightMm: 4 }, "5~40mm"],
      [{ heightMm: 41 }, "5~40mm"],
      [{ heightMm: 10.5 }, "5~40mm"],
      [{ heightMm: "" }, "5~40mm"],
      [{ heightMm: undefined }, "5~40mm"],
      [{ align: "top" }, "위치"],
      [{ align: undefined }, "위치"],
    ] as const) {
      const res = await put(t, patch);
      expect(res.statusCode, message).toBe(400);
      expect(res.json<{ error: string }>().error).toContain(message);
    }
    const after = await saved(t);
    expect([after.image === max, after.heightMm, after.align]).toEqual([true, 40, "right"]);
  });

  it("일반 계정은 바꿀 수 없음", async () => {
    const t = await createTestApp();
    const cookie = loginCookie(t.db, insertMember(t.db, { loginId: "hong", employeeId: insertEmployee(t.db) }));
    const res = await t.app.inject({ method: "PUT", url, payload: { ...DEFAULT, image: PNG }, headers: { cookie } });
    expect(res.statusCode).toBe(403);
    expect(await saved(t)).toEqual(DEFAULT);
  });
});
