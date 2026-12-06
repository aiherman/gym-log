/**
 * Command Center 战况室接口 —— 面向"今天该干嘛"的实时决策数据
 */
import type { D1Database, ExecutionContext } from "../env";
import { getCachedAnalytics, setCachedAnalytics } from "../lib/analytics-cache";
import { calcStreak, dateOffsetBjt, monthStartBjt, todayBjt } from "../lib/date";
import { ALL_PART_KEYS, PART_LABEL, PartKey, bodyPartToKey, parseJsonArray } from "../lib/domain";
import { json } from "../lib/http";
import { aggregateMuscle3DStates } from "../lib/muscle-3d";
import type { Router } from "../lib/router";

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
       JOIN sessions s ON s.user_id=am.user_id AND s.training_id=am.training_id
       JOIN exercises e ON e.motion_id=am.motion_id
       WHERE am.user_id=? AND s.date >= ? AND s.date < ?
         AND e.primary_muscles IS NOT NULL AND e.primary_muscles != '' AND e.primary_muscles != '[]'`,
    ).bind(userId, threeAgo, today),
    db.prepare(
      `SELECT bl.body_part, MAX(s.date) AS last_date
       FROM session_body_load bl
       JOIN sessions s ON s.user_id=bl.user_id AND s.training_id=bl.training_id
       WHERE bl.user_id=? AND bl.level IN ('high','mid')
       GROUP BY bl.body_part`,
    ).bind(userId),
    db.prepare(
      `SELECT e.primary_muscles, MAX(s.date) AS last_date
       FROM action_motions am
       JOIN sessions s ON s.user_id=am.user_id AND s.training_id=am.training_id
       JOIN exercises e ON e.motion_id=am.motion_id
       WHERE am.user_id=? AND e.primary_muscles IS NOT NULL AND e.primary_muscles != '' AND e.primary_muscles != '[]'
       GROUP BY e.primary_muscles`,
    ).bind(userId),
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
    statusText = "开启你的第一次训练";
  } else if (daysSinceLast === 0) {
    status = "ready";
    statusText = "今天已训练 · 好好恢复";
  } else if (daysSinceLast <= 2) {
    status = "ready";
    statusText = `距上次训练 ${daysSinceLast} 天 · 状态正好`;
  } else if (daysSinceLast <= 5) {
    status = "should-train";
    statusText = `已 ${daysSinceLast} 天没练 · 该动起来了`;
  } else if (daysSinceLast <= 10) {
    status = "streak-risk";
    statusText = `已 ${daysSinceLast} 天断档 · 状态在流失`;
  } else {
    status = "broken";
    statusText = `已 ${daysSinceLast} 天没练 · 从今天重新开始`;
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
     JOIN sessions s ON s.user_id=am.user_id AND s.training_id=am.training_id
     JOIN exercises e ON e.motion_id=am.motion_id
     WHERE am.user_id=? AND s.date >= ? AND s.date <= ?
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
    `SELECT e.name AS motion_name,
            MIN(a.motion_id) AS motion_id,
            a.date,
            MAX(a.rm_kg) AS day_max
     FROM action_sets a
     JOIN exercises e ON e.motion_id = a.motion_id
     WHERE a.user_id=? AND a.rm_kg > 0 AND e.name IS NOT NULL AND e.name != ''
     GROUP BY e.name, a.date`,
  ).bind(userId);
}

export function computePRsAndChase(rows: PRDayRow[], monthStart: string) {
  const byMotion = new Map<
    string,
    {
      motion_id: number;
      motion_name: string;
      days: number;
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
        days: 0,
        last_date: r.date,
        peak_kg: 0,
        pre_max: 0,
        month_best: null,
      };
      byMotion.set(r.motion_name, cur);
    }
    cur.days += 1;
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
    .filter((m) => m.days >= 3 && m.peak_kg >= 20)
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
        days: m.days,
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
    `SELECT e.name AS motion_name, e.primary_muscles, MAX(s.date) AS last_date
     FROM action_motions am
     JOIN sessions s ON s.user_id=am.user_id AND s.training_id=am.training_id
     JOIN exercises e ON e.motion_id=am.motion_id
     WHERE am.user_id=? AND s.date >= ?
       AND e.name IS NOT NULL AND e.name != ''
       AND e.primary_muscles IS NOT NULL AND e.primary_muscles != '' AND e.primary_muscles != '[]'
     GROUP BY e.name, e.primary_muscles
     ORDER BY last_date DESC`,
  ).bind(userId, recentStart);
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

  const res = await env.DB.batch<any>([
    ...briefingStmts(env.DB, userId, today, threeAgo),
    ...weeklyAggStmts(env.DB, userId, today, weekStartStr, lastWeekStartStr),
    weekBodyLoadStmt(env.DB, userId, weekStartStr, today),
    weekActionMusclesStmt(env.DB, userId, weekStartStr, today),
    prDayRowsStmt(env.DB, userId),
    recentExerciseStmt(env.DB, userId, recentStart),
  ]);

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

  const payload = {
    briefing,
    weekly,
    prs,
    muscles_3d: { today, week_start: weekStartStr, muscles: muscles3D },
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
       JOIN sessions s ON s.user_id=am.user_id AND s.training_id=am.training_id
       JOIN exercises e ON e.motion_id=am.motion_id
       WHERE am.user_id=? AND s.date >= ? AND s.date <= ?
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
    env.DB.prepare(
      `SELECT e.primary_muscles, MAX(s.date) AS last_date
       FROM action_motions am
       JOIN sessions s ON s.user_id=am.user_id AND s.training_id=am.training_id
       JOIN exercises e ON e.motion_id=am.motion_id
       WHERE am.user_id=? AND e.primary_muscles IS NOT NULL AND e.primary_muscles != '' AND e.primary_muscles != '[]'
       GROUP BY e.primary_muscles`,
    ).bind(userId),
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
