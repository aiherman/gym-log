/**
 * Middleware: 从 Authorization: Bearer <session_token> 解析登录用户与目标视角 user_id
 */
import type { D1Database } from "../env";

export interface AuthUser {
  id: string;
  email: string;
  display_name: string | null;
  role: "admin" | "user";
  smc_user_id: number | null;
}

interface AuthSessionRow {
  id: string;
  email: string;
  display_name: string | null;
  role: "admin" | "user";
  smc_user_id: number | null;
  expires_at: string;
}

export async function authenticate(env: { DB: D1Database }, request: Request): Promise<AuthUser | null> {
  const auth = request.headers.get("authorization") || request.headers.get("Authorization") || "";
  const m = auth.match(/^Bearer\s+(sess_[a-f0-9]{64})$/i);
  if (!m) return null;
  const token = m[1];

  const row = await env.DB.prepare(
    `SELECT u.id, u.email, u.display_name, u.role, u.smc_user_id, s.expires_at
     FROM auth_sessions s JOIN users u ON u.id = s.user_id
     WHERE s.token = ? AND u.is_active = 1`,
  ).bind(token).first<AuthSessionRow>();

  if (!row) return null;
  if (new Date(row.expires_at + "Z") < new Date()) return null;

  return {
    id: row.id,
    email: row.email,
    display_name: row.display_name,
    role: row.role,
    smc_user_id: row.smc_user_id,
  };
}

/**
 * 解析 as_user 查询参数：admin 可传 ?as_user=<userId>，普通用户只能查看自己。
 */
export function resolveTargetUserId(loggedIn: AuthUser | null, url: URL): string | null {
  if (!loggedIn) return null;
  const asUser = url.searchParams.get("as_user");
  if (asUser && loggedIn.role === "admin") return asUser;
  return loggedIn.id;
}
