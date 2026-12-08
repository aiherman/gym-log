/**
 * 训练者画像（16 肌群优先级）与每日恢复打卡路由
 * - GET / PUT /api/profile/training
 * - GET / POST /api/recovery/logs
 */
import type { D1Database } from "../env";
import { invalidateUserAnalyticsCache } from "../lib/analytics-cache";
import { dateOffsetBjt, todayBjt } from "../lib/date";
import { VOLUME_POOL_MUSCLES, parseJsonArray } from "../lib/domain";
import { errorJson, json, parseIntSafe, readJsonBody, safeJson } from "../lib/http";
import type { RouteContext, Router } from "../lib/router";

const DEFAULT_16_MUSCLES = VOLUME_POOL_MUSCLES;

const DEFAULT_TARGET_SETS: Record<string, { priority: number; target: number; range: [number, number] }> = {
  胸肌: { priority: 2, target: 10, range: [8, 12] },
  三角肌前束: { priority: 3, target: 4, range: [2, 6] },
  三角肌中束: { priority: 1, target: 12, range: [10, 14] },
  肱三头肌: { priority: 2, target: 8, range: [6, 10] },
  背阔肌: { priority: 1, target: 10, range: [8, 12] },
  上背肌群: { priority: 2, target: 8, range: [6, 10] },
  竖脊肌: { priority: 3, target: 4, range: [2, 6] },
  三角肌后束: { priority: 2, target: 8, range: [6, 10] },
  肱二头肌: { priority: 2, target: 6, range: [4, 8] },
  股四头肌: { priority: 2, target: 10, range: [8, 12] },
  腘绳肌: { priority: 2, target: 8, range: [6, 10] },
  臀大肌: { priority: 2, target: 8, range: [6, 10] },
  臀中小肌: { priority: 3, target: 4, range: [2, 6] },
  大腿内收肌: { priority: 3, target: 4, range: [2, 6] },
  小腿: { priority: 3, target: 6, range: [4, 8] },
  腹肌: { priority: 3, target: 6, range: [4, 8] },
};

export interface ProfileBasics {
  age: number | null;
  sex: string | null;
  height_cm: number | null;
  weight_kg: number | null;
  bodyfat_pct: number | null;
  training_years: number | null;
  level: string;
  is_natural: boolean;
  injury_notes: string;
  available_equipment: string[];
}

export interface ProfileStage {
  phase: string;
  calories_kcal: number | null;
  weight_trend: string;
  protein_g: number | null;
  carbs_g: number | null;
  duration_weeks: number | null;
  note: string;
}

export interface ProfileSchedule {
  days_per_week: number;
  train_days: number;
  rest_days: number;
  split_label: string;
  session_duration_cap_min: number;
  session_working_sets_cap: number;
  cardio_routine: string;
  preferred_rir: string;
}

export interface MusclePriorityConfig {
  muscle: string;
  priority: number; // 1=一级重点, 2=二级持续, 3=三级补充/维持, 0=放弃直接训练
  target_weekly_sets: number;
  explore_range: [number, number];
  note?: string;
}

export interface TrainingProfileRecord {
  basics: ProfileBasics;
  stage: ProfileStage;
  schedule: ProfileSchedule;
  muscle_priorities: MusclePriorityConfig[];
  updated_at: string | null;
}

export interface JointDiscomfortEntry {
  joint: string;
  severity: "none" | "mild" | "moderate" | "severe" | string;
  note?: string;
}

export interface RecoveryLogRecord {
  date: string;
  sleep_hours: number | null;
  sleep_quality: number | null;
  stress_level: number | null;
  fatigue_level: number | null;
  bodyweight_kg: number | null;
  soreness: string[];
  joint_discomfort: JointDiscomfortEntry[];
  cardio_note: string | null;
  updated_at: string | null;
}

export function defaultTrainingProfile(): TrainingProfileRecord {
  return {
    basics: {
      age: null,
      sex: null,
      height_cm: null,
      weight_kg: null,
      bodyfat_pct: null,
      training_years: null,
      level: "intermediate",
      is_natural: true,
      injury_notes: "",
      available_equipment: [],
    },
    stage: {
      phase: "bulk",
      calories_kcal: null,
      weight_trend: "",
      protein_g: null,
      carbs_g: null,
      duration_weeks: 12,
      note: "",
    },
    schedule: {
      days_per_week: 4,
      train_days: 4,
      rest_days: 1,
      split_label: "4练1休",
      session_duration_cap_min: 60,
      session_working_sets_cap: 18,
      cardio_routine: "",
      preferred_rir: "1-2",
    },
    muscle_priorities: DEFAULT_16_MUSCLES.map((m) => {
      const d = DEFAULT_TARGET_SETS[m];
      return {
        muscle: m,
        priority: d.priority,
        target_weekly_sets: d.target,
        explore_range: [d.range[0], d.range[1]],
      };
    }),
    updated_at: null,
  };
}

