/**
 * 训练历史场次查询路由（/api/sessions, /api/sessions/:trainingId，支持负数自训 ID）
 */
import { invalidateUserAnalyticsCache } from "../lib/analytics-cache";
import { batchChunked } from "../lib/db";
import { errorJson, json, parseIntSafe, readJsonBody, safeJson } from "../lib/http";
import { buildSessionMuscles3D } from "../lib/muscle-3d";
import type { RouteContext, Router } from "../lib/router";
import { classifyEffectiveSetType } from "../lib/volume-engine";
import { generateSessionDebrief } from "../services/debrief";
import {
  addMinutesBjt,
  canAccessPersonalHealth,
  fetchSessionWorkoutHr,
  isGHealthConfigured,
  normalizeBjtTimestamp,
  type WorkoutHrResolution,
} from "../services/g-health";

const VALID_SET_TYPES = new Set(["working", "warmup", "dropset", "superset", "other"]);
const VALID_HR_RESOLUTIONS = new Set(["5s", "15s", "30s", "60s"]);

export function registerSessionRoutes(router: Router) {
  router.get("/api/sessions", listSessions);
  router.get(/^\/api\/sessions\/(-?\d+)\/heart-rate$/, sessionHeartRate);
  router.get(/^\/api\/sessions\/(-?\d+)\/debrief$/, ({ env, user, targetUserId, params }) =>
    generateSessionDebrief(env, targetUserId!, Number(params[0]), {
      canUseHealth: canAccessPersonalHealth(user, targetUserId),
    }),
  );
  router.patch(/^\/api\/sessions\/(-?\d+)\/sets\/classify$/, classifySessionSets);
  router.get(/^\/api\/sessions\/(-?\d+)$/, sessionDetail);
}

async function sessionHeartRate({ env, url, user, targetUserId, params }: RouteContext): Promise<Response> {
  if (!canAccessPersonalHealth(user, targetUserId) || !isGHealthConfigured(env)) {
    return json({ available: false }, 200, { "cache-control": "private, max-age=60" });
  }

  const tid = Number(params[0]);
  const resParam = (url.searchParams.get("resolution") || "15s").trim();
  if (!VALID_HR_RESOLUTIONS.has(resParam)) {
    return errorJson("invalid_resolution", 400, { message: "resolution 须为 5s / 15s / 30s / 60s" });
  }

  const sess = await env.DB.prepare(
    "SELECT start_time, end_time, date FROM sessions WHERE user_id=? AND training_id=?",
  ).bind(targetUserId!, tid).first<{ start_time: string | null; end_time: string | null; date: string }>();

  if (!sess) return errorJson("not_found", 404);
  if (!sess.start_time) {
    return json({ available: false, reason: "missing_start_time" }, 200, { "cache-control": "no-store" });
  }

  const start = normalizeBjtTimestamp(sess.date, sess.start_time);
  const effectiveEnd = sess.end_time
    ? normalizeBjtTimestamp(sess.date, sess.end_time)
    : addMinutesBjt(start, 60);
  if (!start || !effectiveEnd || effectiveEnd <= start) {
    return json({ available: false, reason: "invalid_time_window" });
  }

  const hr = await fetchSessionWorkoutHr(env, {
    date: sess.date,
    startTime: sess.start_time,
    endTime: sess.end_time,
    resolution: resParam as WorkoutHrResolution,
  });
  if (!hr) {
    return json({ available: false, reason: "upstream_unavailable" }, 200, { "cache-control": "no-store" });
  }

  const { windowEstimated, windowCalibrated, ...hrRest } = hr;
  const hasSamples = (hrRest.summary?.sampleCount ?? 0) > 0;
  return json(
    {
      available: true,
      training_id: tid,
      window_estimated: windowEstimated,
      window_calibrated: windowCalibrated,
      ...hrRest,
    },
    200,
    { "cache-control": hasSamples ? "private, max-age=300" : "no-store" },
  );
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

  let countRes: any;
  let rowsRes: any;
  try {
    [countRes, rowsRes] = await env.DB.batch([
      env.DB.prepare(`SELECT COUNT(*) AS n FROM sessions ${whereSql}`).bind(...binds),
      env.DB.prepare(
        `SELECT training_id, start_time, end_time, date, month, box_name, class_name, trainer,
                training_type, training_type_label, order_type,
                plan_title, plan_series, plan_goal, plan_part, plan_load_type,
                plan_training_stage, has_detail,
                cycle_id, cycle_day_index, cycle_round
         FROM sessions ${whereSql}
         ORDER BY start_time DESC LIMIT ? OFFSET ?`,
      ).bind(...binds, limit, offset),
    ]);
  } catch (e: unknown) {
    const msg = e instanceof Error ? e.message : String(e);
    if (!/no such column/i.test(msg)) throw e;
    [countRes, rowsRes] = await env.DB.batch([
      env.DB.prepare(`SELECT COUNT(*) AS n FROM sessions ${whereSql}`).bind(...binds),
      env.DB.prepare(
        `SELECT training_id, start_time, end_time, date, month, box_name, class_name, trainer,
                training_type, training_type_label, order_type,
                plan_title, plan_series, plan_goal, plan_part, plan_load_type,
                plan_training_stage, has_detail
         FROM sessions ${whereSql}
         ORDER BY start_time DESC LIMIT ? OFFSET ?`,
      ).bind(...binds, limit, offset),
    ]);
  }

  const countRow = (countRes.results?.[0] as { n: number } | undefined) ?? null;
  return json({ total: countRow?.n ?? 0, limit, offset, items: rowsRes.results || [] });
}

