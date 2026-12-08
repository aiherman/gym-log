/**
 * Command Center 战况室接口 —— 面向"今天该干嘛"的实时决策数据
 */
import type { D1Database, ExecutionContext } from "../env";
import { getCachedAnalytics, setCachedAnalytics } from "../lib/analytics-cache";
import { calcStreak, dateOffsetBjt, monthStartBjt, todayBjt } from "../lib/date";
import { ALL_PART_KEYS, PART_LABEL, PartKey, bodyPartToKey, parseJsonArray } from "../lib/domain";
import { json, safeJson } from "../lib/http";
import { aggregateMuscle3DStates } from "../lib/muscle-3d";
import type { Router } from "../lib/router";
import { type VolumeSetRow, computeVolumePools } from "../lib/volume-engine";
import { inflateRecoveryLog, normalizeTrainingProfile } from "./profile";

export interface PRDayRow {
  motion_name: string;
  motion_id: number;
  date: string;
  day_max: number;
}

export function registerCommandCenterRoutes(router: Router) {
  router.get("/api/cc/overview", ({ env, ctx, targetUserId }) => ccOverview(env, ctx, targetUserId!));
  router.get("/api/cc/briefing", ({ env, targetUserId }) => ccBriefing(env, targetUserId!));
  router.get("/api/cc/weekly", ({ env, targetUserId }) => ccWeekly(env, targetUserId!));
  router.get("/api/cc/prs", ({ env, targetUserId }) => ccPRs(env, targetUserId!));
  router.get("/api/cc/muscles", ({ env, targetUserId }) => ccMuscles(env, targetUserId!));
}

function histActionMusclesStmt(db: D1Database, userId: string) {
  return db.prepare(
    `WITH am_last AS (
       SELECT motion_id, MAX(date) AS last_date
       FROM action_motions
       WHERE user_id=?
       GROUP BY motion_id
     )
     SELECT e.primary_muscles, MAX(a.last_date) AS last_date
     FROM am_last a
     JOIN exercises e ON e.motion_id=a.motion_id
     WHERE e.primary_muscles IS NOT NULL AND e.primary_muscles != '' AND e.primary_muscles != '[]'
     GROUP BY e.primary_muscles`,
  ).bind(userId);
}

function briefingStmts(db: D1Database, userId: string, today: string, threeAgo: string) {
  return [
    db.prepare("SELECT DISTINCT date FROM sessions WHERE user_id=? ORDER BY date ASC").bind(userId),
    db.prepare(
      `SELECT body_part FROM session_body_load bl
       JOIN sessions s ON s.user_id=bl.user_id AND s.training_id=bl.training_id
       WHERE bl.user_id=? AND s.date >= ? AND s.date < ?
         AND bl.level IN ('high','mid')`,
    ).bind(userId, threeAgo, today),
    db.prepare(
      `SELECT DISTINCT e.primary_muscles
       FROM action_motions am
       JOIN exercises e ON e.motion_id=am.motion_id
       WHERE am.user_id=? AND am.date >= ? AND am.date < ?
         AND e.primary_muscles IS NOT NULL AND e.primary_muscles != '' AND e.primary_muscles != '[]'`,
    ).bind(userId, threeAgo, today),
    db.prepare(
      `SELECT bl.body_part, MAX(s.date) AS last_date
       FROM session_body_load bl
       JOIN sessions s ON s.user_id=bl.user_id AND s.training_id=bl.training_id
       WHERE bl.user_id=? AND bl.level IN ('high','mid')
       GROUP BY bl.body_part`,
    ).bind(userId),
    histActionMusclesStmt(db, userId),
  ];
}

