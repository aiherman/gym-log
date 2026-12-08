/**
 * 自训数据（Self Training）路由
 */
import type { D1Database, D1PreparedStatement } from "../env";
import { invalidateUserAnalyticsCache } from "../lib/analytics-cache";
import { formatUtcSqlDatetime, todayBjt } from "../lib/date";
import { batchChunked } from "../lib/db";
import { parseJsonArray } from "../lib/domain";
import { errorJson, json, readJsonBody } from "../lib/http";
import type { Router } from "../lib/router";

const VALID_SET_TYPES = new Set(["working", "warmup", "dropset", "superset", "other"]);

interface SetInput {
  rm_kg?: number | null;
  times?: number | null;
  second?: number | null;
  interval_s?: number | null;
  required?: boolean;
  set_type?: string | null;
  rir?: number | null;
  technique_tag?: string | null;
}

interface ItemInput {
  motion_id?: number | null;
  sets: SetInput[];
  description?: string | null;
}

interface VerifiedItemInput {
  motion_id: number;
  sets: SetInput[];
  description?: string | null;
}

interface ModuleInput {
  name: string;
  items: ItemInput[];
}

export interface CreateSelfTrainingReq {
  name: string;
  date?: string;
  start_time?: string;
  duration_min?: number;
  note?: string | null;
  goal_parts?: string[];
  stage?: string | null;
  modules: ModuleInput[];
  cycle_id?: number | null;
  cycle_day_index?: number | null;
  cycle_round?: number | null;
  readiness?: Record<string, unknown> | null;
  post_feedback?: Record<string, unknown> | null;
}

export function registerSelfTrainingRoutes(router: Router) {
  router.post("/api/self-training/create", async ({ request, env, targetUserId }) => {
    const body = await readJsonBody<CreateSelfTrainingReq>(request);
    return createSelfTraining(env, targetUserId!, body, "self-manual");
  });
  router.post("/api/self-training/from-plan", async ({ request, env, targetUserId }) => {
    const body = await readJsonBody<CreateSelfTrainingReq>(request);
    return createSelfTraining(env, targetUserId!, body, "self-runner");
  });
}

function parseMotionId(raw: unknown): number | null {
  if (raw === null || raw === undefined || typeof raw === "boolean" || raw === "") return null;
  const n = Number(raw);
  if (!Number.isInteger(n) || n === 0) return null;
  return n;
}

function normalizeSetType(raw: unknown): string {
  if (typeof raw === "string") {
    const t = raw.trim().toLowerCase();
    if (VALID_SET_TYPES.has(t)) return t;
  }
  return "working";
}

function normalizeRir(raw: unknown): number | null {
  if (raw === null || raw === undefined || raw === "") return null;
  const n = Number(raw);
  if (!Number.isFinite(n)) return null;
  return Math.max(0, Math.min(10, Math.round(n * 10) / 10));
}

function normalizeTechniqueTag(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const s = raw.trim().slice(0, 64);
  return s || null;
}

