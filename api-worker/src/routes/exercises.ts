/**
 * 动作库、偏好、自定义动作、双进展与枚举查询路由（/api/exercises*, /api/muscles, /api/equipment）
 */
import type { D1Database } from "../env";
import { invalidateUserAnalyticsCache } from "../lib/analytics-cache";
import { inflateExercise, parseJsonArray } from "../lib/domain";
import { errorJson, json, parseIntSafe, parseList, readJsonBody, safeJson } from "../lib/http";
import type { RouteContext, Router } from "../lib/router";
import { classifyEffectiveSetType, isWorkingSetType } from "../lib/volume-engine";
import { calcEstimated1RM } from "./stats";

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

export interface CustomExerciseInput {
  name: string;
  primary_muscles: string[] | string;
  secondary_muscles?: string[] | string;
  equipment?: string[] | string;
  movement_pattern?: string | null;
  category?: string | null;
  difficulty?: number | null;
  unilateral?: boolean | number | null;
  unit?: string | null;
  muscle_length_bias?: string | null;
  resistance_profile?: string | null;
  recovery_cost_tier?: string | null;
}

const VALID_PREF_STATUS = new Set(["core", "favorite", "excluded", "caution"]);
const VALID_LENGTH_BIAS = new Set(["lengthened", "mid", "shortened", "mixed"]);
const VALID_RESISTANCE_PROFILE = new Set(["descending", "constant", "ascending", "nonlinear"]);
const VALID_RECOVERY_COST = new Set(["low", "medium", "high"]);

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
  router.get("/api/exercises/prefs", listExercisePrefs);
  router.put("/api/exercises/prefs", upsertExercisePref);
  router.post("/api/exercises/custom", createCustomExerciseRoute);
  router.get(/^\/api\/exercises\/(-?\d+)\/progression$/, exerciseProgression);
  router.get(/^\/api\/exercises\/(-?\d+)$/, exerciseDetail);
  router.get("/api/muscles", async ({ env }) =>
    json({ muscles: await getMuscleStats(env) }, 200, { "cache-control": "private, max-age=300" }),
  );
  router.get("/api/equipment", async ({ env }) =>
    json({ equipment: await getEquipmentStats(env) }, 200, { "cache-control": "private, max-age=300" }),
  );
}

function inflateExerciseRow(r: Record<string, unknown>): Record<string, unknown> {
  const base = inflateExercise(r) as Record<string, unknown>;
  const out: Record<string, unknown> = {
    ...base,
    motion_id: base.motion_id ?? base.id,
  };
  if (r.fatigue_factors_json !== undefined) {
    out.fatigue_factors = safeJson(r.fatigue_factors_json);
  }
  if (r.indirect_weights_json !== undefined) {
    out.indirect_weights = safeJson(r.indirect_weights_json);
  }
  if (r.caution_joints_json !== undefined) {
    out.caution_joints = parseJsonArray(r.caution_joints_json);
  }
  if (r.exclude_variants !== undefined && r.exclude_variants !== null) {
    out.exclude_variants = Boolean(Number(r.exclude_variants));
  }
  return out;
}

function computeEnumStats(items: Record<string, unknown>[]): {
  muscles: EnumStatItem[];
  equipment: EnumStatItem[];
} {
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

  return {
    muscles: [...muscleCounts.entries()].map(([name, n]) => ({ name, n })).sort((a, b) => b.n - a.n),
    equipment: [...equipCounts.entries()].map(([name, n]) => ({ name, n })).sort((a, b) => b.n - a.n),
  };
}

async function exerciseCatalog({ env, targetUserId }: RouteContext): Promise<Response> {
  const catalog = await getExerciseCatalog(env);
  const visibleItems = catalog.items.filter(
    (item) => !Number(item.is_custom) || item.created_by_user_id === targetUserId,
  );
  if (visibleItems.length === catalog.items.length && !visibleItems.some((item) => Number(item.is_custom))) {
    return json(catalog, 200, { "cache-control": "private, max-age=300" });
  }
  const { muscles, equipment } = computeEnumStats(visibleItems);
  return json(
    {
      total: visibleItems.length,
      items: visibleItems,
      muscles,
      equipment,
    },
    200,
    { "cache-control": "private, max-age=300" },
  );
}

