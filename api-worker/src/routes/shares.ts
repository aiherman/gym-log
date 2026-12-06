/**
 * 社区分享路由（跨用户可见）
 */
import type { D1Database, Env, ExecutionContext } from "../env";
import { errorJson, json, parseIntSafe, readJsonBody } from "../lib/http";
import type { RouteContext, Router } from "../lib/router";
import { loadSessionPlanData, type SessionPlanModule } from "../lib/session-plan";

interface ShareCacheEntry {
  id: number;
  kind: string;
  training_id: number | null;
  title: string;
  description: string | null;
  class_name: string | null;
  trainer: string | null;
  box_name: string | null;
  plan_title: string | null;
  plan_series: string | null;
  plan_part: string | null;
  session_date: string | null;
  view_count: number;
  save_count: number;
  created_at: string;
  author_id: string;
  author_name: string;
  modules?: SessionPlanModule[];
  goal_parts?: string[];
  modules_error?: string;
  modules_message?: string;
  expiresAt: number;
}

const SHARE_CACHE_TTL_MS = 5 * 60 * 1000;
const SHARE_CACHE_MAX_ENTRIES = 200;
const shareCacheByDb = new WeakMap<D1Database, Map<number, ShareCacheEntry>>();

function getShareCacheMap(db: D1Database, create = false): Map<number, ShareCacheEntry> | undefined {
  let map = shareCacheByDb.get(db);
  if (!map && create) {
    map = new Map();
    shareCacheByDb.set(db, map);
  }
  return map;
}

export function clearShareCache(db?: D1Database): void {
  if (db) {
    shareCacheByDb.delete(db);
  }
}

export function registerShareRoutes(router: Router) {
  router.get("/api/shares", ({ env, url }) => listShares(env, url));
  router.post("/api/shares", ({ request, env, user }) => createShare(env, user!.id, request));
  router.get("/api/shares/mine", ({ env, user }) => listMyShares(env, user!.id));
  router.get(/^\/api\/shares\/(\d+)$/, ({ env, ctx, params }: RouteContext) =>
    getShare(env, ctx, Number(params[0])),
  );
  router.delete(/^\/api\/shares\/(\d+)$/, ({ env, user, params }) =>
    deleteShare(env, user!.id, Number(params[0])),
  );
  router.post(/^\/api\/shares\/(\d+)\/save$/, ({ request, env, user, params }) =>
    saveShareAsPlan(env, user!.id, Number(params[0]), request),
  );
}

async function listShares(env: Env, url: URL): Promise<Response> {
  const kind = url.searchParams.get("kind");
  const limit = parseIntSafe(url.searchParams.get("limit"), 30, 1, 100);
  const offset = parseIntSafe(url.searchParams.get("offset"), 0, 0, 100000);

  let sql = `SELECT s.id, s.user_id, s.kind, s.training_id, s.title, s.description,
                    s.class_name, s.trainer, s.box_name, s.plan_title, s.plan_series, s.plan_part,
                    s.session_date, s.view_count, s.save_count, s.created_at,
                    u.display_name AS author_name, u.email AS author_email
             FROM shared_items s
             LEFT JOIN users u ON u.id = s.user_id
             WHERE s.is_deleted = 0`;
  const binds: unknown[] = [];
  if (kind) {
    sql += " AND s.kind = ?";
    binds.push(kind);
  }
  sql += " ORDER BY s.created_at DESC LIMIT ? OFFSET ?";
  binds.push(limit, offset);

  const rows = await env.DB.prepare(sql).bind(...binds).all<any>();
  const items = (rows.results || []).map((r) => ({
    ...r,
    author_name: r.author_name || (r.author_email || "").split("@")[0] || "匿名",
  }));
  return json({ items });
}

async function listMyShares(env: Env, userId: string): Promise<Response> {
  const rows = await env.DB.prepare(
    `SELECT id, kind, training_id, title, description, class_name, trainer, box_name,
            plan_title, plan_series, plan_part, session_date,
            view_count, save_count, created_at
     FROM shared_items
     WHERE user_id=? AND is_deleted=0
     ORDER BY created_at DESC`,
  ).bind(userId).all();
  return json({ items: rows.results || [] });
}

