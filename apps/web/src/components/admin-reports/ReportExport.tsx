import type { ReactNode } from "react";
import type { LeaveType, UsageReport } from "@leave-flow/shared";
import { useDepartments } from "../../lib/queries.ts";
import { Button } from "../ui/index.tsx";
import "./admin-reports.css";

/**
 * 이 화면이 열려 있을 때만 적용되는 인쇄 규칙: A4 가로, 메뉴·도구줄 숨김, 표 전체가 나오게 스크롤·고정 칸 해제.
 * 휴가원 양식의 A4 세로 @page 보다 뒤에 있어 이 화면에서는 가로가 이김
 */
const PRINT_CSS = `
@page { size: A4 landscape; margin: 10mm; }
.report-print-header { display: none; }
@media print {
  html, body, #root, .app { height: auto !important; background: #fff; }
  .app-main { overflow: visible !important; }
  .topbar, .admin-nav, .page-header, .no-print, .toast-stack { display: none !important; }
  .admin { display: block; }
  .page { max-width: none; padding: 0; }
  .table-wrap { overflow: visible !important; border: none; }
  .table th, .table td { position: static !important; }
  .report-print-header { display: block; margin-bottom: 8px; color: #000; }
  .report-print-header h1 { margin: 0; font-size: 15pt; }
  .report-print-header p { margin: 2px 0 0; font-size: 9pt; }
}
`;

/** 잔여 현황·사용 현황의 [인쇄]. disabled: 불러오는 중·빈 표 */
export function ReportActions({ disabled }: { disabled: boolean }) {
  return (
    <>
      <style>{PRINT_CSS}</style>
      <Button onClick={() => window.print()} disabled={disabled}>
        인쇄
      </Button>
    </>
  );
}

export type UsageRow = UsageReport["rows"][number];

/**
 * 잔여 현황·사용 현황: 소속마다 표 하나 (소속 순서대로, 목록에 없는 소속·소속 없음은 뒤에).
 * types = 그 표 직원들에게 있는 종류만 (적용 대상이거나 기록이 있는 종류, leaveTypes 순서)
 */
export function useDepartmentGroups(rows: UsageRow[], leaveTypes: LeaveType[]) {
  const departments = useDepartments();
  const order = new Map((departments.data ?? []).map((d, i) => [d.name, i]));
  const orderOf = (department: string) => order.get(department) ?? order.size;
  const groups: { department: string; rows: UsageRow[]; types: LeaveType[] }[] = [];
  for (const r of rows) {
    const group = groups.find((g) => g.department === r.employee.department);
    if (group) group.rows.push(r);
    else groups.push({ department: r.employee.department, rows: [r], types: [] });
  }
  for (const g of groups) {
    const ids = new Set(g.rows.flatMap((r) => r.balances.map((b) => b.leaveTypeId)));
    g.types = leaveTypes.filter((t) => ids.has(t.id));
  }
  return groups.sort((a, b) => orderOf(a.department) - orderOf(b.department));
}

/** 소속 하나: 소속 이름 + 그 표 */
export function ReportGroup({ department, children }: { department: string; children: ReactNode }) {
  return (
    <section className="report-group">
      <h2 className="section-title">{department || "소속 없음"}</h2>
      {children}
    </section>
  );
}

/** 인쇄할 때만 보이는 제목 (화면의 머리글 대신) */
export function ReportPrintHeader({ title, subtitle }: { title: string; subtitle: string }) {
  return (
    <div className="report-print-header">
      <h1>{title}</h1>
      {subtitle && <p>{subtitle}</p>}
    </div>
  );
}
