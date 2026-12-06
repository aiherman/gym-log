import { useState, useEffect, useRef } from "react";
import { api, CurrentUser } from "../api";
import { invalidateCache } from "../cache";
import { DebriefCard } from "../components/DebriefCard";
import { Icon } from "../components/Icon";

interface Props {
  user?: CurrentUser;
  onBound?: () => void;
  onLogout?: (() => void) | null;
  embedded?: boolean;
}

interface Progress {
  phase: "listing" | "processing";
  months_total: number; months_done: number;
  tids_pending?: any[]; tids_pending_count?: number;
  tids_done: number; tids_total: number;
  new_sessions: number; updated_sessions: number; new_exercises: number;
}

interface Settings { auto_sync_enabled: boolean; last_auto_sync_at: string | null; }

export default function SmcBindView({ user, onBound, onLogout, embedded }: Props) {
  const [me, setMe] = useState<any>(null);
  const [settings, setSettings] = useState<Settings | null>(null);
  const [smcToken, setSmcToken] = useState("");
  const [bindLoading, setBindLoading] = useState(false);
  const [syncing, setSyncing] = useState(false);
  const [progress, setProgress] = useState<Progress | null>(null);
  const [phaseLabel, setPhaseLabel] = useState<string>("");
  const [error, setError] = useState<string | null>(null);
  const [msg, setMsg] = useState<string | null>(null);
  const [latestSyncedId, setLatestSyncedId] = useState<number | null>(null);
  const cancelRef = useRef(false);

  const reload = async () => {
    try {
      const [m, s] = await Promise.all([
        api("/api/auth/me"),
        api<Settings>("/api/settings"),
      ]);
      setMe(m); setSettings(s);
    } catch {}
  };
  useEffect(() => { reload(); }, []);

  const bind = async (e: React.FormEvent) => {
    e.preventDefault();
    setBindLoading(true); setError(null); setMsg(null);
    try {
      await api("/api/smc/bind", { method: "POST", body: JSON.stringify({ token: smcToken.trim() }) });
      setSmcToken(""); setMsg("绑定成功，请手动同步一次数据");
      await reload();
      onBound?.();
    } catch (e: any) {
      setError(e?.data?.message || e?.message || "绑定失败");
    } finally { setBindLoading(false); }
  };

  const sync = async (kind: "full" | "incremental") => {
    if (kind === "full" && !confirm("全量同步会拉取从 2024-01 至今的全部训练记录，涉及数据较多，预计需要 3~10 分钟。中途可随时点击「停止」，进度会保存，下次继续。\n\n确定要开始吗？")) return;

    setSyncing(true); setError(null); setMsg(null); setProgress(null); setLatestSyncedId(null);
    setPhaseLabel(kind === "full" ? "全量同步中" : "同步最新");
    cancelRef.current = false;
    let latestProg: Progress | null = null;
    try {
      const startR = await api<any>("/api/smc/sync", { method: "POST", body: JSON.stringify({ kind }) });
      const jobId = startR.job_id;
      if (startR.progress) {
        latestProg = startR.progress;
        setProgress(startR.progress);
      }

      let done = false;
      while (!done && !cancelRef.current) {
        try {
          const r = await api<any>("/api/smc/sync/step", { method: "POST", body: JSON.stringify({ job_id: jobId }) });
          if (r.progress) {
            latestProg = r.progress;
            setProgress(r.progress);
          }
          if (r.done) {
            done = true;
            if (r.status === "success" || r.progress) {
              const newCnt = r.progress?.new_sessions ?? 0;
              const updCnt = r.progress?.updated_sessions ?? 0;
              setMsg(`同步完成 · 新增 ${newCnt} · 更新 ${updCnt}`);
              if (newCnt > 0 || updCnt > 0) {
                api<{ items: { training_id: number }[] }>("/api/sessions?limit=1")
                  .then((res) => {
                    if (res.items?.[0]?.training_id) setLatestSyncedId(res.items[0].training_id);
                  })
                  .catch(() => {});
              }
            } else setError(`失败: ${r.error || "unknown"}`);
          }
        } catch (e: any) {
          if ([429, 500, 502].includes(e?.status)) { await sleep(3000); continue; }
          throw e;
        }
        await sleep(150);
      }
      if ((latestProg?.new_sessions ?? 0) > 0 || (latestProg?.updated_sessions ?? 0) > 0) {
        invalidateCache();
      }
      await reload();
    } catch (e: any) {
      if ((latestProg?.new_sessions ?? 0) > 0 || (latestProg?.updated_sessions ?? 0) > 0) {
        invalidateCache();
      }
      setError(e?.data?.message || e?.message || "同步失败");
    } finally {
      setSyncing(false); setPhaseLabel("");
    }
  };

  const cancel = () => { cancelRef.current = true; setPhaseLabel("已停止，下次继续"); };

  const toggleAutoSync = async () => {
    if (!settings) return;
    const next = !settings.auto_sync_enabled;
    try {
      const r = await api<Settings>("/api/settings", { method: "PATCH", body: JSON.stringify({ auto_sync_enabled: next }) });
      setSettings((s) => s ? { ...s, auto_sync_enabled: r.auto_sync_enabled } : s);
      setMsg(next ? "已开启每日自动同步" : "已关闭自动同步");
    } catch (e: any) { setError(e?.message || "设置失败"); }
  };

  const pct = progress
    ? progress.phase === "listing"
      ? Math.round((progress.months_done / Math.max(1, progress.months_total)) * 30)
      : 30 + Math.round((progress.tids_done / Math.max(1, progress.tids_total)) * 70)
    : 0;

  const content = (
    <>
      {!me?.smc_bound ? (
        <div className="sync-card">
          <div className="slabel" style={{ margin: "0 0 14px" }}>SUPERMONKEY · 绑定</div>
          <p style={{ fontSize: 13, color: "var(--text-2)", lineHeight: 1.7, marginBottom: 14 }}>
            超级猩猩 App → 我的 → 设置 → 超级猩猩 API Key，复制粘贴到此
          </p>
          <form onSubmit={bind} style={{ display: "flex", flexDirection: "column", gap: 12 }}>
            <input type="text" placeholder="sm_cli_..." value={smcToken} required
                   onChange={(e) => setSmcToken(e.target.value)}
                   className="auth-input" style={{ fontFamily: "var(--num)", fontSize: 13 }} />
            <button type="submit" className="btn-p" disabled={bindLoading || !smcToken.trim()}>
              {bindLoading ? "验证中…" : "绑定"}
            </button>
          </form>
        </div>
      ) : (
        <>
          <div className="sync-card">
            <div className="status-line"><span className="pulse" />已连接 SuperMonkey</div>
            <div className="sync-meta">
              <span className="num">UID {me.smc?.smc_user_id}</span><br />
              上次同步 · {me.last_sync ? (
                <span className="num" style={{ color: me.last_sync.status === "success" ? "var(--accent)" : "var(--danger)" }}>
                  {me.last_sync.status?.toUpperCase()}
                </span>
              ) : "从未"}
              {me.last_sync?.finished_at && <> · <span className="num">{me.last_sync.finished_at.slice(0, 16).replace("T", " ")}</span></>}
            </div>
            <div className="sync-actions">
              <button className="btn-p" onClick={() => sync("incremental")} disabled={syncing}>
                <Icon name="sync" size={16} />同步最新
              </button>
              <button className="btn-g" onClick={() => sync("full")} disabled={syncing}>全量同步</button>
            </div>
          </div>

          <div className="togglerow">
            <div>
              <b>每日自动同步</b>
              <p>北京时间凌晨 3 点自动拉取最近两个月</p>
            </div>
            <label className="switch">
              <input type="checkbox" checked={!!settings?.auto_sync_enabled} onChange={toggleAutoSync} />
              <i></i>
            </label>
          </div>

          {syncing && (
            <div className="sync-card" style={{ background: "var(--accent-dim)", borderColor: "rgba(205,255,87,.3)" }}>
              <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 6 }}>
                <b style={{ fontSize: 13 }}>{phaseLabel}</b>
                <span className="num" style={{ fontSize: 13, color: "var(--accent)" }}>{pct}%</span>
              </div>
              <div className="progbar">
                <div className="progbar-fill" style={{ width: `${pct}%` }} />
              </div>
              {progress && (
                <div style={{ fontSize: 12, color: "var(--text-2)", lineHeight: 1.8 }} className="num">
                  {progress.phase === "listing"
                    ? <>拉取月份 · {progress.months_done} / {progress.months_total}</>
                    : <>处理训练 · {progress.tids_done} / {progress.tids_total}</>}
                  <br />
                  新增 {progress.new_sessions} · 更新 {progress.updated_sessions} · 新动作 {progress.new_exercises}
                </div>
              )}
              <button className="btn-g" style={{ marginTop: 14, height: 40, fontSize: 13 }} onClick={cancel}>
                停止（进度已保存）
              </button>
            </div>
          )}
        </>
      )}
      {error && <div className="err">{error}</div>}
      {msg && <div className="ok">{msg}</div>}
      {latestSyncedId !== null && <DebriefCard trainingId={latestSyncedId} autoLoad />}
    </>
  );

  if (embedded) return content;

  const initials = (user?.display_name || user?.email || "?").charAt(0).toUpperCase();

  // 首次进入：全屏引导
  return (
    <div className="app-root">
      <div style={{ flex: 1, minWidth: 0 }}>
        <header className="topbar">
          <div className="brand"><span className="dot" />GYM<span style={{ color: "var(--text-3)" }}>LOG</span></div>
          {onLogout && (
            <button className="avatar" onClick={onLogout} title="登出">
              <Icon name="logout" size={14} />
            </button>
          )}
        </header>
        <main className="main">
          <div className="hero">
            <div className="lab">WELCOME</div>
            <div className="big num">Hi, <em>{user?.display_name || user?.email?.split("@")[0]}</em></div>
            <p>连接你的超级猩猩账号，开始导入训练数据</p>
          </div>
          {content}
        </main>
      </div>
    </div>
  );
}

function sleep(ms: number) { return new Promise((r) => setTimeout(r, ms)); }
