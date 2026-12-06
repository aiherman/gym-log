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

interface SetInput {
  rm_kg?: number | null;
  times?: number | null;
  second?: number | null;
  interval_s?: number | null;
  required?: boolean;
}

interface ItemInput {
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
  },
): Promise<number> {
  const maxAttempts = 5;
  for (let attempt = 0; attempt < maxAttempts; attempt++) {
    const minRow = await env.DB.prepare(
      "SELECT MIN(training_id) AS min_id FROM sessions WHERE user_id=? AND training_id < 0",
    ).bind(userId).first<{ min_id: number | null }>();
    const trainingId = (minRow?.min_id ?? 0) - 1 - attempt;

    try {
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
      return trainingId;
    } catch (e: unknown) {
      const msg = e instanceof Error ? e.message : String(e);
      if (attempt < maxAttempts - 1 && /UNIQUE/i.test(msg)) {
        continue;
      }
      throw e;
    }
  }
  throw new Error("failed_to_allocate_training_id");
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
  const validModules = modulesInput
    .map((m) => ({
      name: m.name,
      items: (m.items || []).filter((it) => Array.isArray(it.sets) && it.sets.length > 0),
    }))
    .filter((m) => m.items.length > 0);

  if (validModules.length === 0) {
    return errorJson("no_actions", 400, { message: "至少要有一个动作" });
  }

  const trainingId = await insertSessionWithNegativeIdRetry(env, userId, {
    startTime,
    endTime,
    date,
    month,
    name,
    goalParts: body.goal_parts || [],
    stage: body.stage || null,
    note: body.note || null,
    source,
  });

  const motionIds = Array.from(
    new Set(validModules.flatMap((m) => m.items.map((it) => it.motion_id).filter(Boolean))),
  );

  // Level 1: modules + 查询 motion 对应的 primary_muscles
  const modStmts: D1PreparedStatement[] = validModules.map((m, mi) =>
    env.DB.prepare(
      `INSERT INTO modules (user_id, training_id, data_order, module_name, required, training_total_num)
       VALUES (?, ?, ?, ?, ?, ?) RETURNING id`,
    ).bind(userId, trainingId, mi, m.name || `模块 ${mi + 1}`, 1, m.items.length),
  );
  const level1Stmts: D1PreparedStatement[] = [...modStmts];
  if (motionIds.length > 0) {
    const ph = motionIds.map(() => "?").join(",");
    level1Stmts.push(
      env.DB.prepare(
        `SELECT primary_muscles FROM exercises WHERE motion_id IN (${ph}) AND primary_muscles IS NOT NULL AND primary_muscles != '[]'`,
      ).bind(...motionIds),
    );
  }
  const level1Res = await batchChunked<any>(env.DB, level1Stmts);
  const muscleRows = motionIds.length > 0
    ? ((level1Res[validModules.length].results || []) as { primary_muscles: string }[])
    : [];

  // Level 2: load_groups
  const lgStmts: D1PreparedStatement[] = [];
  const lgMeta: { moduleId: number; items: ItemInput[] }[] = [];
  for (let mi = 0; mi < validModules.length; mi++) {
    const moduleId = level1Res[mi].results?.[0]?.id as number | undefined;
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

  await invalidateUserAnalyticsCache(env, userId);

  return json({
    ok: true,
    training_id: trainingId,
    date,
    source,
    modules_count: validModules.length,
    actions_count: motionIds.length,
  });
}