function toFiniteOrNull(v: unknown): number | null {
  if (v === null || v === undefined || v === "") return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
}

function clampIntOrNull(v: unknown, min: number, max: number): number | null {
  const n = toFiniteOrNull(v);
  if (n === null) return null;
  return Math.max(min, Math.min(max, Math.round(n)));
}

function normalizeMusclePriorities(raw: unknown, fallback: MusclePriorityConfig[]): MusclePriorityConfig[] {
  const byMuscle = new Map<string, MusclePriorityConfig>();
  for (const item of fallback) {
    byMuscle.set(item.muscle, {
      ...item,
      explore_range: [item.explore_range[0], item.explore_range[1]],
    });
  }

  const parsed = typeof raw === "string" ? safeJson<unknown>(raw) : raw;

  const applyOne = (muscle: string, obj: Record<string, unknown>) => {
    const existing = byMuscle.get(muscle);
    if (!existing) return;
    const rawPri = obj.priority;
    let priority = existing.priority;
    if (typeof rawPri === "number" && Number.isFinite(rawPri)) {
      priority = Math.max(0, Math.min(3, Math.round(rawPri)));
    } else if (typeof rawPri === "string") {
      if (rawPri === "1" || rawPri.includes("一")) priority = 1;
      else if (rawPri === "2" || rawPri.includes("二")) priority = 2;
      else if (rawPri === "3" || rawPri.includes("三")) priority = 3;
      else if (rawPri === "0" || rawPri.includes("放弃") || rawPri === "skip") priority = 0;
    }

    const targetRaw = toFiniteOrNull(obj.target_weekly_sets ?? obj.weekly_sets);
    const target = priority === 0
      ? 0
      : targetRaw !== null
        ? Math.max(0, Math.min(40, Math.round(targetRaw)))
        : existing.target_weekly_sets;

    let range: [number, number] = existing.explore_range;
    if (Array.isArray(obj.explore_range) && obj.explore_range.length >= 2) {
      const lo = toFiniteOrNull(obj.explore_range[0]);
      const hi = toFiniteOrNull(obj.explore_range[1]);
      if (lo !== null && hi !== null) {
        const minV = Math.max(0, Math.min(40, Math.round(Math.min(lo, hi))));
        const maxV = Math.max(minV, Math.min(40, Math.round(Math.max(lo, hi))));
        range = [minV, maxV];
      }
    } else if (priority === 0) {
      range = [0, 0];
    }

    const note = typeof obj.note === "string" ? obj.note.trim() : existing.note;
    byMuscle.set(muscle, {
      muscle,
      priority,
      target_weekly_sets: target,
      explore_range: range,
      ...(note ? { note } : {}),
    });
  };

  if (Array.isArray(parsed)) {
    for (const item of parsed) {
      if (item && typeof item === "object" && typeof (item as Record<string, unknown>).muscle === "string") {
        applyOne(String((item as Record<string, unknown>).muscle), item as Record<string, unknown>);
      }
    }
  } else if (parsed && typeof parsed === "object") {
    for (const [k, v] of Object.entries(parsed as Record<string, unknown>)) {
      if (v && typeof v === "object") {
        applyOne(k, v as Record<string, unknown>);
      }
    }
  }

  return DEFAULT_16_MUSCLES.map((m) => byMuscle.get(m)!);
}

