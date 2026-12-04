import { useEffect, useState } from "react";
import { api, CurrentUser } from "../api";
import { Icon } from "../components/Icon";

interface Props {
  me: CurrentUser;
  users: any[];
  onLogout: () => void;
  onReload: () => void;
}

export default function AdminView({ me, users, onLogout, onReload }: Props) {
  const [tab, setTab] = useState<"users" | "invites" | "jobs">("users");
  const [invites, setInvites] = useState<any[]>([]);
  const [jobs, setJobs] = useState<any[]>([]);
  const [msg, setMsg] = useState<string | null>(null);

  useEffect(() => {
    if (tab === "invites") api<{ invites: any[] }>("/api/admin/invites").then((d) => setInvites(d.invites));
    if (tab === "jobs") api<{ jobs: any[] }>("/api/admin/sync-jobs").then((d) => setJobs(d.jobs));
  }, [tab, msg]);

  const createInvite = async () => {
    const note = prompt("邀请码备注（可选）") || "";
    const days = Number(prompt("有效天数（默认 30）") || "30");
    try {
      const r = await api<any>("/api/admin/invites", { method: "POST", body: JSON.stringify({ note, expire_days: days }) });
      setMsg(`已生成: ${r.code}`);
    } catch (e: any) { setMsg("失败: " + (e?.data?.message || e.message)); }
  };
  const deleteUser = async (u: any) => {
    if (!confirm(`删除用户 ${u.email}？其所有训练数据将清除。`)) return;
    await api(`/api/admin/users/${u.id}`, { method: "DELETE" });
    onReload();
  };
  const resetPassword = async (u: any) => {
    const pwd = prompt(`为 ${u.email} 设置新密码（≥6 位）`);
    if (!pwd || pwd.length < 6) return;
    try {
      await api(`/api/admin/users/${u.id}/reset-password`, { method: "POST", body: JSON.stringify({ new_password: pwd }) });
      setMsg("密码已重置");
    } catch (e: any) { setMsg("失败: " + (e?.data?.error || e.message)); }
  };
  const forceSync = async (u: any) => {
    const kind = confirm("确定进行【全量】同步？取消则做增量") ? "full" : "incremental";
    setMsg(`触发 ${u.email} ${kind} 同步…`);
    try {
      await api<any>(`/api/admin/users/${u.id}/sync`, { method: "POST", body: JSON.stringify({ kind }) });
      setMsg("已触发");
      onReload();
    } catch (e: any) { setMsg("失败: " + (e?.data?.message || e.message)); }
  };

  return (
    <div className="app-root">
      <div style={{ flex: 1, minWidth: 0 }}>
        <header className="topbar">
          <div className="brand"><span className="dot" />ADMIN</div>
          <button className="avatar" onClick={() => (location.hash = "home")} title="返回">
            <Icon name="arrow-left" size={14} />
          </button>
        </header>
        <main className="main">
          <div className="hero">
            <div className="lab">MANAGEMENT · 管理后台</div>
            <div className="big num">{users.length}<small>users</small></div>
          </div>

          <div className="seg">
            <button className={tab === "users" ? "on" : ""} onClick={() => setTab("users")}>用户</button>
            <button className={tab === "invites" ? "on" : ""} onClick={() => setTab("invites")}>邀请码</button>
            <button className={tab === "jobs" ? "on" : ""} onClick={() => setTab("jobs")}>同步任务</button>
          </div>

          {msg && <div className="ai-reasoning" style={{ marginTop: 12 }}>{msg}</div>}

          {tab === "users" && (
            <div style={{ marginTop: 20 }}>
              {users.map((u) => (
                <div key={u.id} className="plancard" style={{ marginBottom: 12, padding: 18 }}>
                  <div className="plan-top">
                    <div>
                      <b style={{ fontSize: 15, fontWeight: 650 }}>{u.email}</b>
                      <div className="num" style={{ fontSize: 12, color: "var(--text-3)", marginTop: 4 }}>
                        {u.session_count} sessions · {u.smc_bound ? "SMC ✓" : "SMC ✗"}
                        {u.last_sync_at && <> · sync {u.last_sync_at.slice(5, 10)}</>}
                      </div>
                    </div>
                    <span className="rolechip"
                          style={u.role !== "admin" ? { color: "var(--text-3)", borderColor: "var(--border)" } : undefined}>
                      {u.role.toUpperCase()}
                    </span>
                  </div>
                  <div style={{ display: "flex", gap: 6, marginTop: 14, flexWrap: "wrap" }}>
                    <button className="btn-g" style={{ height: 38, padding: "0 14px", fontSize: 12, width: "auto" }} onClick={() => forceSync(u)}>
                      <Icon name="sync" size={14} />同步
                    </button>
                    <button className="btn-g" style={{ height: 38, padding: "0 14px", fontSize: 12, width: "auto" }} onClick={() => resetPassword(u)}>
                      重置密码
                    </button>
                    {u.id !== me.id && (
                      <button className="icon-btn red" style={{ height: 38, width: 38 }} onClick={() => deleteUser(u)}>
                        <Icon name="trash" size={16} />
                      </button>
                    )}
                  </div>
                </div>
              ))}
            </div>
          )}

          {tab === "invites" && (
            <>
              <button className="btn-p" style={{ marginTop: 20 }} onClick={createInvite}>
                <Icon name="plus" size={16} />生成邀请码
              </button>
              <div style={{ marginTop: 18 }}>
                {invites.map((iv) => (
                  <div key={iv.code} className="hrow">
                    <span className="hdate num" style={{ width: 100, fontSize: 14, color: "var(--text)", letterSpacing: ".15em" }}>
                      {iv.code}
                    </span>
                    <span className="htitle">
                      <b>{iv.used_by_email || (iv.note || "未使用")}</b>
                      <span className="tags">
                        <i className={`tag ${iv.used_by ? "" : "acc"}`}>{iv.used_by ? "已用" : "可用"}</i>
                        {iv.note && <i className="tag">{iv.note}</i>}
                      </span>
                    </span>
                    <span className="hwho num" style={{ fontSize: 11 }}>
                      {iv.expires_at?.slice(5, 10) || ""}
                    </span>
                  </div>
                ))}
              </div>
            </>
          )}

          {tab === "jobs" && (
            <div style={{ marginTop: 20 }}>
              {jobs.map((j) => (
                <div key={j.id} className="hrow">
                  <span className="hdate num">#{j.id}</span>
                  <span className="htitle">
                    <b>{j.email}</b>
                    <span className="tags">
                      <i className={`tag ${j.status === "success" ? "acc" : ""}`}
                         style={j.status === "failed" ? { color: "var(--danger)", borderColor: "rgba(255,96,96,.3)" } : {}}>
                        {j.status}
                      </i>
                      <i className="tag">{j.kind}</i>
                      {j.new_sessions != null && <i className="tag num">+{j.new_sessions}</i>}
                    </span>
                  </span>
                  <span className="hwho num" style={{ fontSize: 11 }}>
                    {(j.finished_at || j.started_at || "").slice(5, 16).replace("T", " ")}
                  </span>
                </div>
              ))}
            </div>
          )}

          <div style={{ height: 40 }} />
        </main>
      </div>
    </div>
  );
}