function buildBriefingData(
  today: string,
  daysRows: { date: string }[],
  recentBLRows: { body_part: string }[],
  recentAMRows: { primary_muscles: string }[],
  partLastBLRows: { body_part: string; last_date: string }[],
  partLastAMRows: { primary_muscles: string | null; last_date: string }[],
) {
  const allDates = daysRows.map((r) => r.date);
  const totalDays = allDates.length;

  const lastDate = allDates[allDates.length - 1] || null;
  const daysSinceLast = lastDate
    ? Math.floor((Date.parse(today + "T00:00:00Z") - Date.parse(lastDate + "T00:00:00Z")) / 86400_000)
    : null;

  const { currentStreak, longestStreak } = calcStreak(allDates, today);

  const recentPartsHit = new Set<PartKey>();
  for (const r of recentBLRows) {
    const k = bodyPartToKey(r.body_part);
    if (k) recentPartsHit.add(k);
  }
  for (const r of recentAMRows) {
    for (const m of parseJsonArray(r.primary_muscles)) {
      const k = bodyPartToKey(m);
      if (k) recentPartsHit.add(k);
    }
  }

  const partLast: Partial<Record<PartKey, number>> = {};
  const updatePartLast = (k: PartKey, dt: string) => {
    const days = Math.floor((Date.parse(today + "T00:00:00Z") - Date.parse(dt + "T00:00:00Z")) / 86400_000);
    if (partLast[k] === undefined || days < partLast[k]!) partLast[k] = days;
  };
  for (const r of partLastBLRows) {
    const k = bodyPartToKey(r.body_part);
    if (k) updatePartLast(k, r.last_date);
  }
  for (const r of partLastAMRows) {
    for (const m of parseJsonArray(r.primary_muscles)) {
      const k = bodyPartToKey(m);
      if (k) updatePartLast(k, r.last_date);
    }
  }

  const recommendCandidates = ALL_PART_KEYS
    .filter((p) => !recentPartsHit.has(p))
    .map((p) => ({ key: p, label: PART_LABEL[p], days_since: partLast[p] ?? 999 }))
    .sort((a, b) => b.days_since - a.days_since)
    .slice(0, 3);

  let status: "fresh" | "ready" | "should-train" | "streak-risk" | "broken";
  let statusText: string;
  if (daysSinceLast === null) {
    status = "fresh";
    statusText = "建立循序渐进的周期节奏，高质量优先于盲目堆量";
  } else if (daysSinceLast === 0) {
    status = "ready";
    statusText = "今天已训练 · 休息与恢复也是增肌的一部分";
  } else if (daysSinceLast <= 2) {
    status = "ready";
    statusText = `距上次训练 ${daysSinceLast} 天 · 恢复节奏正好`;
  } else if (daysSinceLast <= 5) {
    status = "should-train";
    statusText = `已充分休整 ${daysSinceLast} 天 · 身体已充能，随时可以从容开练`;
  } else if (daysSinceLast <= 10) {
    status = "streak-risk";
    statusText = `已休整 ${daysSinceLast} 天 · 休息与恢复也是长期训练的一部分，按自己的节奏重启即可`;
  } else {
    status = "broken";
    statusText = `已休整 ${daysSinceLast} 天 · 放下压力，轻松开启新一轮高质量训练`;
  }

  const partDaysSince = Object.fromEntries(
    ALL_PART_KEYS.map((p) => [p, partLast[p] ?? 999]),
  ) as Record<PartKey, number>;

  return {
    today,
    total_train_days: totalDays,
    current_streak: currentStreak,
    longest_streak: longestStreak,
    last_train_date: lastDate,
    days_since_last: daysSinceLast,
    status,
    status_text: statusText,
    recent_parts_hit: [...recentPartsHit].map((k) => ({ key: k, label: PART_LABEL[k] })),
    recommend_parts: recommendCandidates,
    part_days_since: partDaysSince,
  };
}

function weeklyAggStmts(
  db: D1Database,
  userId: string,
  todayStr: string,
  weekStartStr: string,
  lastWeekStartStr: string,
) {
  return [
    db.prepare(
      `SELECT
         SUM(CASE WHEN date >= ? THEN 1 ELSE 0 END) AS this_sessions,
         SUM(CASE WHEN date < ? THEN 1 ELSE 0 END) AS last_sessions
       FROM sessions
       WHERE user_id=? AND date >= ? AND date <= ?`,
    ).bind(weekStartStr, weekStartStr, userId, lastWeekStartStr, todayStr),
    db.prepare(
      `SELECT
         COALESCE(SUM(CASE WHEN date >= ? THEN rm_kg * times ELSE 0 END), 0) AS this_cap,
         SUM(CASE WHEN date >= ? THEN 1 ELSE 0 END) AS this_sets,
         COALESCE(SUM(CASE WHEN date < ? THEN rm_kg * times ELSE 0 END), 0) AS last_cap,
         SUM(CASE WHEN date < ? THEN 1 ELSE 0 END) AS last_sets
       FROM action_sets
       WHERE user_id=? AND date >= ? AND date <= ? AND rm_kg IS NOT NULL AND times IS NOT NULL`,
    ).bind(weekStartStr, weekStartStr, weekStartStr, weekStartStr, userId, lastWeekStartStr, todayStr),
  ];
}

