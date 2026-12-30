import { useCallback, useRef, useState } from "react";
import { Link, NavLink, Outlet } from "react-router";
import { AccountModal } from "../components/auth/AuthPages.tsx";
import { NoticeButton, NoticePanel } from "../components/notices/NoticePanel.tsx";
import { Button, EmptyState } from "../components/ui/index.tsx";
import { useLogout, useMe } from "../lib/auth.tsx";
import { useScrollReveal } from "../lib/reveal.ts";
import "./layout.css";

export function AppLayout() {
  const me = useMe();
  const logout = useLogout();
  const [editingAccount, setEditingAccount] = useState(false);
  const [noticesOpen, setNoticesOpen] = useState(false);
  const closeNotices = useCallback(() => setNoticesOpen(false), []);
  const mainRef = useRef<HTMLElement>(null);
  useScrollReveal(mainRef);
  return (
    <div className="app">
      <header className="topbar">
        <Link to="/calendar" className="brand" aria-label="휴가원 관리">
          <span className="brand-mark" aria-hidden />
          <span className="brand-name">휴가원 관리</span>
        </Link>
        <nav className="topbar-nav">
          <NavLink to="/calendar" className="nav-link">
            달력
          </NavLink>
          <NavLink to="/leave-requests" className="nav-link">
            휴가원 목록
          </NavLink>
          <NavLink to="/balances" className="nav-link">
            잔여 현황
          </NavLink>
          <NavLink to="/overtime" className="nav-link">
            시간외근무
          </NavLink>
          {me.isAdmin && (
            <NavLink to="/admin" className="nav-link">
              관리
            </NavLink>
          )}
        </nav>
        <div className="topbar-user">
          <NoticeButton open={noticesOpen} onToggle={() => setNoticesOpen((v) => !v)} />
          <span className="topbar-name">{me.name}</span>
          <Button variant="ghost" size="sm" onClick={() => setEditingAccount(true)}>
            계정 설정
          </Button>
          <Button variant="ghost" size="sm" onClick={() => void logout()}>
            로그아웃
          </Button>
        </div>
      </header>
      {noticesOpen && <NoticePanel onClose={closeNotices} />}
      {editingAccount && <AccountModal onClose={() => setEditingAccount(false)} />}
      <main className="app-main" ref={mainRef}>
        <Outlet />
      </main>
    </div>
  );
}

const ADMIN_MENU: { group: string; items: { to: string; label: string }[] }[] = [
  {
    group: "기준 정보",
    items: [
      { to: "/admin/employees", label: "직원" },
      { to: "/admin/leave-types", label: "휴가 종류" },
      { to: "/admin/grants", label: "부여 내역" },
      { to: "/admin/opening-balances", label: "기존 잔여량" },
      { to: "/admin/holidays", label: "공휴일·휴무일" },
      { to: "/admin/settings", label: "설정" },
    ],
  },
  {
    group: "조회",
    items: [
      { to: "/admin/usage", label: "사용 현황" },
      { to: "/admin/audit-logs", label: "변경 이력" },
    ],
  },
  {
    group: "시스템",
    items: [
      { to: "/admin/members", label: "회원" },
      { to: "/admin/system", label: "백업·업데이트" },
    ],
  },
];

export function AdminLayout() {
  const me = useMe();
  if (!me.isAdmin) {
    return (
      <div className="page">
        <EmptyState title="관리자만 볼 수 있습니다." />
      </div>
    );
  }
  return (
    <div className="admin">
      <nav className="admin-nav" aria-label="관리 메뉴">
        {ADMIN_MENU.map((g) => (
          <div key={g.group} style={{ display: "contents" }}>
            <div className="admin-nav-group">{g.group}</div>
            {g.items.map((i) => (
              <NavLink key={i.to} to={i.to} className="nav-link">
                {i.label}
              </NavLink>
            ))}
          </div>
        ))}
      </nav>
      <div className="admin-content">
        <div className="page">
          <Outlet />
        </div>
      </div>
    </div>
  );
}