export async function getExerciseCatalog(env: { DB: D1Database }): Promise<ExerciseCatalogResponse> {
  const now = Date.now();
  const hit = catalogCacheByDb.get(env.DB);
  if (hit && hit.epoch === enumCacheEpoch && hit.expiresAt > now) {
    return hit.value;
  }

  let rows: { results?: Record<string, unknown>[] };
  try {
    rows = await env.DB.prepare(
      `SELECT motion_id AS id, motion_id, name, image, image_origin, unit, root_id,
              total_occurrences, first_seen_date, last_seen_date,
              primary_muscles, secondary_muscles, equipment, movement_pattern, category, difficulty, unilateral,
              muscle_length_bias, resistance_profile, profile_estimated, recovery_cost_tier,
              fatigue_factors_json, indirect_weights_json, is_custom, created_by_user_id
       FROM exercises
       ORDER BY total_occurrences DESC, name ASC`,
    ).all<Record<string, unknown>>();
  } catch (e: unknown) {
    const msg = e instanceof Error ? e.message : String(e);
    if (!/no such column/i.test(msg)) throw e;
    rows = await env.DB.prepare(
      `SELECT motion_id AS id, name, image, image_origin, unit, root_id,
              total_occurrences, first_seen_date, last_seen_date,
              primary_muscles, secondary_muscles, equipment, movement_pattern, category, difficulty, unilateral
       FROM exercises
       ORDER BY total_occurrences DESC, name ASC`,
    ).all<Record<string, unknown>>();
  }

  const items = (rows.results || []).map(inflateExerciseRow);
  // Global enum stats exclude private user custom exercises so /api/muscles & /api/equipment stay tenant-safe
  const globalItems = items.filter((item) => !Number(item.is_custom));
  const { muscles, equipment } = computeEnumStats(globalItems);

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

  let rows: { results?: EnumStatItem[] };
  try {
    rows = await env.DB.prepare(
      `SELECT value AS name, COUNT(*) AS n
       FROM exercises, json_each(exercises.${col})
       WHERE exercises.${col} IS NOT NULL
         AND (exercises.is_custom = 0 OR exercises.is_custom IS NULL)
       GROUP BY value ORDER BY n DESC`,
    ).all<EnumStatItem>();
  } catch (e: unknown) {
    const msg = e instanceof Error ? e.message : String(e);
    if (!/no such column/i.test(msg)) throw e;
    rows = await env.DB.prepare(
      `SELECT value AS name, COUNT(*) AS n
       FROM exercises, json_each(exercises.${col})
       WHERE exercises.${col} IS NOT NULL
       GROUP BY value ORDER BY n DESC`,
    ).all<EnumStatItem>();
  }

  const list = rows.results || [];
  dbMap.set(col, { value: list, expiresAt: now + ENUM_TTL_MS, epoch: enumCacheEpoch });
  return list;
}

