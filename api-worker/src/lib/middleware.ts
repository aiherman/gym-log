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

interface AuthCacheEntry {
  user: AuthUser;
  sessionExpiresAtMs: number;
  cachedUntilMs: number;
}

const AUTH_CACHE_TTL_MS = 60_000;
const AUTH_CACHE_MAX_ENTRIES = 500;
const authCacheByDb = new WeakMap<D1Database, Map<string, AuthCacheEntry>>();

function getAuthCacheMap(db: D1Database, create = false): Map<string, AuthCacheEntry> | undefined {
  let map = authCacheByDb.get(db);
  if (!map && create) {
    map = new Map();
    authCacheByDb.set(db, map);
  }
  return map;
}

export function invalidateAuthToken(db: D1Database, token: string): void {
  authCacheByDb.get(db)?.delete(token);
}

export function invalidateAuthUser(db: D1Database, userId: string): void {
  const map = authCacheByDb.get(db);
  if (!map) return;
  for (const [token, entry] of map.entries()) {
    if (entry.user.id === userId) {
      map.delete(token);
    }
  }
}

export function clearAuthCache(db?: D1Database): void {
  if (db) {
    authCacheByDb.delete(db);
  }
}

export async function authenticate(env: { DB: D1Database }, request: Request): Promise<AuthUser | null> {
  const auth = request.headers.get("authorization") || request.headers.get("Authorization") || "";
  const m = auth.match(/^Bearer\s+(sess_[a-f0-9]{64})$/i);
  if (!m) return null;
  const token = m[1];
  const now = Date.now();

  const cacheMap = getAuthCacheMap(env.DB, false);
  const cached = cacheMap?.get(token);
  if (cached) {
    if (now < cached.cachedUntilMs && now < cached.sessionExpiresAtMs) {
      return { ...cached.user };
    }
    cacheMap!.delete(token);
  }

  const row = await env.DB.prepare(
    `SELECT u.id, u.email, u.display_name, u.role, u.smc_user_id, s.expires_at
     FROM auth_sessions s JOIN users u ON u.id = s.user_id
     WHERE s.token = ? AND u.is_active = 1`,
  ).bind(token).first<AuthSessionRow>();

  if (!row) return null;
  const sessionExpiresAtMs = Date.parse(row.expires_at + "Z");
  if (!Number.isFinite(sessionExpiresAtMs) || sessionExpiresAtMs < now) return null;

  const user: AuthUser = {
    id: row.id,
    email: row.email,
    display_name: row.display_name,
    role: row.role,
    smc_user_id: row.smc_user_id,
  };

  const writeMap = getAuthCacheMap(env.DB, true)!;
  if (writeMap.size >= AUTH_CACHE_MAX_ENTRIES && !writeMap.has(token)) {
    const oldest = writeMap.keys().next().value;
    if (oldest !== undefined) writeMap.delete(oldest);
  }
  writeMap.set(token, {
    user,
    sessionExpiresAtMs,
    cachedUntilMs: Math.min(now + AUTH_CACHE_TTL_MS, sessionExpiresAtMs),
  });

  return { ...user };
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
