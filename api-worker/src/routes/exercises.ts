/**
 * 动作库与枚举查询路由（/api/exercises*, /api/muscles, /api/equipment）
 */
import type { Env } from "../env";
import { inflateExercise } from "../lib/domain";
import { errorJson, json, parseIntSafe, parseList, safeJson } from "../lib/http";
import type { RouteContext, Router } from "../lib/router";

export function registerExerciseRoutes(router: Router) {
  router.get("/api/exercises", listExercises);
  router.get(/^\/api\/exercises\/(\d+)$/, exerciseDetail);
  router.get("/api/muscles", ({ env }) => enumStat(env, "primary_muscles", "muscles"));
  router.get("/api/equipment", ({ env }) => enumStat(env, "equipment", "equipment"));
}

async function listExercises({ env, url }: RouteContext): Promise<Response> {
  const q = url.searchParams.get("q");
  const muscles = parseList(url.searchParams.get("muscle"));
  const equipment = parseList(url.searchParams.get("equipment"));
  const movements = parseList(url.searchParams.get("movement"));
  const categories = parseList(url.searchParams.get("category"));
  const difficulties = parseList(url.searchParams.get("difficulty")).map(Number).filter((n) => !Number.isNaN(n));
  const limit = parseIntSafe(url.searchParams.get("limit"), 50, 1, 200);
  const offset = parseIntSafe(url.searchParams.get("offset"), 0, 0, 100000);
  const sort = url.searchParams.get("sort") || "occurrences";

  const wheres: string[] = [];
  const binds: unknown[] = [];
  if (q) {
    wheres.push("name LIKE ?");
    binds.push(`%${q}%`);
  }
  if (movements.length) {
    wheres.push(`movement_pattern IN (${movements.map(() => "?").join(",")})`);
    binds.push(...movements);
  }
  if (categories.length) {
    wheres.push(`category IN (${categories.map(() => "?").join(",")})`);
    binds.push(...categories);
  }
  if (difficulties.length) {
    wheres.push(`difficulty IN (${difficulties.map(() => "?").join(",")})`);
    binds.push(...difficulties);
  }
  for (const m of muscles) {
    wheres.push(
      "(EXISTS(SELECT 1 FROM json_each(primary_muscles) WHERE value=?) OR EXISTS(SELECT 1 FROM json_each(secondary_muscles) WHERE value=?))",
    );
    binds.push(m, m);
  }
  for (const e of equipment) {
    wheres.push("EXISTS(SELECT 1 FROM json_each(equipment) WHERE value=?)");
    binds.push(e);
  }

  const whereSql = wheres.length ? `WHERE ${wheres.join(" AND ")}` : "";
  const orderMap: Record<string, string> = {
    occurrences: "total_occurrences DESC, name ASC",
    name: "name ASC",
    difficulty: "difficulty ASC, total_occurrences DESC",
  };
  const orderSql = orderMap[sort] || orderMap.occurrences;

  const countRow = await env.DB.prepare(`SELECT COUNT(*) AS n FROM exercises ${whereSql}`)
    .bind(...binds).first<{ n: number }>();
  const rows = await env.DB.prepare(
    `SELECT motion_id AS id, name, image, image_origin, unit, root_id,
            total_occurrences, first_seen_date, last_seen_date,
            primary_muscles, secondary_muscles, equipment, movement_pattern, category, difficulty, unilateral
     FROM exercises ${whereSql}
     ORDER BY ${orderSql} LIMIT ? OFFSET ?`,
  ).bind(...binds, limit, offset).all<Record<string, unknown>>();

  return json({
    total: countRow?.n ?? 0,
    limit,
    offset,
    items: (rows.results || []).map(inflateExercise),
  });
}

async function exerciseDetail({ env, targetUserId, params }: RouteContext): Promise<Response> {
  const motionId = Number(params[0]);
  const ex = await env.DB.prepare("SELECT * FROM exercises WHERE motion_id=?")
    .bind(motionId).first<Record<string, unknown>>();
  if (!ex) return errorJson("not_found", 404);

  const history = await env.DB.prepare(
    `SELECT am.date, am.max_rm_kg, am.max_reps, am.first_set_interval,
            s.plan_title, s.training_type_label, s.trainer,
            (SELECT json_group_array(json_object('rm_kg',rm_kg,'times',times,'second',second,'interval_raw',interval_raw,'required',required))
             FROM action_sets WHERE action_motion_id=am.id ORDER BY data_order) AS sets_json
     FROM action_motions am JOIN sessions s ON s.user_id=am.user_id AND s.training_id=am.training_id
     WHERE am.user_id=? AND am.motion_id=?
     ORDER BY am.date DESC LIMIT 200`,
  ).bind(targetUserId!, motionId).all<any>();

  return json({
    exercise: inflateExercise(ex),
    history: (history.results || []).map((h) => ({ ...h, sets: safeJson(h.sets_json) })),
  });
}

async function enumStat(env: Env, col: "primary_muscles" | "equipment", key: string): Promise<Response> {
  const rows = await env.DB.prepare(
    `SELECT value AS name, COUNT(*) AS n
     FROM exercises, json_each(exercises.${col})
     WHERE exercises.${col} IS NOT NULL
     GROUP BY value ORDER BY n DESC`,
  ).all();
  return json({ [key]: rows.results || [] });
}
