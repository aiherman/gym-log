/**
 * 动作库与枚举查询路由（/api/exercises*, /api/muscles, /api/equipment）
 */
import type { D1Database } from "../env";
import { inflateExercise } from "../lib/domain";
import { errorJson, json, parseIntSafe, parseList } from "../lib/http";
import type { RouteContext, Router } from "../lib/router";

export interface EnumStatItem {
  name: string;
  n: number;
}

export interface ExerciseCatalogResponse {
  total: number;
  items: Record<string, unknown>[];
  muscles: EnumStatItem[];
  equipment: EnumStatItem[];
}

const ENUM_TTL_MS = 5 * 60 * 1000;
let enumCacheEpoch = 0;
const enumCacheByDb = new WeakMap<
  D1Database,
  Map<string, { value: EnumStatItem[]; expiresAt: number; epoch: number }>
>();
const catalogCacheByDb = new WeakMap<
  D1Database,
  { value: ExerciseCatalogResponse; expiresAt: number; epoch: number }
>();

export function clearExerciseEnumCache(): void {
  enumCacheEpoch++;
}

export function registerExerciseRoutes(router: Router) {
  router.get("/api/exercises", listExercises);
  router.get("/api/exercises/catalog", exerciseCatalog);
  router.get(/^\/api\/exercises\/(\d+)$/, exerciseDetail);
  router.get("/api/muscles", async ({ env }) =>
    json({ muscles: await getMuscleStats(env) }, 200, { "cache-control": "private, max-age=300" }),
  );
  router.get("/api/equipment", async ({ env }) =>
    json({ equipment: await getEquipmentStats(env) }, 200, { "cache-control": "private, max-age=300" }),
  );
}

async function exerciseCatalog({ env }: RouteContext): Promise<Response> {
  const catalog = await getExerciseCatalog(env);
  return json(catalog, 200, { "cache-control": "private, max-age=300" });
}

export async function getExerciseCatalog(env: { DB: D1Database }): Promise<ExerciseCatalogResponse> {
  const now = Date.now();
  const hit = catalogCacheByDb.get(env.DB);
  if (hit && hit.epoch === enumCacheEpoch && hit.expiresAt > now) {
    return hit.value;
  }

  const rows = await env.DB.prepare(
    `SELECT motion_id AS id, name, image, image_origin, unit, root_id,
            total_occurrences, first_seen_date, last_seen_date,
            primary_muscles, secondary_muscles, equipment, movement_pattern, category, difficulty, unilateral
     FROM exercises
     ORDER BY total_occurrences DESC, name ASC`,
  ).all<Record<string, unknown>>();

  const items = (rows.results || []).map(inflateExercise);
  const muscleCounts = new Map<string, number>();
  const equipCounts = new Map<string, number>();

  for (const item of items) {
    if (Array.isArray(item.primary_muscles)) {
      for (const m of item.primary_muscles) {
        if (typeof m === "string" && m) {
          muscleCounts.set(m, (muscleCounts.get(m) || 0) + 1);
        }
      }
    }
    if (Array.isArray(item.equipment)) {
      for (const eq of item.equipment) {
        if (typeof eq === "string" && eq) {
          equipCounts.set(eq, (equipCounts.get(eq) || 0) + 1);
        }
      }
    }
  }

  const muscles: EnumStatItem[] = [...muscleCounts.entries()]
    .map(([name, n]) => ({ name, n }))
    .sort((a, b) => b.n - a.n);
  const equipment: EnumStatItem[] = [...equipCounts.entries()]
    .map(([name, n]) => ({ name, n }))
    .sort((a, b) => b.n - a.n);

  const catalog: ExerciseCatalogResponse = {
    total: items.length,
    items,
    muscles,
    equipment,
  };

  const expiresAt = now + ENUM_TTL_MS;
  catalogCacheByDb.set(env.DB, { value: catalog, expiresAt, epoch: enumCacheEpoch });

  let dbMap = enumCacheByDb.get(env.DB);
  if (!dbMap) {
    dbMap = new Map();
    enumCacheByDb.set(env.DB, dbMap);
  }
  dbMap.set("primary_muscles", { value: muscles, expiresAt, epoch: enumCacheEpoch });
  dbMap.set("equipment", { value: equipment, expiresAt, epoch: enumCacheEpoch });

  return catalog;
}

