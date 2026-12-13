/**
 * 训练周期（Training Cycles）、16 肌群容量池统计、预填充 Prompt 导出、JSON 导入校验与 3–4 周期动态调容路由
 */
import type { D1Database } from "../env";
import { invalidateUserAnalyticsCache } from "../lib/analytics-cache";
import { dateOffsetBjt, todayBjt } from "../lib/date";
import { VOLUME_POOL_MUSCLES, parseJsonArray, resolveVolumePoolMuscles } from "../lib/domain";
import { errorJson, json, parseIntSafe, readJsonBody, safeJson } from "../lib/http";
import type { RouteContext, Router } from "../lib/router";
import {
  type CycleDayInput,
  type CycleDiagnosisCase,
  type CycleImportPayload,
  type CycleMuscleDiagnosisInput,
  type JointDiscomfortLevel,
  type RecoveryStatus,
  diagnoseCycleReview,
  validateCyclePlan,
} from "../lib/volume-engine";
import {
  type ImportCycleRequest,
  buildMatrixStorageObject,
  buildWorkoutPlanModulesFromCycleDay,
  extractCyclePayload,
  formatValidationReport,
  importCycleFromJson,
  loadCycleDetail,
  loadUserValidationResources,
  resolveAndValidateCycle,
} from "../services/cycle-import";
import { buildCycleExportPrompt, loadFusedVolumeData } from "../services/cycle-prompt";
import { canAccessPersonalHealth } from "../services/g-health";
import { inflateRecoveryLog, loadUserTrainingProfile } from "./profile";
import { calcEstimated1RM } from "./stats";

const JOINT_TO_MUSCLES: Record<string, readonly string[]> = {
  肩: ["胸肌", "三角肌前束", "三角肌中束", "三角肌后束"],
  肘: ["肱三头肌", "肱二头肌", "胸肌", "背阔肌"],
  腕: ["胸肌", "肱二头肌", "肱三头肌"],
  腰: ["竖脊肌", "腘绳肌", "臀大肌", "股四头肌"],
  下背: ["竖脊肌", "腘绳肌", "臀大肌"],
  膝: ["股四头肌", "腘绳肌", "臀大肌"],
  髋: ["臀大肌", "臀中小肌", "大腿内收肌", "股四头肌"],
  踝: ["小腿", "股四头肌"],
};

const VALID_DIAGNOSIS_CASES = new Set<string>(["A", "B", "C", "D", "E"]);

export function registerCycleRoutes(router: Router) {
  router.get("/api/stats/volume-pools", getVolumePoolsStats);
  router.get("/api/stats/cycle-iterations", getCycleIterationsStats);
  router.get("/api/cycles/export-prompt", exportCyclePrompt);
  router.post("/api/cycles/validate", validateCycleRoute);
  router.post("/api/cycles/import-json", importCycleJsonRoute);
  router.get("/api/cycles", listCycles);
  router.get(/^\/api\/cycles\/(\d+)\/review$/, reviewCycle);
  router.post(/^\/api\/cycles\/(\d+)\/adjust$/, adjustCycle);
  router.post(/^\/api\/cycles\/(\d+)\/activate$/, activateCycle);
  router.get(/^\/api\/cycles\/(\d+)$/, getCycle);
  router.patch(/^\/api\/cycles\/(\d+)$/, patchCycle);
  router.delete(/^\/api\/cycles\/(\d+)$/, deleteCycle);
}

function daysBetween(olderDate: string | null, today: string): number | null {
  if (!olderDate) return null;
  const diff = Math.floor((Date.parse(`${today}T00:00:00Z`) - Date.parse(`${olderDate}T00:00:00Z`)) / 86400_000);
  return Number.isFinite(diff) && diff >= 0 ? diff : null;
}

async function getVolumePoolsStats({ env, url, targetUserId }: RouteContext): Promise<Response> {
  const userId = targetUserId!;
  const days = parseIntSafe(url.searchParams.get("days"), 90, 1, 365);

  const [fused, profile, activeCycleRow] = await Promise.all([
    loadFusedVolumeData(env.DB, userId, days),
    loadUserTrainingProfile(env.DB, userId),
    env.DB.prepare(
      "SELECT matrix_json FROM training_cycles WHERE user_id=? AND status='active' ORDER BY updated_at DESC LIMIT 1",
    ).bind(userId).first<{ matrix_json: string | null }>().catch(() => null),
  ]);

  const activeTargets = new Map<string, number>();
  if (activeCycleRow?.matrix_json) {
    const parsed = safeJson<any>(activeCycleRow.matrix_json);
    const list = Array.isArray(parsed?.muscle_pools) ? parsed.muscle_pools : Array.isArray(parsed) ? parsed : [];
    for (const item of list) {
      if (item && typeof item.muscle === "string" && Number.isFinite(Number(item.weekly_direct_sets))) {
        activeTargets.set(item.muscle, Number(item.weekly_direct_sets));
      }
    }
  }

  const profileByMuscle = new Map(profile.muscle_priorities.map((m) => [m.muscle, m]));

  const pools = fused.volume.pools.map((p) => {
    const pConf = profileByMuscle.get(p.muscle);
    const cycleTarget = activeTargets.get(p.muscle);
    const targetWeekly = cycleTarget !== undefined
      ? cycleTarget
      : (pConf ? pConf.target_weekly_sets : null);
    return {
      ...p,
      effective_sets: p.effective_total_sets,
      target_weekly_sets: targetWeekly,
      explore_range: pConf?.explore_range ?? null,
      priority: pConf?.priority ?? null,
      last_trained_days_ago: daysBetween(p.last_trained_date, fused.today),
    };
  });

  return json({
    days: fused.days,
    since: fused.since,
    today: fused.today,
    total_working_sets: fused.volume.total_working_sets,
    total_warmup_sets: fused.volume.total_warmup_sets,
    weekly_avg_working_sets: fused.volume.weekly_avg_working_sets,
    sessions_analyzed: fused.sessions_analyzed,
    pt_sessions: fused.pt_sessions,
    self_sessions: fused.self_sessions,
    pools,
    group_cardio: fused.group_cardio,
    heatmap: fused.heatmap,
  });
}