async function listExercises({ env, url, targetUserId }: RouteContext): Promise<Response> {
  const userId = targetUserId!;
  const q = url.searchParams.get("q");
  const muscles = parseList(url.searchParams.get("muscle"));
  const equipment = parseList(url.searchParams.get("equipment"));
  const movements = parseList(url.searchParams.get("movement"));
  const categories = parseList(url.searchParams.get("category"));
  const difficulties = parseList(url.searchParams.get("difficulty")).map(Number).filter((n) => !Number.isNaN(n));
  const prefs = parseList(url.searchParams.get("pref")).filter((p) => VALID_PREF_STATUS.has(p));
  const customOnly = url.searchParams.get("custom_only") === "1" || url.searchParams.get("custom_only") === "true";
  const limit = parseIntSafe(url.searchParams.get("limit"), 50, 1, 200);
  const offset = parseIntSafe(url.searchParams.get("offset"), 0, 0, 100000);
  const sort = url.searchParams.get("sort") || "occurrences";

  const baseWheres: string[] = [];
  const baseBinds: unknown[] = [];
  if (q) {
    baseWheres.push("e.name LIKE ?");
    baseBinds.push(`%${q}%`);
  }
  if (movements.length) {
    baseWheres.push(`e.movement_pattern IN (${movements.map(() => "?").join(",")})`);
    baseBinds.push(...movements);
  }
  if (categories.length) {
    baseWheres.push(`e.category IN (${categories.map(() => "?").join(",")})`);
    baseBinds.push(...categories);
  }
  if (difficulties.length) {
    baseWheres.push(`e.difficulty IN (${difficulties.map(() => "?").join(",")})`);
    baseBinds.push(...difficulties);
  }
  for (const m of muscles) {
    baseWheres.push(
      "(EXISTS(SELECT 1 FROM json_each(e.primary_muscles) WHERE value=?) OR EXISTS(SELECT 1 FROM json_each(e.secondary_muscles) WHERE value=?))",
    );
    baseBinds.push(m, m);
  }
  for (const eq of equipment) {
    baseWheres.push("EXISTS(SELECT 1 FROM json_each(e.equipment) WHERE value=?)");
    baseBinds.push(eq);
  }

  const orderMap: Record<string, string> = {
    occurrences: "e.total_occurrences DESC, e.name ASC",
    name: "e.name ASC",
    difficulty: "e.difficulty ASC, e.total_occurrences DESC",
  };
  const orderSql = orderMap[sort] || orderMap.occurrences;

  // Extended query with user_exercise_prefs + biomechanics + custom exercise visibility
  const extWheres = [...baseWheres];
  const extBinds = [...baseBinds];
  if (customOnly) {
    extWheres.push("e.is_custom = 1 AND e.created_by_user_id = ?");
    extBinds.push(userId);
  } else {
    extWheres.push("(e.is_custom = 0 OR e.is_custom IS NULL OR e.created_by_user_id = ?)");
    extBinds.push(userId);
  }
  if (prefs.length) {
    extWheres.push(`p.pref_status IN (${prefs.map(() => "?").join(",")})`);
    extBinds.push(...prefs);
  }
  const extWhereSql = extWheres.length ? `WHERE ${extWheres.join(" AND ")}` : "";

  try {
    const [countRes, rowsRes] = await env.DB.batch<Record<string, unknown>>([
      env.DB.prepare(
        `SELECT COUNT(*) AS n
         FROM exercises e
         LEFT JOIN user_exercise_prefs p ON p.motion_id = e.motion_id AND p.user_id = ?
         ${extWhereSql}`,
      ).bind(userId, ...extBinds),
      env.DB.prepare(
        `SELECT e.motion_id AS id, e.motion_id, e.name, e.image, e.image_origin, e.unit, e.root_id,
                e.total_occurrences, e.first_seen_date, e.last_seen_date,
                e.primary_muscles, e.secondary_muscles, e.equipment, e.movement_pattern, e.category, e.difficulty, e.unilateral,
                e.muscle_length_bias, e.resistance_profile, e.profile_estimated, e.recovery_cost_tier,
                e.fatigue_factors_json, e.indirect_weights_json, e.is_custom, e.created_by_user_id,
                p.pref_status, p.exclude_variants, p.caution_joints_json, p.note AS pref_note
         FROM exercises e
         LEFT JOIN user_exercise_prefs p ON p.motion_id = e.motion_id AND p.user_id = ?
         ${extWhereSql}
         ORDER BY ${orderSql} LIMIT ? OFFSET ?`,
      ).bind(userId, ...extBinds, limit, offset),
    ]);

    const countRow = (countRes.results?.[0] as { n: number } | undefined) ?? null;
    return json({
      total: countRow?.n ?? 0,
      limit,
      offset,
      items: (rowsRes.results || []).map(inflateExerciseRow),
    });
  } catch (e: unknown) {
    const msg = e instanceof Error ? e.message : String(e);
    if (!/no such (table|column)/i.test(msg)) throw e;

    const legacyWhereSql = baseWheres.length ? `WHERE ${baseWheres.join(" AND ")}` : "";
    const [countRes, rowsRes] = await env.DB.batch<Record<string, unknown>>([
      env.DB.prepare(`SELECT COUNT(*) AS n FROM exercises e ${legacyWhereSql}`).bind(...baseBinds),
      env.DB.prepare(
        `SELECT e.motion_id AS id, e.motion_id, e.name, e.image, e.image_origin, e.unit, e.root_id,
                e.total_occurrences, e.first_seen_date, e.last_seen_date,
                e.primary_muscles, e.secondary_muscles, e.equipment, e.movement_pattern, e.category, e.difficulty, e.unilateral
         FROM exercises e ${legacyWhereSql}
         ORDER BY ${orderSql} LIMIT ? OFFSET ?`,
      ).bind(...baseBinds, limit, offset),
    ]);
    const countRow = (countRes.results?.[0] as { n: number } | undefined) ?? null;
    return json({
      total: countRow?.n ?? 0,
      limit,
      offset,
      items: (rowsRes.results || []).map(inflateExerciseRow),
    });
  }
}