function weekBodyLoadStmt(db: D1Database, userId: string, weekStartStr: string, todayStr: string) {
  return db.prepare(
    `SELECT bl.body_part, bl.level, COUNT(*) AS n
     FROM session_body_load bl
     JOIN sessions s ON s.user_id=bl.user_id AND s.training_id=bl.training_id
     WHERE bl.user_id=? AND s.date >= ? AND s.date <= ?
     GROUP BY bl.body_part, bl.level`,
  ).bind(userId, weekStartStr, todayStr);
}

function weekActionMusclesStmt(db: D1Database, userId: string, weekStartStr: string, todayStr: string) {
  return db.prepare(
    `SELECT e.primary_muscles, e.secondary_muscles, COUNT(*) AS n
     FROM action_motions am
     JOIN exercises e ON e.motion_id=am.motion_id
     WHERE am.user_id=? AND am.date >= ? AND am.date <= ?
       AND ((e.primary_muscles IS NOT NULL AND e.primary_muscles != '[]')
         OR (e.secondary_muscles IS NOT NULL AND e.secondary_muscles != '[]'))
     GROUP BY e.primary_muscles, e.secondary_muscles`,
  ).bind(userId, weekStartStr, todayStr);
}

function buildWeeklyData(
  weekStartStr: string,
  todayStr: string,
  sessAgg: { this_sessions?: number | null; last_sessions?: number | null } | undefined,
  capAgg: { this_cap?: number | null; this_sets?: number | null; last_cap?: number | null; last_sets?: number | null } | undefined,
  blRows: { body_part: string; level: string; n: number }[],
  amRows: { primary_muscles: string | null; n: number }[],
) {
  const thisWeek = {
    sessions: Number(sessAgg?.this_sessions) || 0,
    capacity_kg: Math.round((Number(capAgg?.this_cap) || 0) * 10) / 10,
    sets: Number(capAgg?.this_sets) || 0,
  };
  const lastWeek = {
    sessions: Number(sessAgg?.last_sessions) || 0,
    capacity_kg: Math.round((Number(capAgg?.last_cap) || 0) * 10) / 10,
    sets: Number(capAgg?.last_sets) || 0,
  };

  const radar: Record<PartKey, number> = {
    chest: 0, back: 0, shoulder: 0, arm: 0, core: 0, glutes: 0, legs: 0,
  };
  for (const r of blRows) {
    const k = bodyPartToKey(r.body_part);
    if (!k) continue;
    const w = r.level === "high" ? 3 : r.level === "mid" ? 2 : 1;
    radar[k] += w * (r.n || 1);
  }
  for (const r of amRows) {
    if (!r.primary_muscles || r.primary_muscles === "[]") continue;
    for (const m of parseJsonArray(r.primary_muscles)) {
      const k = bodyPartToKey(m);
      if (!k) continue;
      radar[k] += r.n || 1;
    }
  }

  return {
    this_week: thisWeek,
    last_week: lastWeek,
    delta: {
      sessions: thisWeek.sessions - lastWeek.sessions,
      capacity_kg: Math.round((thisWeek.capacity_kg - lastWeek.capacity_kg) * 10) / 10,
      sets: thisWeek.sets - lastWeek.sets,
    },
    radar: ALL_PART_KEYS.map((k) => ({
      key: k,
      label: PART_LABEL[k],
      value: radar[k],
    })),
    week_start: weekStartStr,
    week_end: todayStr,
  };
}

