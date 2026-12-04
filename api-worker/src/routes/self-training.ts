/**
 * 自训数据（Self Training）路由
 */
import type { D1PreparedStatement, Env } from "../env";
import { formatUtcSqlDatetime, todayBjt } from "../lib/date";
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

interface CreateReq {
  name: string;
  date?: string;
  start_time?: string;
  duration_min?: number;
  note?: string;
  goal_parts?: string[];
  stage?: string | null;
  modules: ModuleInput[];
}

export function registerSelfTrainingRoutes(router: Router) {
  router.post("/api/self-training/create", async ({ request, env, targetUserId }) => {
    const body = await readJsonBody<CreateReq>(request);
    return createSelfTraining(env, targetUserId!, body, "self-manual");
  });
  router.post("/api/self-training/from-plan", async ({ request, env, targetUserId }) => {
    const body = await readJsonBody<CreateReq>(request);
    return createSelfTraining(env, targetUserId!, body, "self-runner");
  });
}

async function insertSessionWithNegativeIdRetry(
  env: Env,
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

async function createSelfTraining(
  env: Env,
  userId: string,
  body: CreateReq,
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
  const hasAnyAction = modulesInput.some((m) => (m.items || []).length > 0);
  if (!hasAnyAction) {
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

  for (let mi = 0; mi < modulesInput.length; mi++) {
    const m = modulesInput[mi];
    if (!m.items || m.items.length === 0) continue;

    const modRes = await env.DB.prepare(
      `INSERT INTO modules (user_id, training_id, data_order, module_name, required, training_total_num)
       VALUES (?, ?, ?, ?, ?, ?) RETURNING id`,
    ).bind(userId, trainingId, mi, m.name || `模块 ${mi + 1}`, 1, m.items.length).first<{ id: number }>();
    const moduleId = modRes!.id;

    const lgRes = await env.DB.prepare(
      `INSERT INTO load_groups (user_id, training_id, module_id, data_order, show_order, load_type, org_type, group_name, required, disabled)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?) RETURNING id`,
    ).bind(userId, trainingId, moduleId, 0, 0, "抗阻力组", "single", null, 1, 0).first<{ id: number }>();
    const loadGroupId = lgRes!.id;

    for (let ii = 0; ii < m.items.length; ii++) {
      const item = m.items[ii];
      const sets = Array.isArray(item.sets) ? item.sets : [];
      if (sets.length === 0) continue;

      const rms = sets.map((s) => Number(s.rm_kg) || 0).filter((x) => x > 0);
      const reps = sets.map((s) => Number(s.times) || 0).filter((x) => x > 0);
      const maxRm = rms.length ? Math.max(...rms) : null;
      const maxReps = reps.length ? Math.max(...reps) : null;
      const firstInterval = sets[0]?.interval_s ?? null;

      const amRes = await env.DB.prepare(
        `INSERT INTO action_motions (user_id, training_id, module_id, load_group_id, motion_id, data_order, show_order, required, description, date, max_rm_kg, max_reps, first_set_interval)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) RETURNING id`,
      ).bind(
        userId, trainingId, moduleId, loadGroupId,
        item.motion_id, ii, ii, 1,
        item.description || null,
        date,
        maxRm, maxReps,
        firstInterval ? String(firstInterval) : null,
      ).first<{ id: number }>();
      const actionMotionId = amRes!.id;

      const setStmts = sets.map((s, si) =>
        env.DB.prepare(
          `INSERT INTO action_sets (user_id, action_motion_id, motion_id, data_order, required, alternate, rm_kg, times, second, interval_raw, interval_min_s, interval_max_s, date)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        ).bind(
          userId, actionMotionId, item.motion_id,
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
      if (setStmts.length > 0) await env.DB.batch(setStmts);
    }
  }

  const motionIds = Array.from(
    new Set(modulesInput.flatMap((m) => (m.items || []).map((it) => it.motion_id).filter(Boolean))),
  );
  if (motionIds.length > 0) {
    const ph = motionIds.map(() => "?").join(",");
    const muscleRows = await env.DB.prepare(
      `SELECT primary_muscles FROM exercises WHERE motion_id IN (${ph}) AND primary_muscles IS NOT NULL AND primary_muscles != '[]'`,
    ).bind(...motionIds).all<{ primary_muscles: string }>();
    const bodyPartCount = new Map<string, number>();
    for (const r of muscleRows.results || []) {
      for (const m of parseJsonArray(r.primary_muscles)) {
        bodyPartCount.set(m, (bodyPartCount.get(m) || 0) + 1);
      }
    }
    const blStmts: D1PreparedStatement[] = [];
    for (const [bp, n] of bodyPartCount) {
      const level = n >= 3 ? "high" : n >= 2 ? "mid" : "low";
      blStmts.push(
        env.DB.prepare(
          "INSERT OR IGNORE INTO session_body_load (user_id, training_id, body_part, level) VALUES (?, ?, ?, ?)",
        ).bind(userId, trainingId, bp, level),
      );
    }
    if (blStmts.length > 0) await env.DB.batch(blStmts);
  }

  return json({
    ok: true,
    training_id: trainingId,
    date,
    source,
    modules_count: modulesInput.length,
    actions_count: motionIds.length,
  });
}