async function listExercisePrefs({ env, targetUserId }: RouteContext): Promise<Response> {
  const userId = targetUserId!;
  const rows = await env.DB.prepare(
    `SELECT p.motion_id, p.pref_status, p.exclude_variants, p.caution_joints_json, p.note, p.updated_at,
            e.name
     FROM user_exercise_prefs p
     LEFT JOIN exercises e ON e.motion_id = p.motion_id
     WHERE p.user_id = ?
     ORDER BY p.updated_at DESC`,
  ).bind(userId).all<Record<string, unknown>>();

  const items = (rows.results || []).map((r) => ({
    motion_id: Number(r.motion_id),
    name: typeof r.name === "string" ? r.name : null,
    pref_status: String(r.pref_status),
    exclude_variants: Boolean(Number(r.exclude_variants ?? 1)),
    caution_joints: parseJsonArray(r.caution_joints_json),
    note: typeof r.note === "string" ? r.note : null,
    updated_at: typeof r.updated_at === "string" ? r.updated_at : null,
  }));

  return json({ items });
}

async function upsertExercisePref({ request, env, targetUserId }: RouteContext): Promise<Response> {
  const userId = targetUserId!;
  const body = await readJsonBody<{
    motion_id?: unknown;
    pref_status?: unknown;
    exclude_variants?: unknown;
    caution_joints?: unknown;
    note?: unknown;
  }>(request);

  const motionId = Number(body.motion_id);
  if (!Number.isInteger(motionId) || motionId === 0) {
    return errorJson("invalid_motion_id", 400, { message: "motion_id 无效" });
  }

  const rawStatus = body.pref_status === null || body.pref_status === undefined
    ? ""
    : String(body.pref_status).trim();

  if (!rawStatus) {
    await env.DB.prepare(
      "DELETE FROM user_exercise_prefs WHERE user_id=? AND motion_id=?",
    ).bind(userId, motionId).run();
    await invalidateUserAnalyticsCache(env, userId);
    return json({ ok: true, deleted: true, motion_id: motionId });
  }

  if (!VALID_PREF_STATUS.has(rawStatus)) {
    return errorJson("invalid_pref_status", 400, {
      message: "pref_status 仅支持 core / favorite / excluded / caution 或 null",
    });
  }

  let exists: { motion_id: number; name: string } | null = null;
  try {
    exists = await env.DB.prepare(
      `SELECT motion_id, name FROM exercises
       WHERE motion_id=?
         AND (is_custom = 0 OR is_custom IS NULL OR created_by_user_id = ?)`,
    ).bind(motionId, userId).first<{ motion_id: number; name: string }>();
  } catch (e: unknown) {
    const msg = e instanceof Error ? e.message : String(e);
    if (!/no such column/i.test(msg)) throw e;
    exists = await env.DB.prepare("SELECT motion_id, name FROM exercises WHERE motion_id=?")
      .bind(motionId).first<{ motion_id: number; name: string }>();
  }
  if (!exists) {
    return errorJson("exercise_not_found", 404, { message: "动作不存在" });
  }

  const excludeVariants = body.exclude_variants === undefined ? 1 : (body.exclude_variants ? 1 : 0);
  const cautionJoints = parseJsonArray(body.caution_joints);
  const note = typeof body.note === "string" && body.note.trim() ? body.note.trim().slice(0, 300) : null;

  await env.DB.prepare(
    `INSERT INTO user_exercise_prefs
      (user_id, motion_id, pref_status, exclude_variants, caution_joints_json, note, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, datetime('now'))
     ON CONFLICT(user_id, motion_id) DO UPDATE SET
       pref_status=excluded.pref_status,
       exclude_variants=excluded.exclude_variants,
       caution_joints_json=excluded.caution_joints_json,
       note=excluded.note,
       updated_at=datetime('now')`,
  ).bind(
    userId,
    motionId,
    rawStatus,
    excludeVariants,
    JSON.stringify(cautionJoints),
    note,
  ).run();

  await invalidateUserAnalyticsCache(env, userId);

  return json({
    ok: true,
    pref: {
      motion_id: motionId,
      name: exists.name,
      pref_status: rawStatus,
      exclude_variants: Boolean(excludeVariants),
      caution_joints: cautionJoints,
      note,
    },
  });
}