function prDayRowsStmt(db: D1Database, userId: string) {
  return db.prepare(
    `WITH by_md AS (
       SELECT motion_id, date, MAX(rm_kg) AS day_max
       FROM action_sets
       WHERE user_id=? AND rm_kg > 0
       GROUP BY motion_id, date
     )
     SELECT e.name AS motion_name,
            d.motion_id,
            d.date,
            d.day_max
     FROM by_md d
     JOIN exercises e ON e.motion_id = d.motion_id
     WHERE e.name IS NOT NULL AND e.name != ''`,
  ).bind(userId);
}

export function computePRsAndChase(rows: PRDayRow[], monthStart: string) {
  const byMotion = new Map<
    string,
    {
      motion_id: number;
      motion_name: string;
      dates: Set<string>;
      last_date: string;
      peak_kg: number;
      pre_max: number;
      month_best: { day_max: number; date: string } | null;
    }
  >();

  for (const r of rows) {
    const kg = Number(r.day_max) || 0;
    if (kg <= 0 || !r.motion_name) continue;
    let cur = byMotion.get(r.motion_name);
    if (!cur) {
      cur = {
        motion_id: r.motion_id,
        motion_name: r.motion_name,
        dates: new Set<string>(),
        last_date: r.date,
        peak_kg: 0,
        pre_max: 0,
        month_best: null,
      };
      byMotion.set(r.motion_name, cur);
    }
    cur.dates.add(r.date);
    if (r.motion_id < cur.motion_id) cur.motion_id = r.motion_id;
    if (r.date > cur.last_date) cur.last_date = r.date;
    if (kg > cur.peak_kg) cur.peak_kg = kg;

    if (r.date < monthStart) {
      if (kg > cur.pre_max) cur.pre_max = kg;
    } else {
      if (
        !cur.month_best ||
        kg > cur.month_best.day_max ||
        (kg === cur.month_best.day_max && r.date > cur.month_best.date)
      ) {
        cur.month_best = { day_max: kg, date: r.date };
      }
    }
  }

  const newPRs = [...byMotion.values()]
    .filter((m) => m.month_best && m.month_best.day_max > m.pre_max)
    .map((m) => {
      const prKg = m.month_best!.day_max;
      return {
        motion_id: m.motion_id,
        motion_name: m.motion_name,
        date: m.month_best!.date,
        pr_kg: prKg,
        previous_max_kg: m.pre_max || null,
        delta_kg: m.pre_max ? Math.round((prKg - m.pre_max) * 10) / 10 : null,
      };
    })
    .sort((a, b) => b.pr_kg - a.pr_kg || b.date.localeCompare(a.date))
    .slice(0, 5);

  const chaseCandidates = [...byMotion.values()]
    .filter((m) => m.dates.size >= 3 && m.peak_kg >= 20)
    .map((m) => {
      const peak = m.peak_kg;
      const nextMilestone = Math.ceil((peak + 0.01) / 5) * 5;
      const gap = Math.round((nextMilestone - peak) * 10) / 10;
      return {
        motion_id: m.motion_id,
        motion_name: m.motion_name,
        peak_kg: peak,
        next_milestone_kg: nextMilestone,
        gap_kg: gap,
        days: m.dates.size,
        last_date: m.last_date,
      };
    })
    .filter((x) => x.gap_kg >= 0.5 && x.gap_kg <= 5)
    .sort((a, b) => a.gap_kg - b.gap_kg || b.peak_kg - a.peak_kg)
    .slice(0, 5);

  return {
    new_prs: newPRs,
    new_pr_count: newPRs.length,
    chase_list: chaseCandidates,
    month_start: monthStart,
  };
}

function recentExerciseStmt(db: D1Database, userId: string, recentStart: string) {
  return db.prepare(
    `SELECT e.name AS motion_name, e.primary_muscles, MAX(am.date) AS last_date
     FROM action_motions am
     JOIN exercises e ON e.motion_id=am.motion_id
     WHERE am.user_id=? AND am.date >= ?
       AND e.name IS NOT NULL AND e.name != ''
       AND e.primary_muscles IS NOT NULL AND e.primary_muscles != '' AND e.primary_muscles != '[]'
     GROUP BY e.name, e.primary_muscles
     ORDER BY last_date DESC`,
  ).bind(userId, recentStart);
}