async function exportCyclePrompt({ env, url, user, targetUserId }: RouteContext): Promise<Response> {
  const userId = targetUserId!;
  const modeParam = (url.searchParams.get("mode") || "json").toLowerCase();
  const mode: "json" | "discuss" = modeParam === "discuss" ? "discuss" : "json";
  const days = parseIntSafe(url.searchParams.get("days"), 90, 7, 365);

  const result = await buildCycleExportPrompt(env.DB, userId, {
    mode,
    days,
    env,
    canUseHealth: canAccessPersonalHealth(user, targetUserId),
  });
  return json(result);
}

async function validateCycleRoute({ request, env, targetUserId }: RouteContext): Promise<Response> {
  const userId = targetUserId!;
  const body = await readJsonBody<{
    payload?: unknown;
    raw_text?: string;
    exercise_overrides?: Record<string, number>;
    days?: unknown;
    cycle?: unknown;
  }>(request);

  const directPayload = body.payload ?? (Array.isArray(body.days) ? body : undefined);
  const extracted = extractCyclePayload(body.raw_text, directPayload);
  if (!extracted.ok) {
    return errorJson(extracted.error, 400, { message: extracted.message });
  }

  const resolved = await resolveAndValidateCycle(
    env.DB,
    userId,
    extracted.data,
    body.exercise_overrides,
  );

  return json({
    validation: resolved.validation,
    resolved_matches: resolved.resolved_matches,
    unmatched: resolved.unmatched,
    parsed: resolved.parsed,
  });
}

async function importCycleJsonRoute({ request, env, targetUserId }: RouteContext): Promise<Response> {
  const userId = targetUserId!;
  const body = await readJsonBody<ImportCycleRequest>(request);
  const result = await importCycleFromJson(env, userId, body);
  return json(result.body, result.status);
}

async function listCycles({ env, targetUserId }: RouteContext): Promise<Response> {
  const userId = targetUserId!;
  const rows = await env.DB.prepare(
    `SELECT id, name, split_label, train_days, rest_days, target_weekly_sets,
            round_count, status, source, notes, created_at, updated_at
     FROM training_cycles
     WHERE user_id = ?
     ORDER BY CASE WHEN status='active' THEN 0 ELSE 1 END, updated_at DESC, id DESC`,
  ).bind(userId).all<Record<string, unknown>>();

  const items = (rows.results || []).map((r) => {
    const trainDays = Number(r.train_days) || 0;
    const targetWeekly = r.target_weekly_sets != null ? Number(r.target_weekly_sets) : null;
    return {
      id: Number(r.id),
      name: String(r.name),
      split_label: typeof r.split_label === "string" ? r.split_label : `${r.train_days}练${r.rest_days}休`,
      train_days: trainDays,
      rest_days: Number(r.rest_days) || 0,
      target_weekly_sets: targetWeekly,
      target_daily_avg_sets: targetWeekly != null && trainDays > 0
        ? Math.round((targetWeekly / trainDays) * 10) / 10
        : null,
      round_count: Number(r.round_count) || 0,
      status: String(r.status),
      source: typeof r.source === "string" ? r.source : "external_ai",
      notes: typeof r.notes === "string" ? r.notes : null,
      created_at: r.created_at,
      updated_at: r.updated_at,
    };
  });

  const activeItem = items.find((c) => c.status === "active") ?? null;
  const activeDetail = activeItem ? await loadCycleDetail(env.DB, userId, activeItem.id) : null;

  return json({
    items,
    active_cycle: activeDetail,
    active: activeDetail,
  });
}

async function getCycle({ env, targetUserId, params }: RouteContext): Promise<Response> {
  const userId = targetUserId!;
  const cycleId = Number(params[0]);
  const detail = await loadCycleDetail(env.DB, userId, cycleId);
  if (!detail) return errorJson("not_found", 404);
  return json({ ...detail, cycle: detail });
}