export function normalizeTrainingProfile(
  row: {
    basics_json?: unknown;
    stage_json?: unknown;
    schedule_json?: unknown;
    muscle_priorities_json?: unknown;
    updated_at?: string | null;
  } | null,
): TrainingProfileRecord {
  const def = defaultTrainingProfile();
  if (!row) return def;

  const bRaw = (typeof row.basics_json === "string" ? safeJson<Record<string, unknown>>(row.basics_json) : row.basics_json) as Record<string, unknown> | null;
  const stRaw = (typeof row.stage_json === "string" ? safeJson<Record<string, unknown>>(row.stage_json) : row.stage_json) as Record<string, unknown> | null;
  const scRaw = (typeof row.schedule_json === "string" ? safeJson<Record<string, unknown>>(row.schedule_json) : row.schedule_json) as Record<string, unknown> | null;

  const rawEquip = bRaw?.available_equipment ?? scRaw?.available_equipment;
  const rawInjury = bRaw?.injury_notes ?? bRaw?.injuries_note;
  const basics: ProfileBasics = {
    age: toFiniteOrNull(bRaw?.age) ?? def.basics.age,
    sex: typeof bRaw?.sex === "string" && bRaw.sex.trim() ? bRaw.sex.trim() : def.basics.sex,
    height_cm: toFiniteOrNull(bRaw?.height_cm) ?? def.basics.height_cm,
    weight_kg: toFiniteOrNull(bRaw?.weight_kg) ?? def.basics.weight_kg,
    bodyfat_pct: toFiniteOrNull(bRaw?.bodyfat_pct) ?? def.basics.bodyfat_pct,
    training_years: toFiniteOrNull(bRaw?.training_years) ?? def.basics.training_years,
    level: typeof bRaw?.level === "string" && bRaw.level.trim() ? bRaw.level.trim() : def.basics.level,
    is_natural: typeof bRaw?.is_natural === "boolean" ? bRaw.is_natural : def.basics.is_natural,
    injury_notes: typeof rawInjury === "string" ? rawInjury.trim() : def.basics.injury_notes,
    available_equipment: rawEquip !== undefined ? parseJsonArray(rawEquip) : def.basics.available_equipment,
  };

  const stage: ProfileStage = {
    phase: typeof stRaw?.phase === "string" && stRaw.phase.trim() ? stRaw.phase.trim() : def.stage.phase,
    calories_kcal: toFiniteOrNull(stRaw?.calories_kcal) ?? def.stage.calories_kcal,
    weight_trend: typeof stRaw?.weight_trend === "string" ? stRaw.weight_trend.trim() : def.stage.weight_trend,
    protein_g: toFiniteOrNull(stRaw?.protein_g) ?? def.stage.protein_g,
    carbs_g: toFiniteOrNull(stRaw?.carbs_g) ?? def.stage.carbs_g,
    duration_weeks: toFiniteOrNull(stRaw?.duration_weeks) ?? def.stage.duration_weeks,
    note: typeof stRaw?.note === "string" ? stRaw.note.trim() : def.stage.note,
  };

  const trainDays =
    clampIntOrNull(scRaw?.train_days, 1, 7) ??
    clampIntOrNull(scRaw?.days_per_week ?? scRaw?.train_days_per_week, 1, 7) ??
    def.schedule.train_days;
  const restDays = clampIntOrNull(scRaw?.rest_days, 0, 6) ?? def.schedule.rest_days;
  const splitLabelRaw = scRaw?.split_label ?? scRaw?.split_pattern;
  const cardioRaw = scRaw?.cardio_routine ?? scRaw?.cardio_plan;
  const schedule: ProfileSchedule = {
    days_per_week: clampIntOrNull(scRaw?.days_per_week ?? scRaw?.train_days_per_week, 1, 7) ?? trainDays,
    train_days: trainDays,
    rest_days: restDays,
    split_label: typeof splitLabelRaw === "string" && splitLabelRaw.trim()
      ? splitLabelRaw.trim()
      : `${trainDays}练${restDays}休`,
    session_duration_cap_min:
      clampIntOrNull(scRaw?.session_duration_cap_min ?? scRaw?.session_duration_min, 15, 240) ??
      def.schedule.session_duration_cap_min,
    session_working_sets_cap:
      clampIntOrNull(scRaw?.session_working_sets_cap ?? scRaw?.single_session_set_cap, 6, 35) ??
      def.schedule.session_working_sets_cap,
    cardio_routine: typeof cardioRaw === "string" ? cardioRaw.trim() : def.schedule.cardio_routine,
    preferred_rir: typeof scRaw?.preferred_rir === "string" && scRaw.preferred_rir.trim()
      ? scRaw.preferred_rir.trim()
      : def.schedule.preferred_rir,
  };

  return {
    basics,
    stage,
    schedule,
    muscle_priorities: normalizeMusclePriorities(row.muscle_priorities_json, def.muscle_priorities),
    updated_at: row.updated_at ?? null,
  };
}