function buildRecoverySummary7d(rawRows: Record<string, unknown>[], today: string) {
  const logs = rawRows.map(inflateRecoveryLog);
  const avg = (vals: (number | null)[]) => {
    const valid = vals.filter((v): v is number => v !== null && Number.isFinite(v));
    if (!valid.length) return null;
    return Math.round((valid.reduce((a, b) => a + b, 0) / valid.length) * 10) / 10;
  };
  const avgSleepHours = avg(logs.map((l) => l.sleep_hours));
  const avgSleepQuality = avg(logs.map((l) => l.sleep_quality));
  const avgStress = avg(logs.map((l) => l.stress_level));
  const avgFatigue = avg(logs.map((l) => l.fatigue_level));

  const scoreParts: number[] = [];
  if (avgSleepQuality !== null) scoreParts.push(avgSleepQuality);
  if (avgStress !== null) scoreParts.push(6 - avgStress);
  if (avgFatigue !== null) scoreParts.push(6 - avgFatigue);
  const readinessScore = scoreParts.length > 0
    ? Math.round((scoreParts.reduce((a, b) => a + b, 0) / scoreParts.length) * 20)
    : null;

  const recentJointAlerts: { joint: string; severity: string; note?: string }[] = [];
  const seenJoint = new Set<string>();
  for (const log of logs) {
    for (const j of log.joint_discomfort) {
      if (j.severity && j.severity !== "none" && !seenJoint.has(j.joint)) {
        seenJoint.add(j.joint);
        recentJointAlerts.push(j);
      }
    }
  }

  return {
    days_logged: logs.length,
    avg_sleep_hours: avgSleepHours,
    avg_sleep_quality: avgSleepQuality,
    avg_stress_level: avgStress,
    avg_fatigue_level: avgFatigue,
    readiness_score: readinessScore,
    today_logged: logs.some((l) => l.date === today),
    recent_joint_alerts: recentJointAlerts,
  };
}