async function insertSessionWithNegativeIdRetry(
  env: { DB: D1Database },
  userId: string,
  params: {
    startTime: string;
    endTime: string;
    date: string;
    month: string;
    name: string;
    goalParts: string[];
    stage: string | null;
    note: string | null;
    source: "self-manual" | "self-runner";
    cycleId: number | null;
    cycleDayIndex: number | null;
    cycleRound: number | null;
    readinessJson: string | null;
    postFeedbackJson: string | null;
  },
): Promise<{ trainingId: number; hasExtendedCols: boolean }> {
  const maxAttempts = 5;
  let useExtended = true;
  for (let attempt = 0; attempt < maxAttempts; attempt++) {
    const minRow = await env.DB.prepare(
      "SELECT MIN(training_id) AS min_id FROM sessions WHERE user_id=? AND training_id < 0",
    ).bind(userId).first<{ min_id: number | null }>();
    const trainingId = (minRow?.min_id ?? 0) - 1 - attempt;

    try {
      if (useExtended) {
        await env.DB.prepare(
          `INSERT INTO sessions (
            training_id, user_id, start_time, end_time, date, month, box_name, class_name, trainer,
            training_type, training_type_label, order_type, order_id, checkin, has_detail,
            plan_id, plan_title, plan_image, plan_series, plan_goal, plan_part, plan_load_type,
            plan_training_stage, plan_training_total, plan_finish_count, detail_photo, raw_detail_json, source,
            cycle_id, cycle_day_index, cycle_round, readiness_json, post_feedback_json
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        ).bind(
          trainingId, userId, params.startTime, params.endTime, params.date, params.month,
          null,
          params.source === "self-manual" ? "手动记录" : "自训",
          null,
          "self",
          "自训",
          null, null,
          1, 1,
          null, params.name, null, null, null,
          params.goalParts.join("/") || null,
          null,
          params.stage,
          null, null, null,
          params.note ? JSON.stringify({ note: params.note }) : null,
          params.source,
          params.cycleId,
          params.cycleDayIndex,
          params.cycleRound,
          params.readinessJson,
          params.postFeedbackJson,
        ).run();
        return { trainingId, hasExtendedCols: true };
      }

      await env.DB.prepare(
        `INSERT INTO sessions (
          training_id, user_id, start_time, end_time, date, month, box_name, class_name, trainer,
          training_type, training_type_label, order_type, order_id, checkin, has_detail,
          plan_id, plan_title, plan_image, plan_series, plan_goal, plan_part, plan_load_type,
          plan_training_stage, plan_training_total, plan_finish_count, detail_photo, raw_detail_json, source
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      ).bind(
        trainingId, userId, params.startTime, params.endTime, params.date, params.month,
        null,
        params.source === "self-manual" ? "手动记录" : "自训",
        null,
        "self",
        "自训",
        null, null,
        1, 1,
        null, params.name, null, null, null,
        params.goalParts.join("/") || null,
        null,
        params.stage,
        null, null, null,
        params.note ? JSON.stringify({ note: params.note }) : null,
        params.source,
      ).run();
      return { trainingId, hasExtendedCols: false };
    } catch (e: unknown) {
      const msg = e instanceof Error ? e.message : String(e);
      if (useExtended && /no such column/i.test(msg)) {
        useExtended = false;
        attempt--;
        continue;
      }
      if (attempt < maxAttempts - 1 && /UNIQUE/i.test(msg)) {
        continue;
      }
      throw e;
    }
  }
  throw new Error("failed_to_allocate_training_id");
}

async function maybeAdvanceCycleRound(
  db: D1Database,
  userId: string,
  cycleId: number,
  cycleDayIndex: number | null,
  explicitRound: number | null,
): Promise<{ round_count: number; round_completed: boolean } | null> {
  try {
    const [cycleRes, daysRes] = await db.batch<any>([
      db.prepare("SELECT id, train_days, round_count FROM training_cycles WHERE id=? AND user_id=?").bind(cycleId, userId),
      db.prepare("SELECT day_index, day_type FROM cycle_days WHERE cycle_id=? ORDER BY day_index ASC").bind(cycleId),
    ]);
    const cycle = cycleRes.results?.[0] as { id: number; train_days: number; round_count: number } | undefined;
    if (!cycle) return null;

    const currentRounds = Number(cycle.round_count) || 0;
    const effectiveRound = explicitRound && explicitRound > 0 ? explicitRound : currentRounds + 1;
    const trainDayIndices = (daysRes.results || [])
      .filter((d: any) => d.day_type !== "rest")
      .map((d: any) => Number(d.day_index))
      .filter((n: number) => Number.isFinite(n));

    const targetTrainCount = trainDayIndices.length || Math.max(1, Number(cycle.train_days) || 1);
    const lastTrainDayIndex = trainDayIndices.length > 0 ? Math.max(...trainDayIndices) : targetTrainCount;

    const completedRows = await db.prepare(
      `SELECT DISTINCT cycle_day_index
       FROM sessions
       WHERE user_id=? AND cycle_id=? AND cycle_round=? AND cycle_day_index IS NOT NULL`,
    ).bind(userId, cycleId, effectiveRound).all<{ cycle_day_index: number }>();

    const completedTrainDays = new Set(
      (completedRows.results || [])
        .map((r) => Number(r.cycle_day_index))
        .filter((idx) => (trainDayIndices.length > 0 ? trainDayIndices.includes(idx) : idx >= 1)),
    );
    if (cycleDayIndex !== null && (trainDayIndices.length === 0 || trainDayIndices.includes(cycleDayIndex))) {
      completedTrainDays.add(cycleDayIndex);
    }

    const finishedRound =
      completedTrainDays.size >= targetTrainCount ||
      (cycleDayIndex !== null && cycleDayIndex === lastTrainDayIndex);

    if (finishedRound && effectiveRound > currentRounds) {
      await db.prepare(
        "UPDATE training_cycles SET round_count=?, updated_at=datetime('now') WHERE id=? AND user_id=?",
      ).bind(effectiveRound, cycleId, userId).run();
      return { round_count: effectiveRound, round_completed: true };
    }
    return { round_count: currentRounds, round_completed: false };
  } catch {
    return null;
  }
}

export async function createSelfTraining(
  env: { DB: D1Database },
  userId: string,
  body: CreateSelfTrainingReq,
  source: "self-manual" | "self-runner",
): Promise<Response> {
  const name = (body.name || "").trim() || "自训";
  const date = body.date || todayBjt();
  const durationMin = Math.max(5, Math.min(240, Number(body.duration_min) || 60));

  const now = Date.now();
  const endTime = body.start_time
    ? formatUtcSqlDatetime(new Date(new Date(body.start_time).getTime() + durationMin * 60_000))
    : formatUtcSqlDatetime(new Date(now));
  const startTime = body.start_time
    ? body.start_time.slice(0, 19).replace("T", " ")
    : formatUtcSqlDatetime(new Date(now - durationMin * 60_000));

  const month = date.slice(0, 7);
  const modulesInput = Array.isArray(body.modules) ? body.modules : [];
  const candidateModules = modulesInput
    .map((m) => {
      const items: VerifiedItemInput[] = [];
      for (const it of Array.isArray(m?.items) ? m.items : []) {
        if (!it || !Array.isArray(it.sets) || it.sets.length === 0) continue;
        const motionId = parseMotionId(it.motion_id);
        if (motionId === null) continue;
        items.push({ ...it, motion_id: motionId });
      }
      return { name: m?.name || "", items };
    })
    .filter((m) => m.items.length > 0);

  if (candidateModules.length === 0) {
    return errorJson("no_actions", 400, { message: "至少要有一个动作" });
  }

  // Verify remaining motion_ids exist in exercises (and respect custom-exercise ownership)
  // before inserting sessions/modules so unlinked warmup items or invalid IDs never cause FK errors or orphan rows.
  const candidateMotionIds = Array.from(
    new Set(candidateModules.flatMap((m) => m.items.map((it) => it.motion_id))),
  );
  const exerciseRows: { motion_id: number; primary_muscles: string | null }[] = [];
  for (let i = 0; i < candidateMotionIds.length; i += 80) {
    const chunk = candidateMotionIds.slice(i, i + 80);
    const ph = chunk.map(() => "?").join(",");
    try {
      const res = await env.DB.prepare(
        `SELECT motion_id, primary_muscles FROM exercises
         WHERE motion_id IN (${ph})
           AND (is_custom = 0 OR is_custom IS NULL OR created_by_user_id = ?)`,
      ).bind(...chunk, userId).all<{ motion_id: number; primary_muscles: string | null }>();
      exerciseRows.push(...(res.results || []));
    } catch (e: unknown) {
      const msg = e instanceof Error ? e.message : String(e);
      if (!/no such column/i.test(msg)) throw e;
      const res = await env.DB.prepare(
        `SELECT motion_id, primary_muscles FROM exercises WHERE motion_id IN (${ph})`,
      ).bind(...chunk).all<{ motion_id: number; primary_muscles: string | null }>();
      exerciseRows.push(...(res.results || []));
    }
  }

  const existingMotionIds = new Set(exerciseRows.map((r) => Number(r.motion_id)));
  const validModules = candidateModules
    .map((m) => ({
      name: m.name,
      items: m.items.filter((it) => existingMotionIds.has(it.motion_id)),
    }))
    .filter((m) => m.items.length > 0);

  if (validModules.length === 0) {
    return errorJson("no_actions", 400, { message: "至少要有一个有效动作" });
  }

  const motionIds = Array.from(
    new Set(validModules.flatMap((m) => m.items.map((it) => it.motion_id))),
  );
  const muscleRows = exerciseRows.filter(
    (r) => r.primary_muscles && r.primary_muscles !== "[]",
  ) as { primary_muscles: string }[];

  const cycleId = Number.isInteger(Number(body.cycle_id)) && Number(body.cycle_id) > 0
    ? Number(body.cycle_id)
    : null;
  const cycleDayIndex = Number.isInteger(Number(body.cycle_day_index)) && Number(body.cycle_day_index) > 0
    ? Number(body.cycle_day_index)
    : null;
  let cycleRound = Number.isInteger(Number(body.cycle_round)) && Number(body.cycle_round) > 0
    ? Number(body.cycle_round)
    : null;

  if (cycleId !== null && cycleRound === null) {
    try {
      const cRow = await env.DB.prepare(
        "SELECT round_count FROM training_cycles WHERE id=? AND user_id=?",
      ).bind(cycleId, userId).first<{ round_count: number }>();
      if (cRow) cycleRound = (Number(cRow.round_count) || 0) + 1;
    } catch {
      // ignore if table not present
    }
  }

  const readinessJson = body.readiness && typeof body.readiness === "object"
    ? JSON.stringify(body.readiness)
    : null;
  const postFeedbackJson = body.post_feedback && typeof body.post_feedback === "object"
    ? JSON.stringify(body.post_feedback)
    : null;

  const { trainingId, hasExtendedCols } = await insertSessionWithNegativeIdRetry(env, userId, {
    startTime,
    endTime,
    date,
    month,
    name,
    goalParts: body.goal_parts || [],
    stage: body.stage || null,
    note: body.note || null,
    source,
    cycleId,
    cycleDayIndex,
    cycleRound,
    readinessJson,
    postFeedbackJson,
  });

  // Level 1: modules
  const modStmts: D1PreparedStatement[] = validModules.map((m, mi) =>
    env.DB.prepare(
      `INSERT INTO modules (user_id, training_id, data_order, module_name, required, training_total_num)
       VALUES (?, ?, ?, ?, ?, ?) RETURNING id`,
    ).bind(userId, trainingId, mi, m.name || `模块 ${mi + 1}`, 1, m.items.length),
  );
  const level1Res = await batchChunked<{ id: number }>(env.DB, modStmts);

  // Level 2: load_groups
  const lgStmts: D1PreparedStatement[] = [];
  const lgMeta: { moduleId: number; items: VerifiedItemInput[] }[] = [];
  for (let mi = 0; mi < validModules.length; mi++) {
    const moduleId = level1Res[mi].results?.[0]?.id;
    if (!moduleId) continue;
    lgMeta.push({ moduleId, items: validModules[mi].items });
    lgStmts.push(
      env.DB.prepare(
        `INSERT INTO load_groups (user_id, training_id, module_id, data_order, show_order, load_type, org_type, group_name, required, disabled)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?) RETURNING id`,
      ).bind(userId, trainingId, moduleId, 0, 0, "抗阻力组", "single", null, 1, 0),
    );
  }
  const lgRes = await batchChunked<{ id: number }>(env.DB, lgStmts);

  // Level 3: action_motions
  const amStmts: D1PreparedStatement[] = [];
  const amMeta: { motionId: number; sets: SetInput[] }[] = [];
  for (let li = 0; li < lgMeta.length; li++) {
    const loadGroupId = lgRes[li].results?.[0]?.id;
    if (!loadGroupId) continue;
    const { moduleId, items } = lgMeta[li];
    for (let ii = 0; ii < items.length; ii++) {
      const item = items[ii];
      const sets = item.sets;
      const rms = sets.map((s) => Number(s.rm_kg) || 0).filter((x) => x > 0);
      const reps = sets.map((s) => Number(s.times) || 0).filter((x) => x > 0);
      const maxRm = rms.length ? Math.max(...rms) : null;
      const maxReps = reps.length ? Math.max(...reps) : null;
      const firstInterval = sets[0]?.interval_s ?? null;

      amMeta.push({ motionId: item.motion_id, sets });
      amStmts.push(
        env.DB.prepare(
          `INSERT INTO action_motions (user_id, training_id, module_id, load_group_id, motion_id, data_order, show_order, required, description, date, max_rm_kg, max_reps, first_set_interval)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) RETURNING id`,
        ).bind(
          userId, trainingId, moduleId, loadGroupId,
          item.motion_id, ii, ii, 1,
          item.description || null,
          date,
          maxRm, maxReps,
          firstInterval ? String(firstInterval) : null,
        ),
      );
    }
  }
  const amRes = await batchChunked<{ id: number }>(env.DB, amStmts);

  // Level 4: action_sets + session_body_load
  const level4Stmts: D1PreparedStatement[] = [];
  for (let ai = 0; ai < amMeta.length; ai++) {
    const actionMotionId = amRes[ai].results?.[0]?.id;
    if (!actionMotionId) continue;
    const { motionId, sets } = amMeta[ai];
    for (let si = 0; si < sets.length; si++) {
      const s = sets[si];
      if (hasExtendedCols) {
        level4Stmts.push(
          env.DB.prepare(
            `INSERT INTO action_sets (user_id, action_motion_id, motion_id, data_order, required, alternate, rm_kg, times, second, interval_raw, interval_min_s, interval_max_s, date, set_type, rir, technique_tag)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          ).bind(
            userId, actionMotionId, motionId,
            si,
            s.required === false ? 0 : 1,
            0,
            s.rm_kg ?? null,
            s.times ?? null,
            s.second ?? null,
            s.interval_s ? String(s.interval_s) : null,
            s.interval_s ?? null,
            s.interval_s ?? null,
            date,
            normalizeSetType(s.set_type),
            normalizeRir(s.rir),
            normalizeTechniqueTag(s.technique_tag),
          ),
        );
      } else {
        level4Stmts.push(
          env.DB.prepare(
            `INSERT INTO action_sets (user_id, action_motion_id, motion_id, data_order, required, alternate, rm_kg, times, second, interval_raw, interval_min_s, interval_max_s, date)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          ).bind(
            userId, actionMotionId, motionId,
            si,
            s.required === false ? 0 : 1,
            0,
            s.rm_kg ?? null,
            s.times ?? null,
            s.second ?? null,
            s.interval_s ? String(s.interval_s) : null,
            s.interval_s ?? null,
            s.interval_s ?? null,
            date,
          ),
        );
      }
    }
  }

  if (muscleRows.length > 0) {
    const bodyPartCount = new Map<string, number>();
    for (const r of muscleRows) {
      for (const m of parseJsonArray(r.primary_muscles)) {
        bodyPartCount.set(m, (bodyPartCount.get(m) || 0) + 1);
      }
    }
    for (const [bp, n] of bodyPartCount) {
      const level = n >= 3 ? "high" : n >= 2 ? "mid" : "low";
      level4Stmts.push(
        env.DB.prepare(
          "INSERT OR IGNORE INTO session_body_load (user_id, training_id, body_part, level) VALUES (?, ?, ?, ?)",
        ).bind(userId, trainingId, bp, level),
      );
    }
  }

  if (level4Stmts.length > 0) {
    await batchChunked(env.DB, level4Stmts);
  }

  let cycleProgress: { round_count: number; round_completed: boolean } | null = null;
  if (cycleId !== null) {
    cycleProgress = await maybeAdvanceCycleRound(env.DB, userId, cycleId, cycleDayIndex, cycleRound);
  }

  await invalidateUserAnalyticsCache(env, userId);

  return json({
    ok: true,
    training_id: trainingId,
    date,
    source,
    modules_count: validModules.length,
    actions_count: motionIds.length,
    ...(cycleId !== null ? { cycle_id: cycleId, cycle_day_index: cycleDayIndex, cycle_round: cycleRound } : {}),
    ...(cycleProgress ? { cycle_progress: cycleProgress } : {}),
  });
}
