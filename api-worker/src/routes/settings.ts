/**
 * 用户偏好设置与邀请码路由
 */
import { generateInviteCode } from "../lib/auth";
import { formatUtcSqlDatetime } from "../lib/date";
import { errorJson, json, readJsonBody } from "../lib/http";
import type { RouteContext, Router } from "../lib/router";

export function registerSettingsRoutes(router: Router) {
  router.get("/api/settings", getSettings);
  router.patch("/api/settings", patchSettings);
}

export function registerInviteRoutes(router: Router) {
  router.get("/api/invites/mine", listMyInvites);
  router.post("/api/invites/create", createInvite);
}

async function getSettings({ env, user }: RouteContext): Promise<Response> {
  const row = await env.DB.prepare(
    "SELECT auto_sync_enabled, last_auto_sync_at FROM users WHERE id=?",
  ).bind(user!.id).first<{ auto_sync_enabled: number; last_auto_sync_at: string | null }>();
  return json({
    auto_sync_enabled: !!row?.auto_sync_enabled,
    last_auto_sync_at: row?.last_auto_sync_at || null,
  });
}

async function patchSettings({ request, env, user }: RouteContext): Promise<Response> {
  const body = await readJsonBody<{ auto_sync_enabled?: unknown }>(request);
  const enabled = body.auto_sync_enabled ? 1 : 0;
  await env.DB.prepare("UPDATE users SET auto_sync_enabled=? WHERE id=?")
    .bind(enabled, user!.id).run();
  return json({ ok: true, auto_sync_enabled: !!enabled });
}

async function listMyInvites({ env, user }: RouteContext): Promise<Response> {
  const [meRow, invitesRes] = await Promise.all([
    env.DB.prepare("SELECT invite_quota, role FROM users WHERE id = ?")
      .bind(user!.id).first<{ invite_quota: number; role: string }>(),
    env.DB.prepare(
      `SELECT ic.code, ic.used_by, ic.used_at, ic.expires_at, ic.note, ic.created_at,
              u.email AS used_by_email, u.display_name AS used_by_name
       FROM invite_codes ic
       LEFT JOIN users u ON u.id = ic.used_by
       WHERE ic.created_by = ?
       ORDER BY ic.created_at DESC`,
    ).bind(user!.id).all<any>(),
  ]);

  const invites = invitesRes.results || [];
  const now = new Date();
  const enriched = invites.map((r) => {
    let status: "used" | "expired" | "active" = "active";
    if (r.used_by) status = "used";
    else if (r.expires_at && new Date(r.expires_at + "Z") < now) status = "expired";
    return { ...r, status };
  });

  const quota = meRow?.invite_quota ?? 5;
  const isAdmin = meRow?.role === "admin";
  const remaining = isAdmin ? -1 : Math.max(0, quota - invites.length);

  return json({
    ok: true,
    quota: isAdmin ? -1 : quota,
    used: invites.length,
    remaining,
    invites: enriched,
  });
}

async function createInvite({ request, env, user }: RouteContext): Promise<Response> {
  const body = await readJsonBody<{ note?: unknown; expire_days?: unknown }>(request);
  const note = String(body.note || "").trim().slice(0, 60) || null;
  const days = Math.min(90, Math.max(1, Number(body.expire_days) || 30));

  const me = await env.DB.prepare(
    "SELECT invite_quota, role FROM users WHERE id = ?",
  ).bind(user!.id).first<{ invite_quota: number; role: string }>();
  if (!me) return errorJson("not_found", 404);

  if (me.role !== "admin") {
    const cntRow = await env.DB.prepare(
      "SELECT COUNT(*) AS n FROM invite_codes WHERE created_by = ?",
    ).bind(user!.id).first<{ n: number }>();
    const used = cntRow?.n ?? 0;
    if (used >= me.invite_quota) {
      return errorJson("invite_quota_exhausted", 400, { quota: me.invite_quota, used });
    }
  }

  const expiresAt = formatUtcSqlDatetime(new Date(Date.now() + days * 86400_000));
  const code = generateInviteCode();
  await env.DB.prepare(
    "INSERT INTO invite_codes (code, created_by, expires_at, note) VALUES (?, ?, ?, ?)",
  ).bind(code, user!.id, expiresAt, note).run();

  return json({ ok: true, code, expires_at: expiresAt, note });
}