export async function ccOverview(
  env: { DB: D1Database },
  ctx: ExecutionContext,
  userId: string,
): Promise<Response> {
  const today = todayBjt();
  const cached = await getCachedAnalytics(env, userId, "cc_overview_v2", today);
  if (cached) {
    return json(cached, 200, { "cache-control": "private, max-age=60" });
  }

  const threeAgo = dateOffsetBjt(-3);
  const weekStartStr = dateOffsetBjt(-6);
  const lastWeekStartStr = dateOffsetBjt(-13);
  const monthStart = monthStartBjt();
  const recentStart = dateOffsetBjt(-30);

  const legacyStmts = [
    ...briefingStmts(env.DB, userId, today, threeAgo),
    ...weeklyAggStmts(env.DB, userId, today, weekStartStr, lastWeekStartStr),
    weekBodyLoadStmt(env.DB, userId, weekStartStr, today),
    weekActionMusclesStmt(env.DB, userId, weekStartStr, today),
    prDayRowsStmt(env.DB, userId),
    recentExerciseStmt(env.DB, userId, recentStart),
  ];

  const extendedStmts = [
    env.DB.prepare(
      `SELECT id, name, split_label, train_days, rest_days, target_weekly_sets,
              round_count, status, matrix_json, notes, created_at, updated_at
       FROM training_cycles
       WHERE user_id=? AND status='active'
       ORDER BY updated_at DESC LIMIT 1`,
    ).bind(userId),
    env.DB.prepare(
      `SELECT cd.id, cd.cycle_id, cd.day_index, cd.day_type, cd.title,
              cd.priority_muscles_json, cd.estimated_duration_min, cd.workout_plan_id
       FROM cycle_days cd
       JOIN training_cycles tc ON tc.id = cd.cycle_id
       WHERE tc.user_id=? AND tc.status='active'
       ORDER BY cd.day_index ASC`,
    ).bind(userId),
    env.DB.prepare(
      `SELECT act.id AS set_id, act.action_motion_id, am.training_id, act.date,
              s.source, m.module_name, lg.group_name, lg.disabled AS load_group_disabled,
              act.motion_id, e.name AS exercise_name, e.category, e.unilateral,
              e.primary_muscles, e.secondary_muscles, e.indirect_weights_json,
              act.data_order, act.required, act.alternate, act.set_type, act.rir, act.technique_tag,
              act.rm_kg, act.times, act.second
       FROM action_sets act
       JOIN action_motions am ON am.id = act.action_motion_id
       JOIN sessions s ON s.user_id = am.user_id AND s.training_id = am.training_id
       LEFT JOIN modules m ON m.id = am.module_id
       LEFT JOIN load_groups lg ON lg.id = am.load_group_id
       LEFT JOIN exercises e ON e.motion_id = act.motion_id
       WHERE act.user_id=? AND act.date >= ? AND act.date <= ?
       ORDER BY act.date DESC, act.action_motion_id, act.data_order`,
    ).bind(userId, weekStartStr, today),
    env.DB.prepare(
      `SELECT date, sleep_hours, sleep_quality, stress_level, fatigue_level,
              bodyweight_kg, soreness_json, joint_discomfort_json, cardio_note, updated_at
       FROM recovery_logs
       WHERE user_id=? AND date >= ? AND date <= ?
       ORDER BY date DESC`,
    ).bind(userId, weekStartStr, today),
    env.DB.prepare(
      `SELECT basics_json, stage_json, schedule_json, muscle_priorities_json, updated_at
       FROM user_training_profiles WHERE user_id=?`,
    ).bind(userId),
    env.DB.prepare(
      `SELECT cycle_id, cycle_round, cycle_day_index
       FROM sessions
       WHERE user_id=? AND cycle_id IS NOT NULL AND date >= ?`,
    ).bind(userId, recentStart),
  ];

  let res: any[];
  let hasExtended = true;
  try {
    res = await env.DB.batch<any>([...legacyStmts, ...extendedStmts]);
  } catch (e: unknown) {
    const msg = e instanceof Error ? e.message : String(e);
    if (!/no such (table|column)/i.test(msg)) throw e;
    hasExtended = false;
    res = await env.DB.batch<any>(legacyStmts);
  }

  const partLastBLRows = res[3].results || [];
  const partLastAMRows = res[4].results || [];
  const weekBodyLoadRows = res[7].results || [];
  const weekActionRows = res[8].results || [];

  const briefing = buildBriefingData(
    today,
    res[0].results || [],
    res[1].results || [],
    res[2].results || [],
    partLastBLRows,
    partLastAMRows,
  );
  const weekly = buildWeeklyData(
    weekStartStr,
    today,
    res[5].results?.[0],
    res[6].results?.[0],
    weekBodyLoadRows,
    weekActionRows,
  );
  const prs = computePRsAndChase((res[9].results || []) as PRDayRow[], monthStart);
  const muscles3D = aggregateMuscle3DStates({
    today,
    weekActionRows,
    weekBodyLoadRows,
    histActionRows: partLastAMRows,
    histBodyLoadRows: partLastBLRows,
    recentExerciseRows: res[10].results || [],
  });

  let activeCycle: Record<string, unknown> | null = null;
  let volumePools7d: Record<string, unknown> | null = null;
  let recovery7d: Record<string, unknown> | null = null;

  if (hasExtended) {
    const activeRow = res[11]?.results?.[0];
    const cycleDayRows = (res[12]?.results || []) as Record<string, unknown>[];
    const weekSetRows = (res[13]?.results || []) as Record<string, unknown>[];
    const recoveryRows = (res[14]?.results || []) as Record<string, unknown>[];
    const profileRow = res[15]?.results?.[0] ?? null;
    const cycleSessRows = (res[16]?.results || []) as Record<string, unknown>[];

    const profile = normalizeTrainingProfile(profileRow);
    const activeTargets = new Map<string, number>();

    if (activeRow) {
      const cycleId = Number(activeRow.id);
      const currentRound = (Number(activeRow.round_count) || 0) + 1;
      const doneIndices = new Set<number>(
        cycleSessRows
          .filter((sr) => Number(sr.cycle_id) === cycleId && Number(sr.cycle_round) === currentRound && sr.cycle_day_index != null)
          .map((sr) => Number(sr.cycle_day_index)),
      );
      const days = cycleDayRows
        .filter((cd) => Number(cd.cycle_id) === cycleId)
        .map((cd) => ({
          id: Number(cd.id),
          cycle_id: cycleId,
          day_index: Number(cd.day_index),
          day_type: String(cd.day_type) as "train" | "rest",
          title: String(cd.title),
          priority_muscles: parseJsonArray(cd.priority_muscles_json),
          estimated_duration_min: cd.estimated_duration_min != null ? Number(cd.estimated_duration_min) : null,
          workout_plan_id: cd.workout_plan_id != null ? Number(cd.workout_plan_id) : null,
          completed_in_current_round: doneIndices.has(Number(cd.day_index)),
        }));
      const trainDaysList = days.filter((d) => d.day_type !== "rest");
      const nextDay = trainDaysList.find((d) => !d.completed_in_current_round) ?? trainDaysList[0] ?? days[0] ?? null;
      const matrixParsed = activeRow.matrix_json ? safeJson<any>(activeRow.matrix_json) : null;
      const musclePools = Array.isArray(matrixParsed?.muscle_pools) ? matrixParsed.muscle_pools : [];
      for (const mp of musclePools) {
        if (mp && typeof mp.muscle === "string" && Number.isFinite(Number(mp.weekly_direct_sets))) {
          activeTargets.set(mp.muscle, Number(mp.weekly_direct_sets));
        }
      }

      activeCycle = {
        id: cycleId,
        name: String(activeRow.name),
        split_label: typeof activeRow.split_label === "string" ? activeRow.split_label : `${activeRow.train_days}练${activeRow.rest_days}休`,
        train_days: Number(activeRow.train_days) || 0,
        rest_days: Number(activeRow.rest_days) || 0,
        target_weekly_sets: activeRow.target_weekly_sets != null ? Number(activeRow.target_weekly_sets) : null,
        round_count: Number(activeRow.round_count) || 0,
        status: String(activeRow.status),
        muscle_pools: musclePools,
        days,
        completed_days_in_round: trainDaysList.filter((d) => d.completed_in_current_round).length,
        next_day_index: nextDay?.day_index ?? null,
        next_day: nextDay,
      };
    }

    const mappedRows: VolumeSetRow[] = weekSetRows.map((r) => ({
      set_id: r.set_id as number,
      action_motion_id: r.action_motion_id as number,
      training_id: r.training_id as number,
      date: String(r.date || ""),
      source: (r.source as string | null) ?? null,
      module_name: (r.module_name as string | null) ?? null,
      group_name: (r.group_name as string | null) ?? null,
      load_group_disabled: r.load_group_disabled as number | null,
      motion_id: r.motion_id as number | null,
      exercise_name: (r.exercise_name as string | null) ?? null,
      category: (r.category as string | null) ?? null,
      unilateral: r.unilateral as number | null,
      primary_muscles: r.primary_muscles as string | null,
      secondary_muscles: r.secondary_muscles as string | null,
      indirect_weights_json: (r.indirect_weights_json as string | null) ?? null,
      data_order: r.data_order as number | null,
      required: r.required as number | null,
      alternate: r.alternate as number | null,
      set_type: (r.set_type as string | null) ?? null,
      rir: r.rir !== null && r.rir !== undefined ? Number(r.rir) : null,
      technique_tag: (r.technique_tag as string | null) ?? null,
      rm_kg: r.rm_kg !== null && r.rm_kg !== undefined ? Number(r.rm_kg) : null,
      times: r.times !== null && r.times !== undefined ? Number(r.times) : null,
      second: r.second !== null && r.second !== undefined ? Number(r.second) : null,
    }));

    const vol7d = computeVolumePools(mappedRows, { days: 7 });
    const profMap = new Map(profile.muscle_priorities.map((m) => [m.muscle, m]));
    const pools7d = vol7d.pools.map((p) => {
      const pConf = profMap.get(p.muscle);
      const targetWeekly = activeTargets.has(p.muscle)
        ? activeTargets.get(p.muscle)!
        : (pConf ? pConf.target_weekly_sets : null);
      const lastDaysAgo = p.last_trained_date
        ? Math.floor((Date.parse(`${today}T00:00:00Z`) - Date.parse(`${p.last_trained_date}T00:00:00Z`)) / 86400_000)
        : null;
      return {
        ...p,
        effective_sets: p.effective_total_sets,
        target_weekly_sets: targetWeekly,
        explore_range: pConf?.explore_range ?? null,
        priority: pConf?.priority ?? null,
        last_trained_days_ago: lastDaysAgo,
      };
    });

    volumePools7d = {
      days: 7,
      total_working_sets: vol7d.total_working_sets,
      total_warmup_sets: vol7d.total_warmup_sets,
      weekly_avg_working_sets: vol7d.weekly_avg_working_sets,
      pools: pools7d,
    };

    (weekly.this_week as Record<string, unknown>).working_sets = vol7d.total_working_sets;
    recovery7d = buildRecoverySummary7d(recoveryRows, today);
  }

  const payload = {
    briefing,
    weekly,
    prs,
    muscles_3d: { today, week_start: weekStartStr, muscles: muscles3D },
    ...(hasExtended
      ? {
          active_cycle: activeCycle,
          volume_pools_7d: volumePools7d,
          recovery_7d: recovery7d,
        }
      : {}),
  };
  ctx.waitUntil(setCachedAnalytics(env, userId, "cc_overview_v2", today, payload));
  return json(payload, 200, { "cache-control": "private, max-age=60" });
}