export async function createCustomExercise(
  db: D1Database,
  userId: string,
  input: CustomExerciseInput,
): Promise<Record<string, unknown>> {
  const name = String(input.name || "").trim();
  if (!name) throw new Error("name_required");

  const primaryMuscles = parseJsonArray(input.primary_muscles);
  if (primaryMuscles.length === 0) throw new Error("primary_muscles_required");

  const secondaryMuscles = parseJsonArray(input.secondary_muscles);
  const equipment = parseJsonArray(input.equipment);
  const movementPattern = typeof input.movement_pattern === "string" && input.movement_pattern.trim()
    ? input.movement_pattern.trim()
    : "isolation";
  const category = typeof input.category === "string" && input.category.trim()
    ? input.category.trim()
    : "hypertrophy";
  const difficulty = Math.max(1, Math.min(5, Math.round(Number(input.difficulty) || 3)));
  const unilateral = input.unilateral ? 1 : 0;
  const unit = typeof input.unit === "string" && input.unit.trim() ? input.unit.trim() : "TIMES";

  const lengthBias = typeof input.muscle_length_bias === "string" && VALID_LENGTH_BIAS.has(input.muscle_length_bias)
    ? input.muscle_length_bias
    : null;
  const resistanceProfile = typeof input.resistance_profile === "string" && VALID_RESISTANCE_PROFILE.has(input.resistance_profile)
    ? input.resistance_profile
    : null;
  const recoveryCostTier = typeof input.recovery_cost_tier === "string" && VALID_RECOVERY_COST.has(input.recovery_cost_tier)
    ? input.recovery_cost_tier
    : null;
  const profileEstimated = resistanceProfile ? 0 : 1;

  const maxAttempts = 5;
  for (let attempt = 0; attempt < maxAttempts; attempt++) {
    const minRow = await db.prepare(
      "SELECT MIN(motion_id) AS min_id FROM exercises WHERE motion_id < 0",
    ).first<{ min_id: number | null }>();
    const motionId = (minRow?.min_id ?? 0) - 1 - attempt;

    try {
      await db.prepare(
        `INSERT INTO exercises (
          motion_id, name, unit, total_occurrences,
          primary_muscles, secondary_muscles, equipment, movement_pattern, category, difficulty, unilateral,
          muscle_length_bias, resistance_profile, profile_estimated, recovery_cost_tier,
          is_custom, created_by_user_id, labeled_at
        ) VALUES (?, ?, ?, 0, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, datetime('now'))`,
      ).bind(
        motionId,
        name,
        unit,
        JSON.stringify(primaryMuscles),
        JSON.stringify(secondaryMuscles),
        JSON.stringify(equipment),
        movementPattern,
        category,
        difficulty,
        unilateral,
        lengthBias,
        resistanceProfile,
        profileEstimated,
        recoveryCostTier,
        userId,
      ).run();

      clearExerciseEnumCache();

      const inserted = await db.prepare(
        `SELECT motion_id AS id, motion_id, name, image, image_origin, unit, root_id,
                total_occurrences, first_seen_date, last_seen_date,
                primary_muscles, secondary_muscles, equipment, movement_pattern, category, difficulty, unilateral,
                muscle_length_bias, resistance_profile, profile_estimated, recovery_cost_tier,
                fatigue_factors_json, indirect_weights_json, is_custom, created_by_user_id
         FROM exercises WHERE motion_id=?`,
      ).bind(motionId).first<Record<string, unknown>>();

      return inflateExerciseRow(inserted || { motion_id: motionId, id: motionId, name });
    } catch (e: unknown) {
      const msg = e instanceof Error ? e.message : String(e);
      if (attempt < maxAttempts - 1 && /UNIQUE/i.test(msg)) continue;
      throw e;
    }
  }
  throw new Error("failed_to_allocate_motion_id");
}