export async function loadUserTrainingProfile(
  db: D1Database,
  userId: string,
): Promise<TrainingProfileRecord> {
  try {
    const row = await db.prepare(
      `SELECT basics_json, stage_json, schedule_json, muscle_priorities_json, updated_at
       FROM user_training_profiles WHERE user_id=?`,
    ).bind(userId).first<Record<string, unknown>>();
    return normalizeTrainingProfile(row);
  } catch {
    return defaultTrainingProfile();
  }
}

function normalizeJointDiscomfort(raw: unknown): JointDiscomfortEntry[] {
  const parsed = typeof raw === "string" ? safeJson<unknown>(raw) : raw;
  if (!Array.isArray(parsed)) return [];
  const out: JointDiscomfortEntry[] = [];
  for (const item of parsed) {
    if (typeof item === "string" && item.trim()) {
      out.push({ joint: item.trim(), severity: "mild" });
    } else if (item && typeof item === "object") {
      const obj = item as Record<string, unknown>;
      const joint = typeof obj.joint === "string" ? obj.joint.trim() : "";
      if (!joint) continue;
      const severity = typeof obj.severity === "string" && obj.severity.trim() ? obj.severity.trim() : "mild";
      const note = typeof obj.note === "string" && obj.note.trim() ? obj.note.trim() : undefined;
      out.push({ joint, severity, ...(note ? { note } : {}) });
    }
  }
  return out;
}

export function inflateRecoveryLog(r: Record<string, unknown>): RecoveryLogRecord {
  return {
    date: String(r.date || ""),
    sleep_hours: toFiniteOrNull(r.sleep_hours),
    sleep_quality: toFiniteOrNull(r.sleep_quality),
    stress_level: toFiniteOrNull(r.stress_level),
    fatigue_level: toFiniteOrNull(r.fatigue_level),
    bodyweight_kg: toFiniteOrNull(r.bodyweight_kg),
    soreness: parseJsonArray(r.soreness_json),
    joint_discomfort: normalizeJointDiscomfort(r.joint_discomfort_json),
    cardio_note: typeof r.cardio_note === "string" ? r.cardio_note : null,
    updated_at: typeof r.updated_at === "string" ? r.updated_at : null,
  };
}

export function registerProfileRoutes(router: Router) {
  router.get("/api/profile/training", getTrainingProfile);
  router.put("/api/profile/training", putTrainingProfile);
  router.get("/api/recovery/logs", listRecoveryLogs);
  router.post("/api/recovery/logs", upsertRecoveryLog);
}

async function getTrainingProfile({ env, targetUserId }: RouteContext): Promise<Response> {
  const profile = await loadUserTrainingProfile(env.DB, targetUserId!);
  return json({ profile });
}

async function putTrainingProfile({ request, env, targetUserId }: RouteContext): Promise<Response> {
  const userId = targetUserId!;
  const rawBody = await readJsonBody<Record<string, unknown>>(request);
  const payload = (rawBody.profile && typeof rawBody.profile === "object"
    ? rawBody.profile
    : rawBody) as Record<string, unknown>;

  const existing = await loadUserTrainingProfile(env.DB, userId);

  const merged = normalizeTrainingProfile({
    basics_json: payload.basics && typeof payload.basics === "object"
      ? { ...existing.basics, ...(payload.basics as Record<string, unknown>) }
      : existing.basics,
    stage_json: payload.stage && typeof payload.stage === "object"
      ? { ...existing.stage, ...(payload.stage as Record<string, unknown>) }
      : existing.stage,
    schedule_json: payload.schedule && typeof payload.schedule === "object"
      ? { ...existing.schedule, ...(payload.schedule as Record<string, unknown>) }
      : existing.schedule,
    muscle_priorities_json: payload.muscle_priorities !== undefined
      ? normalizeMusclePriorities(payload.muscle_priorities, existing.muscle_priorities)
      : existing.muscle_priorities,
    updated_at: existing.updated_at,
  });

  await env.DB.prepare(
    `INSERT INTO user_training_profiles
      (user_id, basics_json, stage_json, schedule_json, muscle_priorities_json, updated_at)
     VALUES (?, ?, ?, ?, ?, datetime('now'))
     ON CONFLICT(user_id) DO UPDATE SET
       basics_json=excluded.basics_json,
       stage_json=excluded.stage_json,
       schedule_json=excluded.schedule_json,
       muscle_priorities_json=excluded.muscle_priorities_json,
       updated_at=datetime('now')`,
  ).bind(
    userId,
    JSON.stringify(merged.basics),
    JSON.stringify(merged.stage),
    JSON.stringify(merged.schedule),
    JSON.stringify(merged.muscle_priorities),
  ).run();

  await invalidateUserAnalyticsCache(env, userId);

  const saved = await loadUserTrainingProfile(env.DB, userId);
  return json({ ok: true, profile: saved });
}