async function patchCycle({ request, env, targetUserId, params }: RouteContext): Promise<Response> {
  const userId = targetUserId!;
  const cycleId = Number(params[0]);
  const existing = await loadCycleDetail(env.DB, userId, cycleId);
  if (!existing) return errorJson("not_found", 404);

  const body = await readJsonBody<{
    name?: string;
    notes?: string | null;
    split_label?: string;
    train_days?: number;
    rest_days?: number;
    target_weekly_sets?: number;
    matrix?: any;
    muscle_pools?: any[];
    days?: any[];
  }>(request);

  const resources = await loadUserValidationResources(env.DB, userId);

  const nextName = typeof body.name === "string" && body.name.trim() ? body.name.trim() : String(existing.name);
  const nextNotes = body.notes !== undefined ? (typeof body.notes === "string" ? body.notes.trim() : null) : (existing.notes as string | null);

  let nextDays: CycleDayInput[] = ((existing.days as any[]) || []).map((d) => ({
    day_index: Number(d.day_index),
    day_type: d.day_type === "rest" ? "rest" : "train",
    title: String(d.title),
    priority_muscles: parseJsonArray(d.priority_muscles),
    estimated_duration_min: d.estimated_duration_min != null ? Number(d.estimated_duration_min) : null,
    modules: Array.isArray(d.modules) ? d.modules : [],
  }));

  if (Array.isArray(body.days) && body.days.length > 0) {
    const existingByDayIndex = new Map<number, any>();
    for (const d of (existing.days as any[]) || []) {
      existingByDayIndex.set(Number(d.day_index), d);
    }

    nextDays = body.days.map((d: any, idx: number) => ({
      day_index: Number.isInteger(Number(d.day_index)) && Number(d.day_index) > 0 ? Number(d.day_index) : idx + 1,
      day_type: d.day_type === "rest" ? "rest" : "train",
      title: String(d.title || `D${idx + 1}`).trim(),
      priority_muscles: parseJsonArray(d.priority_muscles),
      estimated_duration_min: d.estimated_duration_min != null && Number.isFinite(Number(d.estimated_duration_min))
        ? Number(d.estimated_duration_min)
        : null,
      modules: Array.isArray(d.modules) ? d.modules : [],
    }));

    // Replace cycle_days and update/create linked workout_plans
    await env.DB.prepare("DELETE FROM cycle_days WHERE cycle_id=?").bind(cycleId).run();
    for (const d of nextDays) {
      const prevDay = existingByDayIndex.get(d.day_index);
      let workoutPlanId: number | null = prevDay?.workout_plan_id ?? null;

      if (d.day_type === "train" && d.modules.length > 0) {
        const planModules = buildWorkoutPlanModulesFromCycleDay(d, resources.catalogMap);
        if (workoutPlanId) {
          await env.DB.prepare(
            `UPDATE workout_plans
             SET name=?, goal_parts=?, duration_min=?, modules_json=?, updated_at=datetime('now')
             WHERE id=? AND user_id=?`,
          ).bind(
            `${nextName} · ${d.title}`,
            JSON.stringify(d.priority_muscles || []),
            d.estimated_duration_min ?? 60,
            JSON.stringify(planModules),
            workoutPlanId,
            userId,
          ).run();
        } else {
          const insertedPlan = await env.DB.prepare(
            `INSERT INTO workout_plans
              (user_id, name, stage, stage_name, goal_parts, duration_min, source, reasoning, modules_json)
             VALUES (?, ?, 'P3', '容量切割周期', ?, ?, 'cycle_import', ?, ?) RETURNING id`,
          ).bind(
            userId,
            `${nextName} · ${d.title}`,
            JSON.stringify(d.priority_muscles || []),
            d.estimated_duration_min ?? 60,
            nextNotes || `由周期「${nextName}」更新`,
            JSON.stringify(planModules),
          ).first<{ id: number }>();
          workoutPlanId = insertedPlan?.id != null ? Number(insertedPlan.id) : null;
        }
      } else {
        workoutPlanId = null;
      }

      await env.DB.prepare(
        `INSERT INTO cycle_days
          (cycle_id, day_index, day_type, title, priority_muscles_json, estimated_duration_min, workout_plan_id)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
      ).bind(
        cycleId,
        d.day_index,
        d.day_type,
        d.title,
        JSON.stringify(d.priority_muscles || []),
        d.estimated_duration_min ?? null,
        workoutPlanId,
      ).run();
    }
  }

  const nextTrainDays = Number.isInteger(Number(body.train_days))
    ? Number(body.train_days)
    : nextDays.filter((d) => d.day_type === "train").length;
  const nextRestDays = Number.isInteger(Number(body.rest_days))
    ? Number(body.rest_days)
    : nextDays.filter((d) => d.day_type === "rest").length;
  const nextSplitLabel = typeof body.split_label === "string" && body.split_label.trim()
    ? body.split_label.trim()
    : (Array.isArray(body.days) ? `${nextTrainDays}练${nextRestDays}休` : String(existing.split_label || `${nextTrainDays}练${nextRestDays}休`));

  const nextMusclePools = Array.isArray(body.muscle_pools)
    ? body.muscle_pools
    : Array.isArray(body.matrix?.muscle_pools)
      ? body.matrix.muscle_pools
      : Array.isArray(existing.muscle_pools)
        ? (existing.muscle_pools as any[])
        : [];

  const payloadForValidation: CycleImportPayload = {
    schema_version: "1.0",
    cycle: {
      name: nextName,
      split_label: nextSplitLabel,
      train_days: nextTrainDays,
      rest_days: nextRestDays,
      target_weekly_working_sets: body.target_weekly_sets ?? undefined,
      notes: nextNotes,
    },
    muscle_pools: nextMusclePools,
    days: nextDays,
  };

  const rawValidation = validateCyclePlan(payloadForValidation, resources.validationCtx);
  const validation = formatValidationReport(rawValidation);
  const computedMatrix = buildMatrixStorageObject(payloadForValidation, rawValidation);
  const finalMatrix = body.matrix && typeof body.matrix === "object" && !Array.isArray(body.matrix)
    ? { ...computedMatrix, ...body.matrix, muscle_pools: nextMusclePools.length > 0 ? nextMusclePools : computedMatrix.muscle_pools }
    : computedMatrix;
  const nextTargetWeekly = body.target_weekly_sets != null && Number.isFinite(Number(body.target_weekly_sets))
    ? Math.round(Number(body.target_weekly_sets))
    : Math.round(rawValidation.summary.weekly_working_sets);

  await env.DB.prepare(
    `UPDATE training_cycles
     SET name=?, split_label=?, train_days=?, rest_days=?, target_weekly_sets=?,
         matrix_json=?, validation_json=?, notes=?, updated_at=datetime('now')
     WHERE id=? AND user_id=?`,
  ).bind(
    nextName,
    nextSplitLabel,
    nextTrainDays,
    nextRestDays,
    nextTargetWeekly,
    JSON.stringify(finalMatrix),
    JSON.stringify(validation),
    nextNotes,
    cycleId,
    userId,
  ).run();

  await invalidateUserAnalyticsCache(env, userId);

  const updated = await loadCycleDetail(env.DB, userId, cycleId);
  return json({ ok: true, cycle: updated, validation });
}

async function activateCycle({ env, targetUserId, params }: RouteContext): Promise<Response> {
  const userId = targetUserId!;
  const cycleId = Number(params[0]);
  const exists = await env.DB.prepare(
    "SELECT id FROM training_cycles WHERE id=? AND user_id=?",
  ).bind(cycleId, userId).first<{ id: number }>();
  if (!exists) return errorJson("not_found", 404);

  await env.DB.batch([
    env.DB.prepare(
      "UPDATE training_cycles SET status='archived', updated_at=datetime('now') WHERE user_id=? AND status='active' AND id != ?",
    ).bind(userId, cycleId),
    env.DB.prepare(
      "UPDATE training_cycles SET status='active', updated_at=datetime('now') WHERE id=? AND user_id=?",
    ).bind(cycleId, userId),
  ]);

  await invalidateUserAnalyticsCache(env, userId);

  const cycle = await loadCycleDetail(env.DB, userId, cycleId);
  return json({ ok: true, cycle });
}

async function deleteCycle({ env, targetUserId, params }: RouteContext): Promise<Response> {
  const userId = targetUserId!;
  const cycleId = Number(params[0]);
  const res = await env.DB.prepare(
    "DELETE FROM training_cycles WHERE id=? AND user_id=?",
  ).bind(cycleId, userId).run();
  if ((res.meta?.changes ?? 0) === 0) return errorJson("not_found", 404);

  await invalidateUserAnalyticsCache(env, userId);
  return json({ ok: true, deleted_id: cycleId });
}

function jointAffectsMuscle(jointName: string, muscle: string): boolean {
  for (const [kw, muscles] of Object.entries(JOINT_TO_MUSCLES)) {
    if (jointName.includes(kw) && muscles.includes(muscle)) return true;
  }
  return false;
}

function severityRank(level: JointDiscomfortLevel): number {
  if (level === "severe") return 3;
  if (level === "moderate") return 2;
  if (level === "mild") return 1;
  return 0;
}

function normalizeSeverity(raw: string): JointDiscomfortLevel {
  const s = raw.trim().toLowerCase();
  if (s === "severe" || s.includes("明显") || s.includes("严重") || s.includes("剧痛")) return "severe";
  if (s === "moderate" || s.includes("中")) return "moderate";
  if (s === "mild" || s.includes("轻") || s.includes("紧绷")) return "mild";
  return "none";
}

async function reviewCycle({ env, targetUserId, params }: RouteContext): Promise<Response> {
  const userId = targetUserId!;
  const cycleId = Number(params[0]);
  const cycle = await loadCycleDetail(env.DB, userId, cycleId);
  if (!cycle) return errorJson("not_found", 404);

  const since28 = dateOffsetBjt(-27);
  const since42 = dateOffsetBjt(-41);

  const [recRes, cycleSetsRes, fallbackSetsRes, sessFeedbackRes, altExRes] = await env.DB.batch<Record<string, unknown>>([
    env.DB.prepare(
      `SELECT date, sleep_hours, sleep_quality, stress_level, fatigue_level,
              bodyweight_kg, soreness_json, joint_discomfort_json, cardio_note, updated_at
       FROM recovery_logs
       WHERE user_id = ? AND date >= ?
       ORDER BY date DESC`,
    ).bind(userId, since28),
    env.DB.prepare(
      `SELECT s.training_id, s.date, s.cycle_round, act.motion_id, act.rm_kg, act.times, act.set_type,
              e.name, e.primary_muscles
       FROM sessions s
       JOIN action_motions am ON am.user_id = s.user_id AND am.training_id = s.training_id
       JOIN action_sets act ON act.action_motion_id = am.id
       JOIN exercises e ON e.motion_id = act.motion_id
       WHERE s.user_id = ? AND s.cycle_id = ? AND act.rm_kg > 0
       ORDER BY s.date ASC, s.training_id ASC`,
    ).bind(userId, cycleId),
    env.DB.prepare(
      `SELECT s.training_id, s.date, act.motion_id, act.rm_kg, act.times, act.set_type,
              e.name, e.primary_muscles
       FROM sessions s
       JOIN action_motions am ON am.user_id = s.user_id AND am.training_id = s.training_id
       JOIN action_sets act ON act.action_motion_id = am.id
       JOIN exercises e ON e.motion_id = act.motion_id
       WHERE s.user_id = ? AND s.date >= ? AND act.rm_kg > 0
       ORDER BY s.date ASC, s.training_id ASC`,
    ).bind(userId, since42),
    env.DB.prepare(
      `SELECT date, cycle_round, post_feedback_json
       FROM sessions
       WHERE user_id = ? AND (cycle_id = ? OR date >= ?) AND post_feedback_json IS NOT NULL
       ORDER BY date DESC LIMIT 40`,
    ).bind(userId, cycleId, since28),
    env.DB.prepare(
      `SELECT motion_id, name, primary_muscles, recovery_cost_tier
       FROM exercises
       WHERE (is_custom = 0 OR is_custom IS NULL OR created_by_user_id = ?)
         AND (category IS NULL OR category NOT IN ('mobility','recovery','activation','assessment'))
       ORDER BY total_occurrences DESC LIMIT 120`,
    ).bind(userId),
  ]);

  const recoveryLogs = (recRes.results || []).map(inflateRecoveryLog);
  const avgNum = (vals: (number | null)[]) => {
    const valid = vals.filter((v): v is number => v !== null && Number.isFinite(v));
    if (!valid.length) return null;
    return Math.round((valid.reduce((a, b) => a + b, 0) / valid.length) * 10) / 10;
  };
  const avgSleepHours = avgNum(recoveryLogs.map((l) => l.sleep_hours));
  const avgSleepQuality = avgNum(recoveryLogs.map((l) => l.sleep_quality));
  const avgStress = avgNum(recoveryLogs.map((l) => l.stress_level));
  const avgFatigue = avgNum(recoveryLogs.map((l) => l.fatigue_level));

  // Track per-muscle soreness and joint discomfort from recovery logs + post_feedback
  const sorenessCountByMuscle = new Map<string, number>();
  const jointEventsByMuscle = new Map<string, { severity: JointDiscomfortLevel; count: number; joints: Set<string> }>();

  const recordJoint = (joint: string, rawSev: string) => {
    const sev = normalizeSeverity(rawSev);
    if (sev === "none") return;
    for (const m of VOLUME_POOL_MUSCLES) {
      if (jointAffectsMuscle(joint, m)) {
        const cur = jointEventsByMuscle.get(m) || { severity: "none" as JointDiscomfortLevel, count: 0, joints: new Set<string>() };
        if (severityRank(sev) > severityRank(cur.severity)) cur.severity = sev;
        cur.count++;
        cur.joints.add(joint);
        jointEventsByMuscle.set(m, cur);
      }
    }
  };

  for (const log of recoveryLogs) {
    for (const rawSore of log.soreness) {
      for (const m of resolveVolumePoolMuscles([rawSore])) {
        sorenessCountByMuscle.set(m, (sorenessCountByMuscle.get(m) || 0) + 1);
      }
    }
    for (const j of log.joint_discomfort) {
      recordJoint(j.joint, j.severity);
    }
  }

  let lowLocalRecoveryFeedbacks = 0;
  for (const fbRow of sessFeedbackRes.results || []) {
    const fb = safeJson<Record<string, unknown>>(fbRow.post_feedback_json);
    if (!fb || typeof fb !== "object") continue;
    if (fb.local_recovery != null && Number(fb.local_recovery) <= 2) {
      lowLocalRecoveryFeedbacks++;
    }
    if (Array.isArray(fb.joint_discomfort)) {
      for (const j of fb.joint_discomfort as any[]) {
        if (typeof j === "string") recordJoint(j, "mild");
        else if (j && typeof j.joint === "string") recordJoint(j.joint, String(j.severity || "mild"));
      }
    }
  }

  // Compute per-muscle e1RM change % across working sets (prefer cycle-linked sessions, fallback to recent 42d)
  const setSource = (cycleSetsRes.results || []).length > 0 ? (cycleSetsRes.results || []) : (fallbackSetsRes.results || []);
  const e1rmSeriesByMuscleMotion = new Map<string, Map<number, { date: string; best: number }[]>>();

  for (const r of setSource) {
    if (r.set_type === "warmup" || r.set_type === "other") continue;
    const kg = Number(r.rm_kg) || 0;
    const reps = Number(r.times) || 1;
    if (kg <= 0) continue;
    const e1 = calcEstimated1RM(kg, reps);
    const mid = Number(r.motion_id);
    const dt = String(r.date);
    for (const m of resolveVolumePoolMuscles(r.primary_muscles as string | null)) {
      let byMotion = e1rmSeriesByMuscleMotion.get(m);
      if (!byMotion) {
        byMotion = new Map();
        e1rmSeriesByMuscleMotion.set(m, byMotion);
      }
      let arr = byMotion.get(mid);
      if (!arr) {
        arr = [];
        byMotion.set(mid, arr);
      }
      const existingPt = arr.find((x) => x.date === dt);
      if (existingPt) {
        if (e1 > existingPt.best) existingPt.best = e1;
      } else {
        arr.push({ date: dt, best: e1 });
      }
    }
  }

  // Index alternative low/medium recovery exercises by muscle
  const altsByMuscle = new Map<string, string[]>();
  for (const ex of altExRes.results || []) {
    const tier = String(ex.recovery_cost_tier || "");
    if (tier === "high") continue;
    for (const m of resolveVolumePoolMuscles(ex.primary_muscles as string | null)) {
      const list = altsByMuscle.get(m) || [];
      if (list.length < 4 && !list.includes(String(ex.name))) {
        list.push(String(ex.name));
        altsByMuscle.set(m, list);
      }
    }
  }

  // Build weekly sets per muscle from cycle matrix/pools
  const weeklySetsByMuscle = new Map<string, number>();
  for (const pool of (cycle.muscle_pools as any[]) || []) {
    if (pool && typeof pool.muscle === "string") {
      weeklySetsByMuscle.set(pool.muscle, Number(pool.weekly_direct_sets) || 0);
    }
  }
  const activeMuscles = VOLUME_POOL_MUSCLES.filter((m) => (weeklySetsByMuscle.get(m) || 0) > 0);
  const musclesToReview = activeMuscles.length > 0 ? activeMuscles : [...VOLUME_POOL_MUSCLES];
  const roundCount = Number(cycle.round_count) || 0;

  const diagInputs: CycleMuscleDiagnosisInput[] = [];
  const metaByMuscle = new Map<string, { progress_trend: "up" | "flat" | "down" | "unknown"; recovery_status: "good" | "local_fatigue" | "systemic_fatigue" | "joint_issue" }>();

  for (const muscle of musclesToReview) {
    const currentSets = weeklySetsByMuscle.get(muscle) || 0;
    const byMotion = e1rmSeriesByMuscleMotion.get(muscle);
    const pctChanges: number[] = [];
    if (byMotion) {
      for (const pts of byMotion.values()) {
        pts.sort((a, b) => a.date.localeCompare(b.date));
        if (pts.length >= 2 && pts[0].best > 0) {
          const pct = ((pts[pts.length - 1].best - pts[0].best) / pts[0].best) * 100;
          pctChanges.push(pct);
        }
      }
    }
    const avgPct = pctChanges.length > 0
      ? Math.round((pctChanges.reduce((a, b) => a + b, 0) / pctChanges.length) * 10) / 10
      : null;

    const soreCount = sorenessCountByMuscle.get(muscle) || 0;
    const localRecovery: RecoveryStatus =
      soreCount >= 4 || (soreCount >= 2 && lowLocalRecoveryFeedbacks >= 2)
        ? "poor"
        : soreCount === 0
          ? "good"
          : "adequate";

    const jointEv = jointEventsByMuscle.get(muscle);
    const jointLevel: JointDiscomfortLevel = jointEv?.severity ?? "none";
    const jointRounds = jointEv ? Math.min(4, jointEv.count) : 0;

    diagInputs.push({
      muscle,
      current_weekly_sets: currentSets,
      rounds_completed: roundCount,
      e1rm_change_pct: avgPct,
      local_recovery: localRecovery,
      local_soreness_persistent: soreCount >= 4,
      avg_sleep_hours: avgSleepHours,
      avg_sleep_quality: avgSleepQuality,
      avg_stress_level: avgStress,
      avg_fatigue_level: avgFatigue,
      joint_discomfort: jointLevel,
      joint_discomfort_rounds: jointRounds,
      affected_joints: jointEv ? [...jointEv.joints] : [],
      prerequisites_confirmed: true,
    });

    const pTrend: "up" | "flat" | "down" | "unknown" =
      avgPct === null ? "unknown" : avgPct >= 1.5 ? "up" : avgPct <= -1.5 ? "down" : "flat";
    const rStatus: "good" | "local_fatigue" | "systemic_fatigue" | "joint_issue" =
      jointLevel === "severe" || jointLevel === "moderate" || (jointLevel === "mild" && jointRounds >= 2)
        ? "joint_issue"
        : (avgSleepHours != null && avgSleepHours < 6) || (avgFatigue != null && avgFatigue >= 4)
          ? "systemic_fatigue"
          : localRecovery === "poor"
            ? "local_fatigue"
            : "good";
    metaByMuscle.set(muscle, { progress_trend: pTrend, recovery_status: rStatus });
  }

  const batchReview = diagnoseCycleReview(diagInputs, { maxAdjustMuscles: 2 });

  const formatDiag = (d: (typeof batchReview.diagnoses)[number]) => {
    const meta = metaByMuscle.get(d.muscle);
    const jointEv = jointEventsByMuscle.get(d.muscle);
    return {
      ...d,
      title: d.case_label,
      summary: d.rationale,
      suggested_delta: d.recommended_delta_sets,
      current_weekly_sets: d.old_weekly_sets,
      suggested_weekly_sets: d.new_weekly_sets,
      progress_trend: meta?.progress_trend ?? "unknown",
      recovery_status: meta?.recovery_status ?? "good",
      joint_warning: d.diagnosis_case === "E"
        ? (d.seek_professional_eval
            ? `检测到明显或持续关节不适（${jointEv ? [...jointEv.joints].join("、") : "相关关节"}），建议暂停痛点负荷并接受专业评估。`
            : `存在轻度关节不适（${jointEv ? [...jointEv.joints].join("、") : "相关关节"}），建议降低频次并替换低关节剪切力动作。`)
        : null,
      alternatives: altsByMuscle.get(d.muscle) || [],
    };
  };

  return json({
    cycle_id: cycleId,
    cycle_name: cycle.name,
    round_count: roundCount,
    rounds_recommended: roundCount >= 3,
    systemic_recovery: {
      avg_sleep_hours: avgSleepHours,
      avg_sleep_quality: avgSleepQuality,
      avg_fatigue: avgFatigue,
      avg_stress: avgStress,
      deload_recommended: batchReview.deload_recommended,
    },
    diagnoses: batchReview.diagnoses.map(formatDiag),
    priority_adjustments: batchReview.priority_adjustments.map(formatDiag),
    deferred_adjustments: batchReview.deferred_adjustments.map(formatDiag),
    guardrail_max_muscles: batchReview.max_adjust_muscles,
  });
}

async function adjustCycle({ request, env, targetUserId, params }: RouteContext): Promise<Response> {
  const userId = targetUserId!;
  const cycleId = Number(params[0]);
  const cycle = await loadCycleDetail(env.DB, userId, cycleId);
  if (!cycle) return errorJson("not_found", 404);

  const body = await readJsonBody<{
    adjustments?: {
      muscle?: string;
      diagnosis_case?: string;
      old_weekly_sets?: number;
      new_weekly_sets?: number;
      delta?: number;
      rationale?: string;
    }[];
    muscle?: string;
    diagnosis_case?: string;
    old_weekly_sets?: number;
    new_weekly_sets?: number;
    delta?: number;
    rationale?: string;
    enforce_guardrail?: boolean;
  }>(request);

  const rawList = Array.isArray(body.adjustments)
    ? body.adjustments
    : body.muscle
      ? [body]
      : [];

  if (rawList.length === 0) {
    return errorJson("adjustments_required", 400, { message: "请至少选择 1 个需要调整的肌群" });
  }

  const matrixObj = (cycle.matrix && typeof cycle.matrix === "object" && !Array.isArray(cycle.matrix)
    ? { ...(cycle.matrix as Record<string, any>) }
    : { muscle_pools: Array.isArray(cycle.muscle_pools) ? [...(cycle.muscle_pools as any[])] : [] }) as Record<string, any>;

  const poolsList: any[] = Array.isArray(matrixObj.muscle_pools)
    ? matrixObj.muscle_pools.map((p: any) => ({ ...p }))
    : [];

  const roundFrom = Number(cycle.round_count) || 0;
  const roundTo = roundFrom + 1;

  const normalizedAdjustments: {
    muscle: string;
    diagnosis_case: CycleDiagnosisCase;
    old_weekly_sets: number;
    new_weekly_sets: number;
    rationale: string;
  }[] = [];

  for (const item of rawList) {
    const rawMuscle = typeof item.muscle === "string" ? item.muscle.trim() : "";
    if (!rawMuscle) return errorJson("invalid_muscle", 400, { message: "肌群名称不能为空" });
    const resolved = resolveVolumePoolMuscles([rawMuscle]);
    const muscle = resolved[0] || rawMuscle;

    const diagCase = typeof item.diagnosis_case === "string" && VALID_DIAGNOSIS_CASES.has(item.diagnosis_case.trim().toUpperCase())
      ? (item.diagnosis_case.trim().toUpperCase() as CycleDiagnosisCase)
      : "B";

    const existingPool = poolsList.find((p) => p.muscle === muscle);
    const oldSets = item.old_weekly_sets != null && Number.isFinite(Number(item.old_weekly_sets))
      ? Math.max(0, Math.round(Number(item.old_weekly_sets)))
      : existingPool
        ? Math.max(0, Math.round(Number(existingPool.weekly_direct_sets) || 0))
        : 0;

    let newSets: number;
    if (item.new_weekly_sets != null && Number.isFinite(Number(item.new_weekly_sets))) {
      newSets = Math.max(0, Math.min(40, Math.round(Number(item.new_weekly_sets))));
    } else if (item.delta != null && Number.isFinite(Number(item.delta))) {
      newSets = Math.max(0, Math.min(40, Math.round(oldSets + Number(item.delta))));
    } else {
      return errorJson("invalid_new_weekly_sets", 400, { message: `请提供「${muscle}」的目标周组数或增减量` });
    }

    normalizedAdjustments.push({
      muscle,
      diagnosis_case: diagCase,
      old_weekly_sets: oldSets,
      new_weekly_sets: newSets,
      rationale: typeof item.rationale === "string" && item.rationale.trim()
        ? item.rationale.trim().slice(0, 500)
        : `情况 ${diagCase} 周期复盘微调（${oldSets} → ${newSets} 组/周）`,
    });
  }

  const isDeloadBatch = normalizedAdjustments.every((a) => a.diagnosis_case === "D");
  let guardrailWarning: string | null = null;
  if (normalizedAdjustments.length > 2 && !isDeloadBatch) {
    guardrailWarning = `防抖护栏提醒：为避免同时改变过多变量导致无法归因，建议单次周期复盘仅调整 1–2 个肌群（本次提交了 ${normalizedAdjustments.length} 个肌群）。`;
    if (body.enforce_guardrail) {
      return errorJson("guardrail_exceeded", 400, {
        message: guardrailWarning,
        max_muscles: 2,
      });
    }
  }

  // Apply updates to matrix_json.muscle_pools
  let totalDelta = 0;
  for (const adj of normalizedAdjustments) {
    totalDelta += adj.new_weekly_sets - adj.old_weekly_sets;
    const pool = poolsList.find((p) => p.muscle === adj.muscle);
    if (pool) {
      pool.weekly_direct_sets = adj.new_weekly_sets;
    } else {
      poolsList.push({
        muscle: adj.muscle,
        priority: 2,
        weekly_direct_sets: adj.new_weekly_sets,
      });
    }
  }
  matrixObj.muscle_pools = poolsList;

  const oldTargetWeekly = Number(cycle.target_weekly_sets) || 0;
  const newTargetWeekly = Math.max(0, oldTargetWeekly + totalDelta);

  const stmts = [
    env.DB.prepare(
      `UPDATE training_cycles
       SET target_weekly_sets=?, matrix_json=?, updated_at=datetime('now')
       WHERE id=? AND user_id=?`,
    ).bind(newTargetWeekly, JSON.stringify(matrixObj), cycleId, userId),
    ...normalizedAdjustments.map((adj) =>
      env.DB.prepare(
        `INSERT INTO cycle_adjustment_logs
          (user_id, cycle_id, round_from, round_to, diagnosis_case, muscle, old_weekly_sets, new_weekly_sets, rationale)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      ).bind(
        userId,
        cycleId,
        roundFrom,
        roundTo,
        adj.diagnosis_case,
        adj.muscle,
        adj.old_weekly_sets,
        adj.new_weekly_sets,
        adj.rationale,
      ),
    ),
  ];

  await env.DB.batch(stmts);
  await invalidateUserAnalyticsCache(env, userId);

  const updatedCycle = await loadCycleDetail(env.DB, userId, cycleId);
  return json({
    ok: true,
    applied: normalizedAdjustments.length,
    guardrail_warning: guardrailWarning,
    cycle: updatedCycle,
    adjustment_logs: updatedCycle?.adjustment_logs ?? [],
  });
}