async function createCustomExerciseRoute({ request, env, targetUserId }: RouteContext): Promise<Response> {
  const userId = targetUserId!;
  const body = await readJsonBody<CustomExerciseInput>(request);
  const name = String(body.name || "").trim();
  if (!name) return errorJson("name_required", 400, { message: "动作名称不能为空" });
  const primary = parseJsonArray(body.primary_muscles);
  if (primary.length === 0) return errorJson("primary_muscles_required", 400, { message: "请至少选择一个主要发力肌群" });

  const exercise = await createCustomExercise(env.DB, userId, body);
  return json({ ok: true, exercise });
}

async function exerciseProgression({ env, url, targetUserId, params }: RouteContext): Promise<Response> {
  const userId = targetUserId!;
  const motionId = Number(params[0]);
  const targetMin = parseIntSafe(url.searchParams.get("target_min"), 8, 1, 50);
  const targetMax = parseIntSafe(url.searchParams.get("target_max"), 12, targetMin, 60);
  const targetRirMax = parseIntSafe(url.searchParams.get("target_rir_max"), 2, 0, 6);

  let rowsRes: any[];
  let exRow: Record<string, unknown> | null = null;
  try {
    const [exQ, setsQ] = await env.DB.batch<Record<string, unknown>>([
      env.DB.prepare(
        `SELECT motion_id, name, category, unilateral
         FROM exercises
         WHERE motion_id=?
           AND (is_custom = 0 OR is_custom IS NULL OR created_by_user_id = ?)`,
      ).bind(motionId, userId),
      env.DB.prepare(
        `SELECT am.training_id, am.date, s.plan_title, s.source, m.module_name, lg.group_name, lg.disabled,
                act.rm_kg, act.times, act.second, act.required, act.set_type, act.rir, act.technique_tag
         FROM action_motions am
         JOIN action_sets act ON act.action_motion_id = am.id
         JOIN sessions s ON s.user_id = am.user_id AND s.training_id = am.training_id
         LEFT JOIN modules m ON m.id = am.module_id
         LEFT JOIN load_groups lg ON lg.id = am.load_group_id
         WHERE am.user_id = ? AND am.motion_id = ?
         ORDER BY am.date DESC, am.training_id DESC, act.data_order ASC
         LIMIT 120`,
      ).bind(userId, motionId),
    ]);
    exRow = exQ.results?.[0] ?? null;
    rowsRes = setsQ.results || [];
  } catch (e: unknown) {
    const msg = e instanceof Error ? e.message : String(e);
    if (!/no such column/i.test(msg)) throw e;
    const [exQ, setsQ] = await env.DB.batch<Record<string, unknown>>([
      env.DB.prepare("SELECT * FROM exercises WHERE motion_id=?").bind(motionId),
      env.DB.prepare(
        `SELECT am.training_id, am.date, s.plan_title, s.source, m.module_name, lg.group_name, lg.disabled,
                act.rm_kg, act.times, act.second, act.required
         FROM action_motions am
         JOIN action_sets act ON act.action_motion_id = am.id
         JOIN sessions s ON s.user_id = am.user_id AND s.training_id = am.training_id
         LEFT JOIN modules m ON m.id = am.module_id
         LEFT JOIN load_groups lg ON lg.id = am.load_group_id
         WHERE am.user_id = ? AND am.motion_id = ?
         ORDER BY am.date DESC, am.training_id DESC, act.data_order ASC
         LIMIT 120`,
      ).bind(userId, motionId),
    ]);
    exRow = exQ.results?.[0] ?? null;
    rowsRes = setsQ.results || [];
  }

  if (!exRow || (Number(exRow.is_custom) && exRow.created_by_user_id !== userId)) {
    return errorJson("not_found", 404);
  }

  // Group non-disabled rows by training session, then apply per-session required=1 filtering
  // (falling back to all non-disabled rows in that session when none have required=1, PRD §4.1).
  const rawSessionOrder: string[] = [];
  const rawBySession = new Map<string, any[]>();
  for (const r of rowsRes) {
    if (Number(r.disabled) === 1) continue;
    const key = `${r.date}#${r.training_id}`;
    if (!rawBySession.has(key)) {
      rawSessionOrder.push(key);
      rawBySession.set(key, []);
    }
    rawBySession.get(key)!.push(r);
  }

  const sessionOrder: string[] = [];
  const bySession = new Map<string, { training_id: number; date: string; plan_title: string | null; sets: any[] }>();

  let overallBestE1RM = 0;
  let overallBestKg = 0;

  for (const key of rawSessionOrder) {
    const sessionRows = rawBySession.get(key)!;
    const requiredRows = sessionRows.filter((r) => Boolean(Number(r.required)));
    const activeRows = requiredRows.length > 0 ? requiredRows : sessionRows;

    for (const r of activeRows) {
      const effectiveType = classifyEffectiveSetType({
        explicitSetType: r.set_type,
        techniqueTag: r.technique_tag,
        source: r.source,
        moduleName: r.module_name,
        groupName: r.group_name,
        exerciseName: typeof exRow?.name === "string" ? exRow.name : null,
        category: typeof exRow?.category === "string" ? exRow.category : null,
      });
      if (!isWorkingSetType(effectiveType)) continue;

      const kg = r.rm_kg !== null && r.rm_kg !== undefined ? Number(r.rm_kg) : null;
      const reps = r.times !== null && r.times !== undefined ? Number(r.times) : null;
      if (kg && kg > overallBestKg) overallBestKg = kg;
      if (kg && kg > 0) {
        const e1 = calcEstimated1RM(kg, reps || 1);
        if (e1 > overallBestE1RM) overallBestE1RM = e1;
      }

      if (!bySession.has(key)) {
        sessionOrder.push(key);
        bySession.set(key, {
          training_id: Number(r.training_id),
          date: String(r.date),
          plan_title: typeof r.plan_title === "string" ? r.plan_title : null,
          sets: [],
        });
      }
      bySession.get(key)!.sets.push({
        load_kg: kg,
        reps,
        rm_kg: kg,
        times: reps,
        rir: r.rir !== null && r.rir !== undefined ? Number(r.rir) : null,
        set_type: effectiveType,
      });
    }
  }

  const last3 = sessionOrder.slice(0, 3).map((k) => {
    const sess = bySession.get(k)!;
    let bestE1 = 0;
    let maxKg = 0;
    const rirs: number[] = [];
    for (const s of sess.sets) {
      if (s.load_kg && s.load_kg > maxKg) maxKg = s.load_kg;
      if (s.load_kg && s.load_kg > 0) {
        const e1 = calcEstimated1RM(s.load_kg, s.reps || 1);
        if (e1 > bestE1) bestE1 = e1;
      }
      if (s.rir !== null && Number.isFinite(s.rir)) rirs.push(s.rir);
    }
    const avgRir = rirs.length ? Math.round((rirs.reduce((a, b) => a + b, 0) / rirs.length) * 10) / 10 : null;
    const repsStr = sess.sets.map((s) => (s.reps !== null ? String(s.reps) : "-")).join(",");
    const summary = maxKg > 0
      ? `${maxKg}kg × ${repsStr}${avgRir !== null ? ` @RIR ${avgRir}` : ""}`
      : `自重 × ${repsStr}${avgRir !== null ? ` @RIR ${avgRir}` : ""}`;
    return {
      training_id: sess.training_id,
      date: sess.date,
      plan_title: sess.plan_title,
      sets: sess.sets,
      max_kg: maxKg || null,
      best_e1rm: bestE1 ? Math.round(bestE1 * 10) / 10 : null,
      avg_rir: avgRir,
      summary,
    };
  });

  const latest = last3[0] || null;
  let readyToProgress = false;
  let suggestion = "暂无该动作正式组历史记录，建议以 RIR 2-3 的可控重量建立首轮基准。";
  const lastSummary = latest ? latest.summary : null;

  if (latest && latest.sets.length > 0) {
    const loadedSets = latest.sets.filter((s) => (s.reps ?? 0) > 0);
    const allHitTopReps = loadedSets.length > 0 && loadedSets.every((s) => (s.reps ?? 0) >= targetMax);
    const rirOk = latest.avg_rir === null || latest.avg_rir <= targetRirMax;

    if (allHitTopReps && rirOk) {
      readyToProgress = true;
      const topKg = latest.max_kg || 0;
      if (topKg > 0) {
        const inc = topKg >= 30 ? 2.5 : 1.25;
        const nextKg = Math.round((topKg + inc) * 100) / 100;
        suggestion = `上次所有正式组均达上限（${latest.summary}），本次可尝试加重 +${inc}kg（至 ${nextKg}kg）并在同等 RIR 下维持动作稳定。`;
      } else {
        suggestion = `上次所有正式组均达 ${targetMax} 次上限（${latest.summary}），本次可尝试增加负重或放慢离心提升张力。`;
      }
    } else if (loadedSets.length > 0) {
      const avgReps = loadedSets.reduce((a, s) => a + (s.reps || 0), 0) / loadedSets.length;
      if (avgReps >= targetMin) {
        suggestion = `上次完成 ${latest.summary}，本次保持当前负重争取每组多完成 1-2 次，达 ${targetMax} 次上限后再考虑加重。`;
      } else {
        suggestion = `上次完成 ${latest.summary}，优先在当前重量下稳住动作轨迹与离心控制，逐步将次数推进至 ${targetMin}-${targetMax} 次区间。`;
      }
    }
  }

  return json({
    motion_id: motionId,
    exercise_name: typeof exRow?.name === "string" ? exRow.name : null,
    best_e1rm: overallBestE1RM ? Math.round(overallBestE1RM * 10) / 10 : null,
    best_kg: overallBestKg || null,
    sessions: last3,
    ready_to_progress: readyToProgress,
    suggestion,
    last_summary: lastSummary,
  });
}

