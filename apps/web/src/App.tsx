import { Suspense, lazy, type ComponentType } from "react";
import { Navigate, Route, Routes } from "react-router";
import { AuthGate } from "./components/auth/AuthPages.tsx";
import { AdminLayout, AppLayout } from "./layout/AppLayout.tsx";
import { CalendarPage } from "./pages/CalendarPage.tsx";
import { LeaveListPage } from "./pages/LeaveListPage.tsx";
import { BalancesPage } from "./pages/BalancesPage.tsx";
import { EmptyState, Spinner } from "./components/ui/index.tsx";

/** 자주 쓰지 않는 화면(관리·출력·시간외근무)은 처음 열 때 불러옴 → 첫 화면(달력)을 빨리 띄움 */
function lazyPage<M, K extends keyof M>(load: () => Promise<M>, name: K) {
  return lazy(async () => ({ default: (await load())[name] as ComponentType }));
}

const AuditLogPage = lazyPage(() => import("./pages/admin/AuditLogPage.tsx"), "AuditLogPage");
const EmployeesPage = lazyPage(() => import("./pages/admin/EmployeesPage.tsx"), "EmployeesPage");
const GrantsPage = lazyPage(() => import("./pages/admin/GrantsPage.tsx"), "GrantsPage");
const HolidaysPage = lazyPage(() => import("./pages/admin/HolidaysPage.tsx"), "HolidaysPage");
const LeaveTypesPage = lazyPage(() => import("./pages/admin/LeaveTypesPage.tsx"), "LeaveTypesPage");
const MembersPage = lazyPage(() => import("./pages/admin/MembersPage.tsx"), "MembersPage");
const OpeningBalancesPage = lazyPage(() => import("./pages/admin/OpeningBalancesPage.tsx"), "OpeningBalancesPage");
const SettingsPage = lazyPage(() => import("./pages/admin/SettingsPage.tsx"), "SettingsPage");
const SystemPage = lazyPage(() => import("./pages/admin/SystemPage.tsx"), "SystemPage");
const UsagePage = lazyPage(() => import("./pages/admin/UsagePage.tsx"), "UsagePage");
const EmployeeLedgerPage = lazyPage(() => import("./pages/EmployeeLedgerPage.tsx"), "EmployeeLedgerPage");
const OvertimePage = lazyPage(() => import("./pages/overtime/OvertimePage.tsx"), "OvertimePage");
const LeavePrintPage = lazyPage(() => import("./pages/print/LeavePrintPage.tsx"), "LeavePrintPage");
const OvertimePrintPage = lazyPage(() => import("./pages/print/OvertimePrintPage.tsx"), "OvertimePrintPage");

/** 불러오는 동안 메뉴는 그대로 두고 그 자리에만 표시 */
function Lazy({ page: Page }: { page: ComponentType }) {
  return (
    <Suspense fallback={<Spinner />}>
      <Page />
    </Suspense>
  );
}

export function App() {
  return (
    // 로그인해야 모든 화면(출력 화면 포함)이 보임
    <AuthGate>
      <Routes>
        {/* 출력 화면은 메뉴 없이 A4 양식만 */}
        <Route path="/print/leave/:id" element={<Lazy page={LeavePrintPage} />} />
        <Route path="/print/overtime/:id" element={<Lazy page={OvertimePrintPage} />} />

        <Route element={<AppLayout />}>
          <Route index element={<Navigate to="/calendar" replace />} />
          <Route path="/calendar" element={<CalendarPage />} />
          <Route path="/leave-requests" element={<LeaveListPage />} />
          <Route path="/balances" element={<BalancesPage />} />
          <Route path="/balances/:employeeId" element={<Lazy page={EmployeeLedgerPage} />} />
          <Route path="/overtime" element={<Lazy page={OvertimePage} />} />
          <Route path="/admin" element={<AdminLayout />}>
            <Route index element={<Navigate to="/admin/employees" replace />} />
            <Route path="employees" element={<Lazy page={EmployeesPage} />} />
            <Route path="leave-types" element={<Lazy page={LeaveTypesPage} />} />
            <Route path="grants" element={<Lazy page={GrantsPage} />} />
            <Route path="opening-balances" element={<Lazy page={OpeningBalancesPage} />} />
            <Route path="holidays" element={<Lazy page={HolidaysPage} />} />
            <Route path="settings" element={<Lazy page={SettingsPage} />} />
            <Route path="usage" element={<Lazy page={UsagePage} />} />
            <Route path="audit-logs" element={<Lazy page={AuditLogPage} />} />
            <Route path="members" element={<Lazy page={MembersPage} />} />
            <Route path="system" element={<Lazy page={SystemPage} />} />
          </Route>
          <Route
            path="*"
            element={
              <div className="page">
                <EmptyState title="페이지를 찾을 수 없습니다." />
              </div>
            }
          />
        </Route>
      </Routes>
    </AuthGate>
  );
}
