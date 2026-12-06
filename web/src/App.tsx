import { Suspense, lazy, useEffect, useState } from "react";
import CommandCenter from "./views/CommandCenter";
import AuthView from "./views/Auth";
import { Icon, IconName } from "./components/Icon";
import { CurrentUser, fetchMe, setToken, setAsUser, api } from "./api";
import { invalidateCache } from "./cache";

const ExercisesView = lazy(() => import("./views/Exercises"));
const DataView = lazy(() => import("./views/Data"));
const AIPlanView = lazy(() => import("./views/AIPlan"));
const PlansView = lazy(() => import("./views/Plans"));
const SmcBindView = lazy(() => import("./views/SmcBind"));
const MeView = lazy(() => import("./views/Me"));
const AdminView = lazy(() => import("./views/Admin"));
const InviteView = lazy(() => import("./views/Invite"));

type Tab = "home" | "ai" | "plans" | "lib" | "data" | "me";

const NAV: { key: Tab; icon: IconName; label: string }[] = [
  { key: "home", icon: "flame", label: "战况" },
  { key: "ai", icon: "bolt", label: "生成" },
  { key: "plans", icon: "cal", label: "计划" },
  { key: "lib", icon: "grid", label: "动作库" },
  { key: "data", icon: "chart", label: "数据" },
  { key: "me", icon: "user", label: "我的" },
];

export default function App() {
  const [me, setMe] = useState<{ user: CurrentUser; smc_bound: boolean; last_sync: any } | null>(null);
  const [meLoading, setMeLoading] = useState(true);
  const [users, setUsers] = useState<any[]>([]);

  const [route, setRoute] = useState<string>(() => location.hash.slice(1) || "home");
  useEffect(() => {
    const onHash = () => setRoute(location.hash.slice(1) || "home");
    window.addEventListener("hashchange", onHash);
    return () => window.removeEventListener("hashchange", onHash);
  }, []);

  const reloadMe = async () => {
    setMeLoading(true);
    const m = await fetchMe();
    setMe(m);
    setMeLoading(false);
  };
  useEffect(() => { reloadMe(); }, []);

  const isAdminRoute = route.startsWith("admin");
  const firstRouteSeg = route.split("/")[0];
  const activeTab = (NAV.some((n) => n.key === firstRouteSeg) ? firstRouteSeg : "home") as Tab;

  useEffect(() => {
    if (me?.user.role === "admin" && users.length === 0 && (isAdminRoute || activeTab === "me")) {
      api<{ users: any[] }>("/api/admin/users").then((d) => setUsers(d.users)).catch(() => {});
    }
  }, [me?.user.role, isAdminRoute, activeTab, users.length]);

  const logout = async () => {
    try { await api("/api/auth/logout", { method: "POST" }); } catch {}
    invalidateCache();
    setUsers([]);
    setToken(null); setAsUser(null); setMe(null); location.hash = "";
  };

  if (meLoading) {
    return <div className="main"><div className="loading">加载中…</div></div>;
  }
  if (!me) return <AuthView onLoggedIn={reloadMe} />;

  // 未绑定超猩 → 引导页
  if (!me.smc_bound && me.last_sync == null) {
    return (
      <Suspense fallback={<div className="main"><div className="loading">加载中…</div></div>}>
        <SmcBindView
          user={me.user}
          onBound={reloadMe}
          onLogout={logout}
        />
      </Suspense>
    );
  }

  // /admin
  if (route.startsWith("admin") && me.user.role === "admin") {
    return (
      <Suspense fallback={<div className="main"><div className="loading">加载中…</div></div>}>
        <AdminView
          me={me.user}
          users={users}
          onLogout={logout}
          onReload={() => api<{ users: any[] }>("/api/admin/users").then((d) => setUsers(d.users)).catch(() => {})}
        />
      </Suspense>
    );
  }

  // /invite - 邀请页
  if (route.startsWith("invite")) {
    return (
      <div className="app-root">
        <div style={{ flex: 1, minWidth: 0 }}>
          <header className="topbar">
            <div className="brand"><span className="dot" />GYM<span style={{ color: "var(--text-3)" }}>LOG</span></div>
            <button className="avatar" onClick={() => (location.hash = "me")}>{(me.user.display_name || me.user.email || "?").charAt(0).toUpperCase()}</button>
          </header>
          <main className="main">
            <div className="page">
              <Suspense fallback={<div className="loading">加载中…</div>}>
                <InviteView onBack={() => (location.hash = "me")} />
              </Suspense>
            </div>
          </main>
        </div>
      </div>
    );
  }

  // 主 tab
  const tabKey = ((): Tab => {
    const first = route.split("/")[0];
    return (NAV.some((n) => n.key === first) ? first : "home") as Tab;
  })();
  const dataPane = route.startsWith("data/") ? route.slice(5) : "stats";
  const aiPart = route.startsWith("ai/") ? decodeURIComponent(route.slice(3)) : undefined;

  const switchTo = (t: Tab) => { location.hash = t; };

  const initials = (me.user.display_name || me.user.email || "?").charAt(0).toUpperCase();

  return (
    <div className="app-root">
      {/* 桌面侧栏 */}
      <aside className="sidebar">
        <div className="side-brand">
          <span className="dot" />GYM LOG
        </div>
        {NAV.map((n) => (
          <button key={n.key} className={`side-item ${tabKey === n.key ? "on" : ""}`} onClick={() => switchTo(n.key)}>
            <Icon name={n.icon} />
            {n.key === "home" ? "战况室" : n.key === "ai" ? "生成训练" : n.key === "plans" ? "我的计划" : n.key === "lib" ? "动作库" : n.key === "data" ? "数据中心" : "账号"}
          </button>
        ))}
        {me.user.role === "admin" && (
          <button className={`side-item ${route.startsWith("admin") ? "on" : ""}`} onClick={() => (location.hash = "admin")}>
            <Icon name="shield" />管理后台
          </button>
        )}
        <div className="side-foot">
          Hi, {me.user.display_name || me.user.email}<br />
          {me.user.role === "admin" && <span style={{ color: "var(--accent)" }}>ADMIN</span>}
        </div>
      </aside>

      <div style={{ flex: 1, minWidth: 0 }}>
        <header className="topbar">
          <div className="brand">
            <span className="dot" />GYM<span style={{ color: "var(--text-3)" }}>LOG</span>
          </div>
          <button className="avatar" onClick={() => switchTo("me")}>{initials}</button>
        </header>

        <main className="main">
          <div className="page" key={tabKey + dataPane}>
            <Suspense fallback={<div className="loading">加载中…</div>}>
              {tabKey === "home" && <CommandCenter />}
              {tabKey === "ai" && <AIPlanView initialPart={aiPart} />}
              {tabKey === "plans" && <PlansView />}
              {tabKey === "lib" && <ExercisesView />}
              {tabKey === "data" && <DataView pane={dataPane} onSwitchPane={(p) => (location.hash = `data/${p}`)} />}
              {tabKey === "me" && (
                <MeView
                  me={me.user}
                  users={users}
                  onLogout={logout}
                  onOpenAdmin={() => (location.hash = "admin")}
                />
              )}
            </Suspense>
          </div>
        </main>
      </div>

      {/* 移动端底部导航 */}
      <nav className="tabbar">
        {NAV.map((n) => (
          <button key={n.key} className={tabKey === n.key ? "on" : ""} onClick={() => switchTo(n.key)}>
            <Icon name={n.icon} />
            {n.label}
          </button>
        ))}
      </nav>
    </div>
  );
}