async function exerciseDetail({ env, targetUserId, params }: RouteContext): Promise<Response> {
  const motionId = Number(params[0]);
  const userId = targetUserId!;

  let exRes: any;
  let histRes: any;
  let setsRes: any;
  let prefRow: Record<string, unknown> | null = null;

  try {
    const [eR, hR, sR, pR] = await env.DB.batch<Record<string, unknown>>([
      env.DB.prepare(
        `SELECT * FROM exercises
         WHERE motion_id=?
           AND (is_custom = 0 OR is_custom IS NULL OR created_by_user_id = ?)`,
      ).bind(motionId, userId),
      env.DB.prepare(
        `SELECT am.id, am.date, am.max_rm_kg, am.max_reps, am.first_set_interval,
                s.plan_title, s.training_type_label, s.trainer
         FROM action_motions am JOIN sessions s ON s.user_id=am.user_id AND s.training_id=am.training_id
         WHERE am.user_id=? AND am.motion_id=?
         ORDER BY am.date DESC LIMIT 200`,
      ).bind(userId, motionId),
      env.DB.prepare(
        `SELECT action_motion_id, rm_kg, times, second, interval_raw, required, set_type, rir, technique_tag
         FROM action_sets
         WHERE user_id=? AND motion_id=?
         ORDER BY action_motion_id, data_order`,
      ).bind(userId, motionId),
      env.DB.prepare(
        `SELECT pref_status, exclude_variants, caution_joints_json, note
         FROM user_exercise_prefs WHERE user_id=? AND motion_id=?`,
      ).bind(userId, motionId),
    ]);
    exRes = eR;
    histRes = hR;
    setsRes = sR;
    prefRow = pR.results?.[0] ?? null;
  } catch (e: unknown) {
    const msg = e instanceof Error ? e.message : String(e);
    if (!/no such (table|column)/i.test(msg)) throw e;
    const [eR, hR, sR] = await env.DB.batch<Record<string, unknown>>([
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
    exRes = eR;
    histRes = hR;
    setsRes = sR;
  }

  const ex = exRes.results?.[0];
  if (!ex || (Number(ex.is_custom) && ex.created_by_user_id !== userId)) {
    return errorJson("not_found", 404);
  }

  const setsByAM = new Map<number, any[]>();
  for (const row of (setsRes.results || []) as any[]) {
    if (!setsByAM.has(row.action_motion_id)) setsByAM.set(row.action_motion_id, []);
    setsByAM.get(row.action_motion_id)!.push({
      rm_kg: row.rm_kg,
      times: row.times,
      second: row.second,
      interval_raw: row.interval_raw,
      required: row.required,
      set_type: row.set_type || "working",
      rir: row.rir ?? null,
      technique_tag: row.technique_tag ?? null,
    });
  }

  const exerciseOut = inflateExerciseRow({
    ...ex,
    ...(prefRow
      ? {
          pref_status: prefRow.pref_status,
          exclude_variants: prefRow.exclude_variants,
          caution_joints_json: prefRow.caution_joints_json,
          pref_note: prefRow.note,
        }
      : {}),
  });

  return json({
    exercise: exerciseOut,
    history: (histRes.results || []).map(({ id, ...h }: any) => ({
      ...h,
      sets: setsByAM.get(Number(id)) || [],
    })),
  });
}
