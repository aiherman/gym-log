/**
 * 管理后台路由（/api/admin/*，需 admin 角色）
 */
import { generateInviteCode, hashPassword } from "../lib/auth";
import { formatUtcSqlDatetime } from "../lib/date";
import { errorJson, json, readJsonBody } from "../lib/http";
import { invalidateAuthUser } from "../lib/middleware";
import type { RouteContext, Router } from "../lib/router";
import { startSync, stepSync } from "../services/sync";

export function registerAdminRoutes(router: Router) {
  router.get("/api/admin/users", adminListUsers, "admin");
  router.delete(/^\/api\/admin\/users\/([^/]+)$/, adminDeleteUser, "admin");
  router.post(/^\/api\/admin\/users\/([^/]+)\/reset-password$/, adminResetPassword, "admin");
  router.post(/^\/api\/admin\/users\/([^/]+)\/sync$/, adminForceSync, "admin");
  router.post(/^\/api\/admin\/users\/([^/]+)\/sync\/step$/, adminForceStep, "admin");
  router.get("/api/admin/invites", adminListInvites, "admin");
  router.post("/api/admin/invites", adminCreateInvite, "admin");
  router.get("/api/admin/sync-jobs", adminSyncJobs, "admin");
}

async function adminListUsers({ env }: RouteContext): Promise<Response> {
  const rows = await env.DB.prepare(
    `SELECT u.id, u.email, u.display_name, u.role, u.is_active, u.created_at, u.last_login_at,
            u.smc_user_id, u.smc_avatar_url, u.invited_by,
            COALESCE(sc.session_count, 0) AS session_count,
            sj.last_sync_at,
            CASE WHEN smc.user_id IS NOT NULL THEN 1 ELSE 0 END AS smc_bound
     FROM users u
     LEFT JOIN (SELECT user_id, COUNT(*) AS session_count FROM sessions GROUP BY user_id) sc ON sc.user_id = u.id
     LEFT JOIN (SELECT user_id, MAX(finished_at) AS last_sync_at FROM sync_jobs WHERE status='success' GROUP BY user_id) sj ON sj.user_id = u.id
     LEFT JOIN smc_credentials smc ON smc.user_id = u.id
     ORDER BY u.created_at DESC`,
  ).all();
  return json({ users: rows.results || [] });
}

async function adminDeleteUser({ env, params }: RouteContext): Promise<Response> {
  const userId = params[0];
  await env.DB.prepare("DELETE FROM users WHERE id=?").bind(userId).run();
  invalidateAuthUser(env.DB, userId);
  return json({ ok: true });
}

async function adminResetPassword({ request, env, params }: RouteContext): Promise<Response> {
  const userId = params[0];
  const body = await readJsonBody<{ new_password?: unknown }>(request);
  const newPassword = String(body.new_password || "");
  if (newPassword.length < 6) return errorJson("password_too_short", 400);

  const { hash, salt } = await hashPassword(newPassword);
  await env.DB.prepare("UPDATE users SET password_hash=?, password_salt=? WHERE id=?")
    .bind(hash, salt, userId).run();
  await env.DB.prepare("DELETE FROM auth_sessions WHERE user_id=?").bind(userId).run();
  invalidateAuthUser(env.DB, userId);
  return json({ ok: true });
}

async function adminForceSync({ request, env, params }: RouteContext): Promise<Response> {
  const userId = params[0];
  const body = await readJsonBody<{ kind?: unknown }>(request);
  const kind = body.kind === "full" ? "full" : "incremental";
  try {
    const r = await startSync(env, userId, kind);
    if (r.job_id) {
      try {
        await stepSync(env, userId, r.job_id);
      } catch {
        // 后台异步步进，首次失败忽略
      }
    }
    return json({ ...r, note: "already started; use /api/admin/sync-jobs to track" });
  } catch (e: unknown) {
    return errorJson("sync_failed", 500, { message: String(e instanceof Error ? e.message : e) });
  }
}

async function adminForceStep({ request, env, params }: RouteContext): Promise<Response> {
  const userId = params[0];
  const body = await readJsonBody<{ job_id?: unknown }>(request);
  const jobId = Number(body.job_id);
  if (!jobId) return errorJson("job_id_required", 400);
  const r = await stepSync(env, userId, jobId);
  return json(r);
}

async function adminListInvites({ env }: RouteContext): Promise<Response> {
  const rows = await env.DB.prepare(
    `SELECT ic.*, u.email AS used_by_email
     FROM invite_codes ic LEFT JOIN users u ON u.id = ic.used_by
     ORDER BY ic.created_at DESC LIMIT 200`,
  ).all();
  return json({ invites: rows.results || [] });
}

async function adminCreateInvite({ request, env, user }: RouteContext): Promise<Response> {
  const body = await readJsonBody<{ note?: unknown; expire_days?: unknown }>(request);
  const note = String(body.note || "").trim() || null;
  const days = Number(body.expire_days) || 30;
  const expiresAt = formatUtcSqlDatetime(new Date(Date.now() + days * 86400_000));
  const code = generateInviteCode();
  await env.DB.prepare(
    "INSERT INTO invite_codes (code, created_by, expires_at, note) VALUES (?, ?, ?, ?)",
  ).bind(code, user!.id, expiresAt, note).run();
  return json({ ok: true, code, expires_at: expiresAt, note });
}

async function adminSyncJobs({ env }: RouteContext): Promise<Response> {
  const rows = await env.DB.prepare(
    `SELECT sj.*, u.email
     FROM sync_jobs sj LEFT JOIN users u ON u.id = sj.user_id
     ORDER BY sj.id DESC LIMIT 100`,
  ).all();
  return json({ jobs: rows.results || [] });
}