export async function ccBriefing(env: { DB: D1Database }, userId: string): Promise<Response> {
  const today = todayBjt();
  const threeAgo = dateOffsetBjt(-3);
  const res = await env.DB.batch<any>(briefingStmts(env.DB, userId, today, threeAgo));
  return json(
    buildBriefingData(
      today,
      res[0].results || [],
      res[1].results || [],
      res[2].results || [],
      res[3].results || [],
      res[4].results || [],
    ),
  );
}

export async function ccWeekly(env: { DB: D1Database }, userId: string): Promise<Response> {
  const todayStr = todayBjt();
  const weekStartStr = dateOffsetBjt(-6);
  const lastWeekStartStr = dateOffsetBjt(-13);
  const res = await env.DB.batch<any>([
    ...weeklyAggStmts(env.DB, userId, todayStr, weekStartStr, lastWeekStartStr),
    weekBodyLoadStmt(env.DB, userId, weekStartStr, todayStr),
    env.DB.prepare(
      `SELECT e.primary_muscles, COUNT(*) AS n
       FROM action_motions am
       JOIN exercises e ON e.motion_id=am.motion_id
       WHERE am.user_id=? AND am.date >= ? AND am.date <= ?
         AND e.primary_muscles IS NOT NULL AND e.primary_muscles != '[]'
       GROUP BY e.primary_muscles`,
    ).bind(userId, weekStartStr, todayStr),
  ]);
  return json(
    buildWeeklyData(
      weekStartStr,
      todayStr,
      res[0].results?.[0],
      res[1].results?.[0],
      res[2].results || [],
      res[3].results || [],
    ),
  );
}

