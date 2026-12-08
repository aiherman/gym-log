import { useState } from "react";
import { CurrentUser, setAsUser, getAsUser } from "../api";
import { invalidateCache } from "../cache";
import { Icon } from "../components/Icon";
import { TrainingProfileView } from "./TrainingProfile";

interface Props {
  me: CurrentUser;
  users: any[];
  onLogout: () => void;
  onOpenAdmin: () => void;
}

/** 「我的」页 = 用户信息 + admin 视角切换 + 科学训练档案/恢复 + 通用入口 + 登出 */
export default function MeView({ me, users, onLogout, onOpenAdmin }: Props) {
  const [profileTab, setProfileTab] = useState<"profile" | "recovery" | null>(null);
  const currentAsUser = getAsUser();
  const isAdmin = me.role === "admin";
  const otherUsers = users.filter((u) => u.id !== me.id);

  if (profileTab) {
    return (
      <TrainingProfileView
        initialTab={profileTab}
        onBack={() => setProfileTab(null)}
      />
    );
  }

  const switchTo = (id: string | null) => {
    invalidateCache();
    setAsUser(id);
    location.reload();
  };

  const initials = (me.display_name || me.email || "?").charAt(0).toUpperCase();

  return (
    <>
      <div className="sync-card" style={{ marginTop: 22, display: "flex", alignItems: "center", gap: 14 }}>
        <div className="avatar" style={{ width: 52, height: 52, fontSize: 17 }}>{initials}</div>
        <div style={{ flex: 1, minWidth: 0 }}>
          <b style={{ fontSize: 16 }}>{me.display_name || me.email.split("@")[0]}</b>
          <div style={{ fontSize: 12.5, color: "var(--text-3)" }} className="num">{me.email}</div>
        </div>
        {isAdmin && <span className="rolechip">ADMIN</span>}
      </div>

      {/* Admin 视角切换 */}
      {isAdmin && otherUsers.length > 0 && (
        <>
          <div className="slabel">视角 VIEW AS</div>
          <div className="chips">
            <button className={`chip ${!currentAsUser ? "on" : ""}`} onClick={() => switchTo(null)}>我自己</button>
            {otherUsers.map((u) => (
              <button
                key={u.id}
                className={`chip ${currentAsUser === u.id ? "on" : ""}`}
                onClick={() => switchTo(u.id)}
              >
                {u.email.split("@")[0]} · {u.session_count}
              </button>
            ))}
          </div>
        </>
      )}

      <div className="slabel">科学训练 TRAINING</div>
      <div className="me-card">
        <button className="mrow" onClick={() => setProfileTab("profile")}>
          <Icon name="set" /><span className="grow">训练档案与 16 肌群优先级</span>
          <span className="hint">体征 · 容量目标</span>
          <Icon name="chev" />
        </button>
        <button className="mrow" onClick={() => setProfileTab("recovery")}>
          <Icon name="flame" /><span className="grow">每日恢复打卡</span>
          <span className="hint">10秒 · 睡眠/关节</span>
          <Icon name="chev" />
        </button>
      </div>

      {isAdmin && (
        <>
          <div className="slabel">管理 ADMIN</div>
          <div className="me-card">
            <button className="mrow" onClick={onOpenAdmin}>
              <Icon name="shield" /><span className="grow">管理后台</span>
              <span className="hint num">{users.length} 用户</span>
              <Icon name="chev" />
            </button>
          </div>
        </>
      )}

      <div className="slabel">通用 GENERAL</div>
      <div className="me-card">
        <button className="mrow" onClick={() => (location.hash = "invite")}>
          <Icon name="share" /><span className="grow">邀请好友</span>
          <Icon name="chev" />
        </button>
        <button className="mrow" onClick={() => (location.hash = "data/sync")}>
          <Icon name="sync" /><span className="grow">数据同步设置</span>
          <Icon name="chev" />
        </button>
        <button className="mrow" onClick={() => alert("v1.5 · Gym Log")}>
          <Icon name="info" /><span className="grow">关于 Gym Log</span>
          <span className="hint num">v1.5</span>
          <Icon name="chev" />
        </button>
        <button className="mrow danger" onClick={onLogout}>
          <Icon name="logout" /><span className="grow">退出登录</span>
        </button>
      </div>

      <div style={{ height: 40 }} />
    </>
  );
}