async function classifySessionSets({ request, env, targetUserId, params }: RouteContext): Promise<Response> {
  const userId = targetUserId!;
  const tid = Number(params[0]);
  const body = await readJsonBody<{ updates?: { set_id?: unknown; set_type?: unknown }[] }>(request);

  if (!Array.isArray(body.updates) || body.updates.length === 0) {
    return errorJson("updates_required", 400, { message: "请提供至少一条组类型修正记录" });
  }

  const normalized: { set_id: number; set_type: string }[] = [];
  for (const item of body.updates.slice(0, 200)) {
    const setId = Number(item?.set_id);
    const setType = typeof item?.set_type === "string" ? item.set_type.trim() : "";
    if (!Number.isInteger(setId) || setId <= 0 || !VALID_SET_TYPES.has(setType)) {
      return errorJson("invalid_update", 400, {
        message: "set_id 须为正整数且 set_type 须为 working/warmup/dropset/superset/other",
      });
    }
    normalized.push({ set_id: setId, set_type: setType });
  }

  const sess = await env.DB.prepare(
    "SELECT training_id FROM sessions WHERE user_id=? AND training_id=?",
  ).bind(userId, tid).first<{ training_id: number }>();
  if (!sess) return errorJson("not_found", 404);

  const stmts = normalized.map((u) => {
    if (u.set_type === "working") {
      return env.DB.prepare(
        `UPDATE action_sets
         SET set_type=?,
             technique_tag=CASE WHEN technique_tag IS NULL OR technique_tag='' THEN 'manual_working' ELSE technique_tag END
         WHERE id=? AND user_id=?
           AND action_motion_id IN (
             SELECT id FROM action_motions WHERE user_id=? AND training_id=?
           )`,
      ).bind(u.set_type, u.set_id, userId, userId, tid);
    }
    return env.DB.prepare(
      `UPDATE action_sets
       SET set_type=?,
           technique_tag=CASE WHEN technique_tag='manual_working' THEN NULL ELSE technique_tag END
       WHERE id=? AND user_id=?
         AND action_motion_id IN (
           SELECT id FROM action_motions WHERE user_id=? AND training_id=?
         )`,
    ).bind(u.set_type, u.set_id, userId, userId, tid);
  });

  const results = await batchChunked(env.DB, stmts);
  const updated = results.reduce((acc, r) => acc + (Number(r.meta?.changes) || 0), 0);

  await invalidateUserAnalyticsCache(env, userId);

  return json({
    ok: true,
    training_id: tid,
    updated,
  });
}

