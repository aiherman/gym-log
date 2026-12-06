/**
 * 用户认证路由：注册 / 登录 / 登出 / 查我
 */
import type { Env } from "../env";
import { generateSessionToken, hashPassword, uuid, verifyPassword } from "../lib/auth";
import { formatUtcSqlDatetime } from "../lib/date";
import { errorJson, json, readJsonBody, safeJson } from "../lib/http";
import { invalidateAuthToken } from "../lib/middleware";
import type { RouteContext, Router } from "../lib/router";

const SESSION_DAYS = 30;

export function registerAuthRoutes(router: Router) {
  router.post("/api/auth/register", register, "none");
  router.post("/api/auth/login", login, "none");
  router.post("/api/auth/logout", logout, "none");
  router.get("/api/auth/me", me, "user");
}

async function register({ request, env }: RouteContext): Promise<Response> {
  const body = await readJsonBody<{
    email?: unknown;
    password?: unknown;
    invite_code?: unknown;
    display_name?: unknown;
  }>(request);

  const email = String(body.email || "").trim().toLowerCase();
  const password = String(body.password || "");
  const invite = String(body.invite_code || "").trim().toUpperCase();
  const displayName = String(body.display_name || "").trim() || null;

  if (!email || !password) return errorJson("email_and_password_required", 400);
  if (!/^[^@]+@[^@]+\.[^@]+$/.test(email)) return errorJson("invalid_email", 400);
  if (password.length < 6) return errorJson("password_too_short", 400, { min: 6 });

  const isAdminEmail = email === (env.ADMIN_EMAIL || "").toLowerCase();

  let invitedBy: string | null = null;
  if (!isAdminEmail) {
    if (!invite) return errorJson("invite_code_required", 400);
    const code = await env.DB.prepare(
      "SELECT code, created_by, used_by, expires_at FROM invite_codes WHERE code = ?",
    ).bind(invite).first<{ code: string; created_by: string | null; used_by: string | null; expires_at: string | null }>();
    if (!code) return errorJson("invalid_invite_code", 400);
    if (code.used_by) return errorJson("invite_code_used", 400);
    if (code.expires_at && new Date(code.expires_at + "Z") < new Date()) {
      return errorJson("invite_code_expired", 400);
    }
    invitedBy = code.created_by;
  }

  const existing = await env.DB.prepare("SELECT id FROM users WHERE email = ?").bind(email).first();
  if (existing) return errorJson("email_already_registered", 409);

  const { hash, salt } = await hashPassword(password);
  const userId = uuid();
  const role = isAdminEmail ? "admin" : "user";
  const inviteQuota = isAdminEmail ? 5 : 1;

  await env.DB.prepare(
    `INSERT INTO users (id, email, password_hash, password_salt, display_name, role, invited_by, invite_quota)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
  ).bind(userId, email, hash, salt, displayName, role, invitedBy, inviteQuota).run();

  if (invite) {
    // 原子核销邀请码，防止并发注册同一邀请码
    const res = await env.DB.prepare(
      "UPDATE invite_codes SET used_by=?, used_at=datetime('now') WHERE code=? AND used_by IS NULL",
    ).bind(userId, invite).run();
    if (!res.meta.changes || res.meta.changes < 1) {
      await env.DB.prepare("DELETE FROM users WHERE id=?").bind(userId).run();
      return errorJson("invite_code_used", 400);
    }
  }

  const sessionToken = await createSession(env, userId, request);
  return json({
    ok: true,
    session_token: sessionToken,
    user: { id: userId, email, display_name: displayName, role },
  });
}

async function login({ request, env }: RouteContext): Promise<Response> {
  const body = await readJsonBody<{ email?: unknown; password?: unknown }>(request);
  const email = String(body.email || "").trim().toLowerCase();
  const password = String(body.password || "");
  if (!email || !password) return errorJson("email_and_password_required", 400);

  const user = await env.DB.prepare(
    "SELECT id, email, password_hash, password_salt, display_name, role, is_active FROM users WHERE email = ?",
  ).bind(email).first<any>();

  if (!user || !user.is_active) return errorJson("invalid_credentials", 401);
  const ok = await verifyPassword(password, user.password_hash, user.password_salt);
  if (!ok) return errorJson("invalid_credentials", 401);

  await env.DB.prepare("UPDATE users SET last_login_at=datetime('now') WHERE id=?").bind(user.id).run();
  const sessionToken = await createSession(env, user.id, request);
  return json({
    ok: true,
    session_token: sessionToken,
    user: { id: user.id, email: user.email, display_name: user.display_name, role: user.role },
  });
}

async function logout({ request, env }: RouteContext): Promise<Response> {
  const auth = request.headers.get("authorization") || "";
  const m = auth.match(/^Bearer\s+(sess_[a-f0-9]{64})$/i);
  if (m) {
    await env.DB.prepare("DELETE FROM auth_sessions WHERE token=?").bind(m[1]).run();
    invalidateAuthToken(env.DB, m[1]);
  }
  return json({ ok: true });
}

async function me({ env, user }: RouteContext): Promise<Response> {
  const u = user!;
  const [smc, lastSync] = await Promise.all([
    env.DB.prepare(
      "SELECT smc_user_id, authorized_at, last_used_at, scopes, updated_at FROM smc_credentials WHERE user_id=?",
    ).bind(u.id).first<any>(),
    env.DB.prepare(
      "SELECT status, started_at, finished_at, new_sessions, updated_sessions FROM sync_jobs WHERE user_id=? ORDER BY id DESC LIMIT 1",
    ).bind(u.id).first(),
  ]);

  return json({
    user: u,
    smc_bound: !!smc,
    smc: smc
      ? {
          smc_user_id: smc.smc_user_id,
          authorized_at: smc.authorized_at,
          last_used_at: smc.last_used_at,
          scopes: safeJson(smc.scopes),
        }
      : null,
    last_sync: lastSync || null,
  });
}

async function createSession(env: Env, userId: string, request: Request): Promise<string> {
  const token = generateSessionToken();
  const expiresAt = formatUtcSqlDatetime(new Date(Date.now() + SESSION_DAYS * 86400_000));
  const ua = request.headers.get("user-agent") || null;
  const ip = request.headers.get("cf-connecting-ip") || null;
  await env.DB.prepare(
    "INSERT INTO auth_sessions (token, user_id, expires_at, user_agent, ip) VALUES (?, ?, ?, ?, ?)",
  ).bind(token, userId, expiresAt, ua, ip).run();
  return token;
}