async function getCycleIterationsStats({ env, targetUserId }: RouteContext): Promise<Response> {
  const userId = targetUserId!;

  const [cyclesRes, logsRes, cycleSetsRes, recRes] = await env.DB.batch<Record<string, unknown>>([
    env.DB.prepare(
      `SELECT id, name, round_count, target_weekly_sets, status, matrix_json, created_at, updated_at
       FROM training_cycles
       WHERE user_id = ?
       ORDER BY created_at ASC, id ASC`,
    ).bind(userId),
    env.DB.prepare(
      `SELECT id, cycle_id, round_from, round_to, diagnosis_case, muscle,
              old_weekly_sets, new_weekly_sets, rationale, created_at
       FROM cycle_adjustment_logs
       WHERE user_id = ?
       ORDER BY created_at DESC, id DESC
       LIMIT 100`,
    ).bind(userId),
    env.DB.prepare(
      `SELECT s.cycle_id, s.date, act.motion_id, act.rm_kg, act.times
       FROM sessions s
       JOIN action_motions am ON am.user_id = s.user_id AND am.training_id = s.training_id
       JOIN action_sets act ON act.action_motion_id = am.id
       WHERE s.user_id = ? AND s.cycle_id IS NOT NULL AND act.rm_kg > 0
         AND (act.set_type IS NULL OR act.set_type NOT IN ('warmup', 'other'))
       ORDER BY s.date ASC`,
    ).bind(userId),
    env.DB.prepare(
      `SELECT date, sleep_quality, stress_level, fatigue_level
       FROM recovery_logs
       WHERE user_id = ?
       ORDER BY date ASC`,
    ).bind(userId),
  ]);

  // Group sets by cycle_id -> motion_id -> date best e1RM
  const setsByCycle = new Map<number, { minDate: string; maxDate: string; byMotion: Map<number, Map<string, number>> }>();
  for (const r of cycleSetsRes.results || []) {
    const cid = Number(r.cycle_id);
    const dt = String(r.date);
    const mid = Number(r.motion_id);
    const e1 = calcEstimated1RM(Number(r.rm_kg) || 0, Number(r.times) || 1);
    if (e1 <= 0) continue;

    let entry = setsByCycle.get(cid);
    if (!entry) {
      entry = { minDate: dt, maxDate: dt, byMotion: new Map() };
      setsByCycle.set(cid, entry);
    }
    if (dt < entry.minDate) entry.minDate = dt;
    if (dt > entry.maxDate) entry.maxDate = dt;
    let dMap = entry.byMotion.get(mid);
    if (!dMap) {
      dMap = new Map();
      entry.byMotion.set(mid, dMap);
    }
    const prev = dMap.get(dt) || 0;
    if (e1 > prev) dMap.set(dt, e1);
  }

  const recoveryRows = (recRes.results || []).map((r) => {
    const sq = r.sleep_quality != null ? Number(r.sleep_quality) : null;
    const st = r.stress_level != null ? 6 - Number(r.stress_level) : null;
    const ft = r.fatigue_level != null ? 6 - Number(r.fatigue_level) : null;
    const parts = [sq, st, ft].filter((v): v is number => v !== null && Number.isFinite(v));
    const score = parts.length ? parts.reduce((a, b) => a + b, 0) / parts.length : null;
    return { date: String(r.date), score };
  });

  const points = (cyclesRes.results || []).map((c) => {
    const cid = Number(c.id);
    const cStats = setsByCycle.get(cid);
    let e1rmGrowthPct: number | null = null;
    if (cStats) {
      const pcts: number[] = [];
      for (const dMap of cStats.byMotion.values()) {
        const sorted = [...dMap.entries()].sort((a, b) => a[0].localeCompare(b[0]));
        if (sorted.length >= 2 && sorted[0][1] > 0) {
          pcts.push(((sorted[sorted.length - 1][1] - sorted[0][1]) / sorted[0][1]) * 100);
        }
      }
      if (pcts.length > 0) {
        e1rmGrowthPct = Math.round((pcts.reduce((a, b) => a + b, 0) / pcts.length) * 10) / 10;
      }
    }

    const startDate = cStats?.minDate ?? String(c.created_at || "").slice(0, 10);
    const endDate = cStats?.maxDate ?? String(c.updated_at || "").slice(0, 10);
    const recInSpan = recoveryRows.filter((r) => r.score !== null && (!startDate || r.date >= startDate) && (!endDate || r.date <= endDate));
    const avgRecoveryScore = recInSpan.length > 0
      ? Math.round((recInSpan.reduce((a, r) => a + r.score!, 0) / recInSpan.length) * 10) / 10
      : null;

    let weeklyWorkingSets = c.target_weekly_sets != null ? Number(c.target_weekly_sets) : 0;
    if (weeklyWorkingSets <= 0 && c.matrix_json) {
      const mObj = safeJson<any>(c.matrix_json);
      if (Array.isArray(mObj?.muscle_pools)) {
        weeklyWorkingSets = mObj.muscle_pools.reduce((s: number, p: any) => s + (Number(p?.weekly_direct_sets) || 0), 0);
      }
    }

    return {
      cycle_id: cid,
      cycle_name: String(c.name),
      round_count: Number(c.round_count) || 0,
      weekly_working_sets: Math.round(weeklyWorkingSets),
      e1rm_growth_pct: e1rmGrowthPct,
      avg_recovery_score: avgRecoveryScore,
      status: String(c.status),
      created_at: c.created_at,
    };
  });

  return json({
    points,
    adjustment_logs: logsRes.results || [],
  });
}