async function createShare(env: Env, userId: string, request: Request): Promise<Response> {
  const body = await readJsonBody<{ training_id?: unknown; title?: unknown; description?: unknown }>(request);
  const trainingId = Number(body.training_id);
  const title = String(body.title || "").trim().slice(0, 100);
  const description = String(body.description || "").trim().slice(0, 500) || null;

  if (!trainingId) return errorJson("training_id_required", 400);
  if (!title) return errorJson("title_required", 400);

  const s = await env.DB.prepare(
    `SELECT training_id, date, class_name, trainer, box_name,
            plan_title, plan_series, plan_part, has_detail, training_type_label, order_type, source
     FROM sessions WHERE user_id=? AND training_id=?`,
  ).bind(userId, trainingId).first<any>();
  if (!s) return errorJson("session_not_found", 404);

  const isPT = s.training_type_label === "私教" || s.order_type === 20;
  const isSelf =
    s.training_type_label === "自训" || s.source === "self-runner" || s.source === "self-manual";
  const kind = isPT ? "pt_session" : isSelf ? "self_training" : "group_class";

  if ((isPT || isSelf) && !s.has_detail) {
    return errorJson("no_detail", 400, { message: "该场次无完整动作数据，无法分享" });
  }

  const exists = await env.DB.prepare(
    "SELECT id FROM shared_items WHERE user_id=? AND training_id=? AND is_deleted=0",
  ).bind(userId, trainingId).first<{ id: number }>();
  if (exists) return errorJson("already_shared", 400, { message: "该场次已分享过", id: exists.id });

  const r = await env.DB.prepare(
    `INSERT INTO shared_items
      (user_id, kind, training_id, title, description,
       class_name, trainer, box_name, plan_title, plan_series, plan_part, session_date)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) RETURNING id`,
  ).bind(
    userId, kind, trainingId, title, description,
    s.class_name, s.trainer, s.box_name,
    s.plan_title, s.plan_series, s.plan_part, s.date,
  ).first<{ id: number }>();

  return json({ ok: true, id: r?.id, kind });
}

function shareResponseFromEntry(entry: ShareCacheEntry): Record<string, unknown> {
  const out: Record<string, unknown> = {
    id: entry.id,
    kind: entry.kind,
    training_id: entry.training_id,
    title: entry.title,
    description: entry.description,
    class_name: entry.class_name,
    trainer: entry.trainer,
    box_name: entry.box_name,
    plan_title: entry.plan_title,
    plan_series: entry.plan_series,
    plan_part: entry.plan_part,
    session_date: entry.session_date,
    view_count: entry.view_count,
    save_count: entry.save_count,
    created_at: entry.created_at,
    author_id: entry.author_id,
    author_name: entry.author_name,
  };
  if (entry.modules) {
    out.modules = entry.modules;
    out.goal_parts = entry.goal_parts || [];
  } else if (entry.modules_error) {
    out.modules_error = entry.modules_error;
  }
  return out;
}

async function getShare(env: Env, ctx: ExecutionContext, id: number): Promise<Response> {
  const now = Date.now();
  const cacheMap = getShareCacheMap(env.DB, false);
  const cached = cacheMap?.get(id);
  if (cached && cached.expiresAt > now) {
    cached.view_count += 1;
    ctx.waitUntil(
      env.DB.prepare("UPDATE shared_items SET view_count=view_count+1 WHERE id=?").bind(id).run().catch(() => {}),
    );
    return json(shareResponseFromEntry(cached));
  }
  if (cached) {
    cacheMap!.delete(id);
  }

  const s = await env.DB.prepare(
    `SELECT s.*, u.display_name AS author_name, u.email AS author_email
     FROM shared_items s
     LEFT JOIN users u ON u.id = s.user_id
     WHERE s.id=? AND s.is_deleted=0`,
  ).bind(id).first<any>();
  if (!s) return errorJson("not_found", 404);

  // 非阻塞浏览计数
  ctx.waitUntil(
    env.DB.prepare("UPDATE shared_items SET view_count=view_count+1 WHERE id=?").bind(id).run().catch(() => {}),
  );

  const entry: ShareCacheEntry = {
    id: s.id,
    kind: s.kind,
    training_id: s.training_id,
    title: s.title,
    description: s.description,
    class_name: s.class_name,
    trainer: s.trainer,
    box_name: s.box_name,
    plan_title: s.plan_title,
    plan_series: s.plan_series,
    plan_part: s.plan_part,
    session_date: s.session_date,
    view_count: Number(s.view_count || 0) + 1,
    save_count: Number(s.save_count || 0),
    created_at: s.created_at,
    author_id: s.user_id,
    author_name: s.author_name || (s.author_email || "").split("@")[0] || "匿名",
    expiresAt: now + SHARE_CACHE_TTL_MS,
  };

  if ((s.kind === "pt_session" || s.kind === "self_training") && s.training_id) {
    const built = await loadSessionPlanData(env, s.user_id, s.training_id, {
      includeHistoricalMax: false,
      includeCue: false,
    });
    if (built.ok) {
      entry.modules = built.modules;
      entry.goal_parts = built.goalParts;
    } else {
      entry.modules_error = built.error;
      entry.modules_message = built.message;
    }
  }

  const writeMap = getShareCacheMap(env.DB, true)!;
  if (writeMap.size >= SHARE_CACHE_MAX_ENTRIES && !writeMap.has(id)) {
    const oldest = writeMap.keys().next().value;
    if (oldest !== undefined) writeMap.delete(oldest);
  }
  writeMap.set(id, entry);

  return json(shareResponseFromEntry(entry));
}