export async function ccPRs(env: { DB: D1Database }, userId: string): Promise<Response> {
  const monthStart = monthStartBjt();
  const rows = await prDayRowsStmt(env.DB, userId).all<PRDayRow>();
  return json(computePRsAndChase(rows.results || [], monthStart));
}

export async function ccMuscles(env: { DB: D1Database }, userId: string): Promise<Response> {
  const today = todayBjt();
  const weekStart = dateOffsetBjt(-6);
  const recentStart = dateOffsetBjt(-30);

  const res = await env.DB.batch<any>([
    weekActionMusclesStmt(env.DB, userId, weekStart, today),
    weekBodyLoadStmt(env.DB, userId, weekStart, today),
    histActionMusclesStmt(env.DB, userId),
    env.DB.prepare(
      `SELECT bl.body_part, MAX(s.date) AS last_date
       FROM session_body_load bl
       JOIN sessions s ON s.user_id=bl.user_id AND s.training_id=bl.training_id
       WHERE bl.user_id=? AND bl.level IN ('high','mid')
       GROUP BY bl.body_part`,
    ).bind(userId),
    recentExerciseStmt(env.DB, userId, recentStart),
  ]);

  const muscles = aggregateMuscle3DStates({
    today,
    weekActionRows: res[0].results || [],
    weekBodyLoadRows: res[1].results || [],
    histActionRows: res[2].results || [],
    histBodyLoadRows: res[3].results || [],
    recentExerciseRows: res[4].results || [],
  });

  return json({ today, week_start: weekStart, muscles });
}
