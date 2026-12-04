import { useEffect, useState } from "react";
import { api } from "../api";
import { Icon } from "../components/Icon";

interface InviteRow {
  code: string;
  status: "active" | "used" | "expired";
  used_by_email?: string | null;
  used_by_name?: string | null;
  used_at?: string | null;
  expires_at?: string | null;
  note?: string | null;
  created_at: string;
}

interface InvitesResp {
  ok: boolean;
  quota: number;   // -1 = 无限（admin）
  used: number;
  remaining: number;
  invites: InviteRow[];
}

export default function InviteView({ onBack }: { onBack: () => void }) {
  const [data, setData] = useState<InvitesResp | null>(null);
  const [loading, setLoading] = useState(false);
  const [creating, setCreating] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [note, setNote] = useState("");
  const [copiedCode, setCopiedCode] = useState<string | null>(null);
  const [copiedFull, setCopiedFull] = useState<string | null>(null);

  const load = async () => {
    setLoading(true);
    try {
      const d = await api<InvitesResp>("/api/invites/mine");
      setData(d);
    } catch (e: any) {
      setError(String(e?.message || e));
    } finally { setLoading(false); }
  };

  useEffect(() => { load(); }, []);

  const create = async () => {
    setCreating(true); setError(null);
    try {
      await api("/api/invites/create", {
        method: "POST",
        body: JSON.stringify({ note: note.trim() || null, expire_days: 30 }),
      });
      setNote("");
      await load();
    } catch (e: any) {
      const raw = String(e?.message || e);
      if (raw.includes("invite_quota_exhausted")) setError("邀请额度已用完");
      else setError(raw);
    } finally { setCreating(false); }
  };

  const webUrl = location.origin;

  const buildShareText = (code: string) => {
    const url = `${webUrl}/#register?invite=${code}`;
    return [
      "🏋️ Gym Log · 智能训练日志",
      "",
      "邀你使用 · AI 排训 + NASM OPT 阶段化训练规划",
      "",
      `🔗 注册：${url}`,
      `🎟 邀请码：${code}`,
      "",
      "📱 训练数据会同步自超级猩猩 App，注册后请提前准备：",
      "  1) 打开 超级猩猩 App",
      "  2) 「我的」→ 右上角「设置」",
      "  3) 「超级猩猩 API Key」→ 复制令牌",
      "",
      "登录后绑定即可导入你的历史训练。",
    ].join("\n");
  };

  const doCopy = async (text: string, kind: "code" | "full", codeVal: string) => {
    try {
      await navigator.clipboard.writeText(text);
      if (kind === "code") { setCopiedCode(codeVal); setTimeout(() => setCopiedCode(null), 1600); }
      else { setCopiedFull(codeVal); setTimeout(() => setCopiedFull(null), 1600); }
    } catch {
      // 兜底：老浏览器
      const ta = document.createElement("textarea");
      ta.value = text; document.body.appendChild(ta); ta.select();
      try { document.execCommand("copy"); } catch { /* noop */ }
      document.body.removeChild(ta);
    }
  };

  const nativeShare = async (text: string) => {
    if (navigator.share) {
      try { await navigator.share({ title: "Gym Log 邀请", text }); return; }
      catch { /* user cancel */ }
    }
    await doCopy(text, "full", "share");
  };

  const infinite = data?.quota === -1;
  const remaining = data?.remaining ?? 0;

  return (
    <>
      <div className="hero">
        <button className="btn-g" style={{ height: 36, padding: "0 12px", fontSize: 12.5, marginBottom: 12 }} onClick={onBack}>
          <Icon name="arrow-left" size={14} />返回
        </button>
        <div className="lab">INVITE · 邀请好友</div>
        <div className="big num">
          还剩 <em>{infinite ? "∞" : remaining}</em> 个名额
        </div>
        <p>每个邀请码有效期 30 天，被使用后自动作废。</p>
      </div>

      {/* 生成新码 */}
      <div className="slabel">生成新邀请码 GENERATE</div>
      <div className="sync-card">
        <input
          className="txt-input"
          placeholder="备注（选填，例如：给小明）"
          value={note}
          onChange={(e) => setNote(e.target.value.slice(0, 40))}
          maxLength={40}
          style={{
            width: "100%", background: "var(--surface-2)", border: "1px solid var(--border)",
            color: "var(--text)", borderRadius: 10, padding: "10px 14px", fontSize: 14,
            outline: "none", marginBottom: 12,
          }}
        />
        <button
          className="btn-p"
          style={{ height: 44, fontSize: 14 }}
          onClick={create}
          disabled={creating || (!infinite && remaining <= 0)}
        >
          <Icon name="bolt" size={16} />
          {creating ? "生成中…" : !infinite && remaining <= 0 ? "额度已用完" : "生成邀请码"}
        </button>
        {error && <div className="err" style={{ marginTop: 10 }}>{error}</div>}
      </div>

      {/* 邀请话术提示 */}
      <div className="slabel">分享话术包含 SHARE</div>
      <div className="ai-reasoning" style={{ margin: "6px 0 18px" }}>
        <b>点击「分享」自动包含：</b><br />
        1. 注册链接（含邀请码，一键跳转到注册页）<br />
        2. 邀请码 <br />
        3. 提示对方 <b>提前从超级猩猩 App 获取 API Key</b>：<br />
        &nbsp;&nbsp;&nbsp;「我的」→「设置」→「超级猩猩 API Key」→ 复制令牌
      </div>

      {/* 邀请码列表 */}
      <div className="slabel">
        我的邀请码 MY CODES
        {data && <span className="slabel-extra num">{data.used} 已生成</span>}
      </div>

      {loading && !data && <div style={{ color: "var(--text-3)", fontSize: 13, padding: "16px 0" }}>加载中…</div>}

      {data && data.invites.length === 0 && (
        <div className="ok" style={{ color: "var(--text-3)", background: "transparent", border: "1px dashed var(--border)" }}>
          还没生成邀请码，点上面按钮开一个吧。
        </div>
      )}

      <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
        {data?.invites.map((inv) => {
          const isActive = inv.status === "active";
          const shareText = buildShareText(inv.code);
          return (
            <div key={inv.code} className={`invite-item ${inv.status}`}>
              <div className="invite-code-row">
                <span className="invite-code num" onClick={() => isActive && doCopy(inv.code, "code", inv.code)}>
                  {inv.code}
                </span>
                <span className={`invite-badge ${inv.status}`}>
                  {inv.status === "active" ? "可用" : inv.status === "used" ? "已使用" : "已过期"}
                </span>
              </div>

              <div className="invite-meta">
                {inv.note && <span>{inv.note}</span>}
                {inv.status === "active" && inv.expires_at && (
                  <span>{inv.expires_at.slice(0, 10)} 到期</span>
                )}
                {inv.status === "used" && (
                  <span>被 {inv.used_by_name || inv.used_by_email?.split("@")[0] || "?"} 使用</span>
                )}
              </div>

              {isActive && (
                <div className="invite-actions">
                  <button className="btn-g" style={btnSm} onClick={() => doCopy(inv.code, "code", inv.code)}>
                    <Icon name="copy" size={14} />
                    {copiedCode === inv.code ? "已复制" : "复制码"}
                  </button>
                  <button className="btn-g" style={btnSm} onClick={() => doCopy(shareText, "full", inv.code)}>
                    <Icon name="copy" size={14} />
                    {copiedFull === inv.code ? "已复制" : "复制完整话术"}
                  </button>
                  <button className="btn-p" style={{ ...btnSm, width: "auto", padding: "0 14px" }} onClick={() => nativeShare(shareText)}>
                    <Icon name="bolt" size={14} />分享
                  </button>
                </div>
              )}
            </div>
          );
        })}
      </div>

      <div style={{ height: 60 }} />
    </>
  );
}

const btnSm: React.CSSProperties = {
  height: 34, padding: "0 12px", fontSize: 12.5,
};
