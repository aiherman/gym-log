/**
 * 训练历史场次查询路由（/api/sessions, /api/sessions/:trainingId，支持负数自训 ID）
 */
import { errorJson, json, parseIntSafe } from "../lib/http";
import type { RouteContext, Router } from "../lib/router";
import { generateSessionDebrief } from "../services/debrief";

export function registerSessionRoutes(router: Router) {
  router.get("/api/sessions", listSessions);
  router.get(/^\/api\/sessions\/(-?\d+)\/debrief$/, ({ env, targetUserId, params }) =>
    generateSessionDebrief(env, targetUserId!, Number(params[0])),
  );
  router.get(/^\/api\/sessions\/(-?\d+)$/, sessionDetail);
}

async function listSessions({ env, url, targetUserId }: RouteContext): Promise<Response> {
  const from = url.searchParams.get("from");
  const to = url.searchParams.get("to");
  const part = url.searchParams.get("part");
  const type = url.searchParams.get("type");
  const limit = parseIntSafe(url.searchParams.get("limit"), 50, 1, 200);
  const offset = parseIntSafe(url.searchParams.get("offset"), 0, 0, 100000);

  const wheres: string[] = ["user_id=?"];
  const binds: unknown[] = [targetUserId!];
  if (from) { wheres.push("date >= ?"); binds.push(from); }
  if (to) { wheres.push("date <= ?"); binds.push(to); }
  if (part) { wheres.push("plan_part = ?"); binds.push(part); }
  if (type) { wheres.push("training_type_label = ?"); binds.push(type); }
  const whereSql = `WHERE ${wheres.join(" AND ")}`;

  const countRow = await env.DB.prepare(`SELECT COUNT(*) AS n FROM sessions ${whereSql}`)
    .bind(...binds).first<{ n: number }>();
  const rows = await env.DB.prepare(
    `SELECT training_id, start_time, end_time, date, month, box_name, class_name, trainer,
            training_type, training_type_label, order_type,
            plan_title, plan_series, plan_goal, plan_part, plan_load_type,
            plan_training_stage, has_detail
     FROM sessions ${whereSql}
     ORDER BY start_time DESC LIMIT ? OFFSET ?`,
  ).bind(...binds, limit, offset).all();

  return json({ total: countRow?.n ?? 0, limit, offset, items: rows.results || [] });
}

async function sessionDetail({ env, targetUserId, params }: RouteContext): Promise<Response> {
  const userId = targetUserId!;
  const tid = Number(params[0]);

  const s = await env.DB.prepare("SELECT * FROM sessions WHERE user_id=? AND training_id=?")
    .bind(userId, tid).first<any>();
  if (!s) return errorJson("not_found", 404);

  const [body, modules, loadGroups, actions] = await Promise.all([
    env.DB.prepare(
      "SELECT body_part, level FROM session_body_load WHERE user_id=? AND training_id=? ORDER BY CASE level WHEN 'high' THEN 0 WHEN 'mid' THEN 1 ELSE 2 END",
    ).bind(userId, tid).all(),
    env.DB.prepare(
      "SELECT id, data_order, module_name FROM modules WHERE user_id=? AND training_id=? ORDER BY data_order",
    ).bind(userId, tid).all<any>(),
    env.DB.prepare(
      "SELECT id, module_id, data_order, group_name, load_type FROM load_groups WHERE user_id=? AND training_id=? ORDER BY data_order",
    ).bind(userId, tid).all<any>(),
    env.DB.prepare(
      `SELECT am.id, am.module_id, am.load_group_id, am.data_order, am.motion_id, am.max_rm_kg, am.max_reps, am.first_set_interval,
              e.name AS motion_name, e.image AS motion_image, e.unit
       FROM action_motions am JOIN exercises e ON e.motion_id = am.motion_id
       WHERE am.user_id=? AND am.training_id=?
       ORDER BY am.data_order`,
    ).bind(userId, tid).all<any>(),
  ]);

  const actionList = actions.results || [];
  const amIdSet = new Set<number>(actionList.map((a) => a.id));
  const motionIds = [...new Set<number>(actionList.map((a) => Number(a.motion_id)).filter((n) => Number.isFinite(n)))];

  const setsByAM = new Map<number, any[]>();
  if (motionIds.length > 0 && s.date) {
    const placeholders = motionIds.map(() => "?").join(",");
    const sets = await env.DB.prepare(
      `SELECT action_motion_id, data_order, required, alternate, rm_kg, times, second, interval_raw
       FROM action_sets
       WHERE user_id=? AND motion_id IN (${placeholders}) AND date=?
       ORDER BY action_motion_id, data_order`,
    ).bind(userId, ...motionIds, s.date).all<any>();

    for (const row of sets.results || []) {
      if (!amIdSet.has(row.action_motion_id)) continue;
      if (!setsByAM.has(row.action_motion_id)) setsByAM.set(row.action_motion_id, []);
      setsByAM.get(row.action_motion_id)!.push(row);
    }
  }
  const amsByLG = new Map<number, any[]>();
  for (const a of actions.results || []) {
    if (!amsByLG.has(a.load_group_id)) amsByLG.set(a.load_group_id, []);
    amsByLG.get(a.load_group_id)!.push({ ...a, sets: setsByAM.get(a.id) || [] });
  }
  const lgsByModule = new Map<number, any[]>();
  for (const l of loadGroups.results || []) {
    if (!lgsByModule.has(l.module_id)) lgsByModule.set(l.module_id, []);
    lgsByModule.get(l.module_id)!.push({ ...l, action_motions: amsByLG.get(l.id) || [] });
  }
  const modsOut = (modules.results || []).map((m) => ({
    ...m,
    load_groups: lgsByModule.get(m.id) || [],
  }));

  return json({
    session: s,
    body_load: body.results || [],
    modules: modsOut,
  });
}