async function listRecoveryLogs({ env, url, targetUserId }: RouteContext): Promise<Response> {
  const userId = targetUserId!;
  const days = parseIntSafe(url.searchParams.get("days"), 14, 1, 180);
  const since = dateOffsetBjt(-(days - 1));

  const rows = await env.DB.prepare(
    `SELECT date, sleep_hours, sleep_quality, stress_level, fatigue_level,
            bodyweight_kg, soreness_json, joint_discomfort_json, cardio_note, updated_at
     FROM recovery_logs
     WHERE user_id=? AND date >= ?
     ORDER BY date DESC`,
  ).bind(userId, since).all<Record<string, unknown>>();

  return json({
    days,
    since,
    items: (rows.results || []).map(inflateRecoveryLog),
  });
}

async function upsertRecoveryLog({ request, env, targetUserId }: RouteContext): Promise<Response> {
  const userId = targetUserId!;
  const body = await readJsonBody<Record<string, unknown>>(request);
  const date = typeof body.date === "string" && /^\d{4}-\d{2}-\d{2}$/.test(body.date.trim())
    ? body.date.trim()
    : todayBjt();

  if (body.date !== undefined && body.date !== null && body.date !== "" && !/^\d{4}-\d{2}-\d{2}$/.test(String(body.date).trim())) {
    return errorJson("invalid_date", 400, { message: "日期格式需为 YYYY-MM-DD" });
  }

  const sleepHoursRaw = toFiniteOrNull(body.sleep_hours);
  const sleepHours = sleepHoursRaw !== null ? Math.max(0, Math.min(24, Math.round(sleepHoursRaw * 10) / 10)) : null;
  const sleepQuality = clampIntOrNull(body.sleep_quality, 1, 5);
  const stressLevel = clampIntOrNull(body.stress_level, 1, 5);
  const fatigueLevel = clampIntOrNull(body.fatigue_level, 1, 5);
  const bodyweightRaw = toFiniteOrNull(body.bodyweight_kg);
  const bodyweightKg = bodyweightRaw !== null ? Math.max(20, Math.min(300, Math.round(bodyweightRaw * 10) / 10)) : null;

  const soreness = parseJsonArray(body.soreness ?? body.soreness_json);
  const jointDiscomfort = normalizeJointDiscomfort(body.joint_discomfort ?? body.joint_discomfort_json);
  const cardioNote = typeof body.cardio_note === "string" && body.cardio_note.trim()
    ? body.cardio_note.trim().slice(0, 300)
    : null;

  await env.DB.prepare(
    `INSERT INTO recovery_logs
      (user_id, date, sleep_hours, sleep_quality, stress_level, fatigue_level,
       bodyweight_kg, soreness_json, joint_discomfort_json, cardio_note, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, datetime('now'))
     ON CONFLICT(user_id, date) DO UPDATE SET
       sleep_hours=excluded.sleep_hours,
       sleep_quality=excluded.sleep_quality,
       stress_level=excluded.stress_level,
       fatigue_level=excluded.fatigue_level,
       bodyweight_kg=excluded.bodyweight_kg,
       soreness_json=excluded.soreness_json,
       joint_discomfort_json=excluded.joint_discomfort_json,
       cardio_note=excluded.cardio_note,
       updated_at=datetime('now')`,
  ).bind(
    userId,
    date,
    sleepHours,
    sleepQuality,
    stressLevel,
    fatigueLevel,
    bodyweightKg,
    JSON.stringify(soreness),
    JSON.stringify(jointDiscomfort),
    cardioNote,
  ).run();

  await invalidateUserAnalyticsCache(env, userId);

  const saved = await env.DB.prepare(
    `SELECT date, sleep_hours, sleep_quality, stress_level, fatigue_level,
            bodyweight_kg, soreness_json, joint_discomfort_json, cardio_note, updated_at
     FROM recovery_logs WHERE user_id=? AND date=?`,
  ).bind(userId, date).first<Record<string, unknown>>();

  return json({ ok: true, log: saved ? inflateRecoveryLog(saved) : null });
}