async function sessionDetail({ env, targetUserId, params }: RouteContext): Promise<Response> {
  const userId = targetUserId!;
  const tid = Number(params[0]);

  const commonTail = [
    env.DB.prepare(
      "SELECT body_part, level FROM session_body_load WHERE user_id=? AND training_id=? ORDER BY CASE level WHEN 'high' THEN 0 WHEN 'mid' THEN 1 ELSE 2 END",
    ).bind(userId, tid),
    env.DB.prepare(
      "SELECT id, data_order, module_name FROM modules WHERE user_id=? AND training_id=? ORDER BY data_order",
    ).bind(userId, tid),
    env.DB.prepare(
      "SELECT id, module_id, data_order, group_name, load_type, disabled FROM load_groups WHERE user_id=? AND training_id=? ORDER BY data_order",
    ).bind(userId, tid),
    env.DB.prepare(
      `SELECT am.id, am.module_id, am.load_group_id, am.data_order, am.motion_id, am.max_rm_kg, am.max_reps, am.first_set_interval,
              e.name AS motion_name, e.image AS motion_image, e.unit, e.category, e.unilateral,
              e.primary_muscles, e.secondary_muscles
       FROM action_motions am JOIN exercises e ON e.motion_id = am.motion_id
       WHERE am.user_id=? AND am.training_id=?
       ORDER BY am.data_order`,
    ).bind(userId, tid),
  ];

  let batchRes: any[];
  try {
    batchRes = await env.DB.batch<any>([
      env.DB.prepare(
        `SELECT training_id, user_id, start_time, end_time, date, month, box_name, class_name, trainer,
                training_type, training_type_label, order_type, order_id, checkin, has_detail,
                plan_id, plan_title, plan_image, plan_series, plan_goal, plan_part, plan_load_type,
                plan_training_stage, plan_training_total, plan_finish_count, detail_photo, source, synced_at,
                cycle_id, cycle_day_index, cycle_round, readiness_json, post_feedback_json
         FROM sessions WHERE user_id=? AND training_id=?`,
      ).bind(userId, tid),
      ...commonTail,
      env.DB.prepare(
        `SELECT act.id, act.action_motion_id, act.data_order, act.required, act.alternate, act.rm_kg, act.times, act.second, act.interval_raw,
                act.set_type, act.rir, act.technique_tag
         FROM action_motions am
         JOIN action_sets act ON act.action_motion_id = am.id
         WHERE am.user_id=? AND am.training_id=?
         ORDER BY act.action_motion_id, act.data_order`,
      ).bind(userId, tid),
    ]);
  } catch (e: unknown) {
    const msg = e instanceof Error ? e.message : String(e);
    if (!/no such column/i.test(msg)) throw e;
    batchRes = await env.DB.batch<any>([
      env.DB.prepare(
        `SELECT training_id, user_id, start_time, end_time, date, month, box_name, class_name, trainer,
                training_type, training_type_label, order_type, order_id, checkin, has_detail,
                plan_id, plan_title, plan_image, plan_series, plan_goal, plan_part, plan_load_type,
                plan_training_stage, plan_training_total, plan_finish_count, detail_photo, source, synced_at
         FROM sessions WHERE user_id=? AND training_id=?`,
      ).bind(userId, tid),
      ...commonTail,
      env.DB.prepare(
        `SELECT act.id, act.action_motion_id, act.data_order, act.required, act.alternate, act.rm_kg, act.times, act.second, act.interval_raw
         FROM action_motions am
         JOIN action_sets act ON act.action_motion_id = am.id
         WHERE am.user_id=? AND am.training_id=?
         ORDER BY act.action_motion_id, act.data_order`,
      ).bind(userId, tid),
    ]);
  }

  const [sessRes, body, modules, loadGroups, actions, sets] = batchRes;

  const s = sessRes.results?.[0];
  if (!s) return errorJson("not_found", 404);

  const sessionOut = {
    ...s,
    ...(s.readiness_json !== undefined ? { readiness: safeJson(s.readiness_json) } : {}),
    ...(s.post_feedback_json !== undefined ? { post_feedback: safeJson(s.post_feedback_json) } : {}),
  };

  const modNameById = new Map<number, string>();
  for (const m of modules.results || []) modNameById.set(Number(m.id), String(m.module_name || ""));
  const lgGroupNameById = new Map<number, string | null>();
  for (const l of loadGroups.results || []) lgGroupNameById.set(Number(l.id), l.group_name ?? null);
  const amMetaById = new Map<number, { moduleName: string; groupName: string | null; motionName: string; category: string | null }>();
  for (const a of actions.results || []) {
    amMetaById.set(Number(a.id), {
      moduleName: modNameById.get(Number(a.module_id)) || "",
      groupName: lgGroupNameById.get(Number(a.load_group_id)) ?? null,
      motionName: String(a.motion_name || ""),
      category: a.category ?? null,
    });
  }

  const setsByAM = new Map<number, any[]>();
  for (const row of sets.results || []) {
    const amMeta = amMetaById.get(Number(row.action_motion_id));
    const effectiveType = classifyEffectiveSetType({
      explicitSetType: row.set_type,
      techniqueTag: row.technique_tag,
      source: s.source,
      moduleName: amMeta?.moduleName,
      groupName: amMeta?.groupName,
      exerciseName: amMeta?.motionName,
      category: amMeta?.category,
    });
    if (!setsByAM.has(row.action_motion_id)) setsByAM.set(row.action_motion_id, []);
    setsByAM.get(row.action_motion_id)!.push({
      ...row,
      set_type: effectiveType,
      raw_set_type: row.set_type || "working",
      rir: row.rir ?? null,
      technique_tag: row.technique_tag ?? null,
    });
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
  const modsOut = (modules.results || []).map((m: any) => ({
    ...m,
    load_groups: lgsByModule.get(m.id) || [],
  }));

  const allActionRows = (actions.results || []).map((a: any) => {
    const amSets = setsByAM.get(a.id) || [];
    const workingSets = amSets.filter((st: any) => st.set_type !== "warmup").length;
    return {
      primary_muscles: (a.primary_muscles ?? null) as string | null,
      secondary_muscles: (a.secondary_muscles ?? null) as string | null,
      motion_name: (a.motion_name ?? null) as string | null,
      working_sets: workingSets,
    };
  });
  const activeActionRows = allActionRows.filter((r: any) => r.working_sets > 0);
  const muscles3d = buildSessionMuscles3D({
    date: String(s.date || ""),
    actionRows: activeActionRows.length > 0 ? activeActionRows : allActionRows,
    bodyLoadRows: (body.results || []) as Array<{ body_part: string; level: string }>,
    planPart: s.plan_part ?? null,
  });

  return json({
    session: sessionOut,
    body_load: body.results || [],
    modules: modsOut,
    muscles_3d: muscles3d,
  });
}