export async function getMuscleStats(env: { DB: D1Database }): Promise<EnumStatItem[]> {
  return getCachedEnumStat(env, "primary_muscles");
}

export async function getEquipmentStats(env: { DB: D1Database }): Promise<EnumStatItem[]> {
  return getCachedEnumStat(env, "equipment");
}

async function getCachedEnumStat(
  env: { DB: D1Database },
  col: "primary_muscles" | "equipment",
): Promise<EnumStatItem[]> {
  const now = Date.now();
  let dbMap = enumCacheByDb.get(env.DB);
  if (!dbMap) {
    dbMap = new Map();
    enumCacheByDb.set(env.DB, dbMap);
  }
  const hit = dbMap.get(col);
  if (hit && hit.epoch === enumCacheEpoch && hit.expiresAt > now) {
    return hit.value;
  }

  const rows = await env.DB.prepare(
    `SELECT value AS name, COUNT(*) AS n
     FROM exercises, json_each(exercises.${col})
     WHERE exercises.${col} IS NOT NULL
     GROUP BY value ORDER BY n DESC`,
  ).all<EnumStatItem>();

  const list = rows.results || [];
  dbMap.set(col, { value: list, expiresAt: now + ENUM_TTL_MS, epoch: enumCacheEpoch });
  return list;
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

  const [countRes, rowsRes] = await env.DB.batch<Record<string, unknown>>([
    env.DB.prepare(`SELECT COUNT(*) AS n FROM exercises ${whereSql}`).bind(...binds),
    env.DB.prepare(
      `SELECT motion_id AS id, name, image, image_origin, unit, root_id,
              total_occurrences, first_seen_date, last_seen_date,
              primary_muscles, secondary_muscles, equipment, movement_pattern, category, difficulty, unilateral
       FROM exercises ${whereSql}
       ORDER BY ${orderSql} LIMIT ? OFFSET ?`,
    ).bind(...binds, limit, offset),
  ]);

  const countRow = (countRes.results?.[0] as { n: number } | undefined) ?? null;
  return json({
    total: countRow?.n ?? 0,
    limit,
    offset,
    items: (rowsRes.results || []).map(inflateExercise),
  });
}

async function exerciseDetail({ env, targetUserId, params }: RouteContext): Promise<Response> {
  const motionId = Number(params[0]);
  const userId = targetUserId!;
  const [exRes, histRes, setsRes] = await env.DB.batch<Record<string, unknown>>([
    env.DB.prepare("SELECT * FROM exercises WHERE motion_id=?").bind(motionId),
    env.DB.prepare(
      `SELECT am.id, am.date, am.max_rm_kg, am.max_reps, am.first_set_interval,
              s.plan_title, s.training_type_label, s.trainer
       FROM action_motions am JOIN sessions s ON s.user_id=am.user_id AND s.training_id=am.training_id
       WHERE am.user_id=? AND am.motion_id=?
       ORDER BY am.date DESC LIMIT 200`,
    ).bind(userId, motionId),
    env.DB.prepare(
      `SELECT action_motion_id, rm_kg, times, second, interval_raw, required
       FROM action_sets
       WHERE user_id=? AND motion_id=?
       ORDER BY action_motion_id, data_order`,
    ).bind(userId, motionId),
  ]);

  const ex = exRes.results?.[0];
  if (!ex) return errorJson("not_found", 404);

  const setsByAM = new Map<number, any[]>();
  for (const row of (setsRes.results || []) as any[]) {
    if (!setsByAM.has(row.action_motion_id)) setsByAM.set(row.action_motion_id, []);
    setsByAM.get(row.action_motion_id)!.push({
      rm_kg: row.rm_kg,
      times: row.times,
      second: row.second,
      interval_raw: row.interval_raw,
      required: row.required,
    });
  }

  return json({
    exercise: inflateExercise(ex),
    history: (histRes.results || []).map(({ id, ...h }: any) => ({
      ...h,
      sets: setsByAM.get(Number(id)) || [],
    })),
  });
}