async function deleteShare(env: Env, userId: string, id: number): Promise<Response> {
  const owned = await env.DB.prepare(
    "SELECT id FROM shared_items WHERE id=? AND user_id=? AND is_deleted=0",
  ).bind(id, userId).first();
  if (!owned) return errorJson("not_found_or_forbidden", 404);

  await env.DB.prepare(
    "UPDATE shared_items SET is_deleted=1, updated_at=datetime('now') WHERE id=?",
  ).bind(id).run();
  getShareCacheMap(env.DB, false)?.delete(id);
  return json({ ok: true });
}

async function saveShareAsPlan(env: Env, userId: string, shareId: number, request: Request): Promise<Response> {
  const body = await readJsonBody<{ name?: unknown }>(request);
  const customName = String(body.name || "").trim();

  const now = Date.now();
  const cacheMap = getShareCacheMap(env.DB, false);
  const cached = cacheMap?.get(shareId);
  const validCache = cached && cached.expiresAt > now ? cached : null;

  let shareTitle: string;
  let shareDesc: string | null;
  let modules: SessionPlanModule[];
  let goalParts: string[];

  if (validCache) {
    if (validCache.kind !== "pt_session" && validCache.kind !== "self_training") {
      return errorJson("not_savable", 400, { message: "团课不能抄课，只能查看简介" });
    }
    if (!validCache.training_id) return errorJson("no_training_id", 400);
    if (validCache.modules && validCache.goal_parts) {
      shareTitle = validCache.title;
      shareDesc = validCache.description;
      modules = validCache.modules;
      goalParts = validCache.goal_parts;
    } else if (validCache.modules_error) {
      return errorJson(validCache.modules_error, 400, { message: validCache.modules_message });
    } else {
      const built = await loadSessionPlanData(env, validCache.author_id, validCache.training_id, {
        includeHistoricalMax: false,
        includeCue: false,
      });
      if (!built.ok) return errorJson(built.error, 400, { message: built.message });
      shareTitle = validCache.title;
      shareDesc = validCache.description;
      modules = built.modules;
      goalParts = built.goalParts;
    }
  } else {
    const s = await env.DB.prepare(
      `SELECT id, user_id AS author_id, kind, training_id, title, plan_title, plan_part, session_date, description
       FROM shared_items WHERE id=? AND is_deleted=0`,
    ).bind(shareId).first<any>();
    if (!s) return errorJson("not_found", 404);
    if (s.kind !== "pt_session" && s.kind !== "self_training") {
      return errorJson("not_savable", 400, { message: "团课不能抄课，只能查看简介" });
    }
    if (!s.training_id) return errorJson("no_training_id", 400);

    const built = await loadSessionPlanData(env, s.author_id, s.training_id, {
      includeHistoricalMax: false,
      includeCue: false,
    });
    if (!built.ok) {
      return errorJson(built.error, 400, { message: built.message });
    }
    shareTitle = s.title;
    shareDesc = s.description;
    modules = built.modules;
    goalParts = built.goalParts;
  }

  const name = customName || shareTitle;
  const reasoning = `抄自广场分享：${shareTitle}${shareDesc ? ` · ${shareDesc}` : ""}`;

  const r = await env.DB.prepare(
    `INSERT INTO workout_plans
      (user_id, name, stage, stage_name, goal_parts, duration_min, source, reasoning, modules_json)
     VALUES (?, ?, ?, ?, ?, ?, 'from_share', ?, ?) RETURNING id`,
  ).bind(
    userId,
    name,
    null,
    null,
    JSON.stringify(goalParts),
    null,
    reasoning,
    JSON.stringify(modules),
  ).first<{ id: number }>();

  await env.DB.prepare("UPDATE shared_items SET save_count=save_count+1 WHERE id=?").bind(shareId).run();
  if (validCache) {
    validCache.save_count += 1;
  }

  return json({ ok: true, plan_id: r?.id });
}
