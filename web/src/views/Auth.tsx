import { useEffect, useState } from "react";
import { api, setToken } from "../api";

// 从 hash 里解析 #register?invite=XXX / #login
function readHashState() {
  const raw = location.hash.replace(/^#/, "");
  const [head, qs] = raw.split("?");
  const params = new URLSearchParams(qs || "");
  return {
    mode: head === "register" ? "register" as const : "login" as const,
    invite: (params.get("invite") || "").toUpperCase(),
  };
}

export default function AuthView({ onLoggedIn }: { onLoggedIn: () => void }) {
  const initial = readHashState();
  const [mode, setMode] = useState<"login" | "register">(initial.invite ? "register" : initial.mode);
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [inviteCode, setInviteCode] = useState(initial.invite);
  const [displayName, setDisplayName] = useState("");
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // 响应 hash 变化（用户从别处跳过来）
  useEffect(() => {
    const onHash = () => {
      const s = readHashState();
      if (s.invite && s.invite !== inviteCode) {
        setInviteCode(s.invite);
        setMode("register");
      }
    };
    window.addEventListener("hashchange", onHash);
    return () => window.removeEventListener("hashchange", onHash);
  }, [inviteCode]);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setLoading(true); setError(null);
    try {
      const path = mode === "login" ? "/api/auth/login" : "/api/auth/register";
      const body: any = { email: email.trim().toLowerCase(), password };
      if (mode === "register") {
        body.display_name = displayName.trim() || null;
        body.invite_code = inviteCode.trim().toUpperCase();
      }
      const d = await api<{ session_token: string }>(path, { method: "POST", body: JSON.stringify(body) });
      setToken(d.session_token);
      onLoggedIn();
    } catch (e: any) {
      setError(errorMsg(e));
    } finally { setLoading(false); }
  };

  return (
    <div className="app-root">
      <div style={{ flex: 1, minWidth: 0 }}>
        <header className="topbar">
          <div className="brand"><span className="dot" />GYM<span style={{ color: "var(--text-3)" }}>LOG</span></div>
        </header>
        <main className="main" style={{ maxWidth: 400, paddingTop: 20 }}>
          <div className="hero">
            <div className="lab">{mode === "login" ? "SIGN IN" : "SIGN UP"}</div>
            <div className="big num">
              {mode === "login" ? "登录" : "注册"}<em>.</em>
            </div>
          </div>

          <div style={{ display: "flex", background: "var(--surface)", borderRadius: 12, padding: 4, gap: 4, marginTop: 20 }}>
            <button className={`auth-tab ${mode === "login" ? "on" : ""}`} onClick={() => setMode("login")}>登录</button>
            <button className={`auth-tab ${mode === "register" ? "on" : ""}`} onClick={() => setMode("register")}>注册</button>
          </div>

          <form onSubmit={submit} style={{ display: "flex", flexDirection: "column", gap: 12, marginTop: 22 }}>
            <label>
              <div style={{ fontSize: 11, color: "var(--text-3)", marginBottom: 6, letterSpacing: ".08em" }}>邮箱</div>
              <input type="email" required value={email} onChange={(e) => setEmail(e.target.value)} className="auth-input" />
            </label>
            <label>
              <div style={{ fontSize: 11, color: "var(--text-3)", marginBottom: 6, letterSpacing: ".08em" }}>密码</div>
              <input type="password" required minLength={6} value={password} onChange={(e) => setPassword(e.target.value)} className="auth-input" />
            </label>
            {mode === "register" && (
              <>
                <label>
                  <div style={{ fontSize: 11, color: "var(--text-3)", marginBottom: 6, letterSpacing: ".08em" }}>显示名 · 选填</div>
                  <input type="text" value={displayName} onChange={(e) => setDisplayName(e.target.value)} className="auth-input" />
                </label>
                <label>
                  <div style={{ fontSize: 11, color: "var(--text-3)", marginBottom: 6, letterSpacing: ".08em" }}>邀请码</div>
                  <input type="text" value={inviteCode} onChange={(e) => setInviteCode(e.target.value.toUpperCase())}
                         placeholder="ABCD1234" className="auth-input"
                         style={{ letterSpacing: "0.2em", fontFamily: "var(--num)" }} />
                </label>

                <div className="ai-reasoning" style={{ margin: "6px 0 4px", fontSize: 12.5, lineHeight: 1.7 }}>
                  <b>📱 提前准备超级猩猩 API Key</b><br />
                  注册完成后，绑定 API Key 可导入你的历史训练数据：<br />
                  1. 打开 <b>超级猩猩</b> App<br />
                  2. <b>「我的」→ 右上角「设置」</b><br />
                  3. <b>「超级猩猩 API Key」</b> → 复制令牌<br />
                  <span style={{ color: "var(--text-3)" }}>没有也没关系，可以先注册后再绑定。</span>
                </div>
              </>
            )}
            {error && <div className="err">{error}</div>}
            <button type="submit" className="btn-p" disabled={loading} style={{ marginTop: 8 }}>
              {loading ? "处理中…" : mode === "login" ? "登录" : "注册"}
            </button>
          </form>
        </main>
      </div>
    </div>
  );
}

const ERROR_MAP: Record<string, string> = {
  invalid_credentials: "邮箱或密码不正确",
  email_already_registered: "该邮箱已注册",
  invalid_email: "邮箱格式不对",
  password_too_short: "密码至少 6 位",
  invalid_invite_code: "邀请码无效",
  invite_code_used: "邀请码已使用",
  invite_code_expired: "邀请码已过期",
  invite_code_required: "需要邀请码",
  email_and_password_required: "邮箱和密码必填",
  d1_quota_exceeded: "今日数据库免费读取额度已用完（北京时间 08:00 自动重置）",
};
function errorMsg(e: any): string {
  const code = e?.data?.error || e?.message;
  return ERROR_MAP[code] || e?.data?.message || code || "请求失败";
}
