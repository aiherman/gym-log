/**
 * Command Center 战况室接口 —— 面向"今天该干嘛"的实时决策数据
 */
import type { Env } from "../env";
import { calcStreak, dateOffsetBjt, monthStartBjt, todayBjt } from "../lib/date";
import { ALL_PART_KEYS, PART_LABEL, PartKey, bodyPartToKey, parseJsonArray } from "../lib/domain";
import { json } from "../lib/http";
import type { Router } from "../lib/router";

export function registerCommandCenterRoutes(router: Router) {
  router.get("/api/cc/briefing", ({ env, targetUserId }) => ccBriefing(env, targetUserId!));
  router.get("/api/cc/weekly", ({ env, targetUserId }) => ccWeekly(env, targetUserId!));
  router.get("/api/cc/prs", ({ env, targetUserId }) => ccPRs(env, targetUserId!));
}

export async function ccBriefing(env: { DB: Env["DB"] }, userId: string): Promise<Response> {
  const today = todayBjt();

  const daysRows = await env.DB.prepare(
    "SELECT DISTINCT date FROM sessions WHERE user_id=? ORDER BY date ASC",
  ).bind(userId).all<{ date: string }>();
  const allDates = (daysRows.results || []).map((r) => r.date);
  const totalDays = allDates.length;

  const lastDate = allDates[allDates.length - 1] || null;
  const daysSinceLast = lastDate
    ? Math.floor((Date.parse(today + "T00:00:00Z") - Date.parse(lastDate + "T00:00:00Z")) / 86400_000)
    : null;

  const { currentStreak, longestStreak } = calcStreak(allDates, today);

  const threeAgo = dateOffsetBjt(-3);
  const [recentBLRows, recentAMRows, partLastBLRows, partLastAMRows] = await Promise.all([
    env.DB.prepare(
      `SELECT body_part FROM session_body_load bl
       JOIN sessions s ON s.user_id=bl.user_id AND s.training_id=bl.training_id
       WHERE bl.user_id=? AND s.date >= ? AND s.date < ?
         AND bl.level IN ('high','mid')`,
    ).bind(userId, threeAgo, today).all<{ body_part: string }>(),
    env.DB.prepare(
      `SELECT DISTINCT e.primary_muscles
       FROM action_motions am
       JOIN sessions s ON s.user_id=am.user_id AND s.training_id=am.training_id
       JOIN exercises e ON e.motion_id=am.motion_id
       WHERE am.user_id=? AND s.date >= ? AND s.date < ?
         AND e.primary_muscles IS NOT NULL AND e.primary_muscles != '' AND e.primary_muscles != '[]'`,
    ).bind(userId, threeAgo, today).all<{ primary_muscles: string }>(),
    env.DB.prepare(
      `SELECT bl.body_part, MAX(s.date) AS last_date
       FROM session_body_load bl
       JOIN sessions s ON s.user_id=bl.user_id AND s.training_id=bl.training_id
       WHERE bl.user_id=? AND bl.level IN ('high','mid')
       GROUP BY bl.body_part`,
    ).bind(userId).all<{ body_part: string; last_date: string }>(),
    env.DB.prepare(
      `SELECT e.primary_muscles, MAX(s.date) AS last_date
       FROM action_motions am
       JOIN sessions s ON s.user_id=am.user_id AND s.training_id=am.training_id
       JOIN exercises e ON e.motion_id=am.motion_id
       WHERE am.user_id=? AND e.primary_muscles IS NOT NULL AND e.primary_muscles != '' AND e.primary_muscles != '[]'
       GROUP BY e.primary_muscles`,
    ).bind(userId).all<{ primary_muscles: string; last_date: string }>(),
  ]);

  const recentPartsHit = new Set<PartKey>();
  for (const r of recentBLRows.results || []) {
    const k = bodyPartToKey(r.body_part);
    if (k) recentPartsHit.add(k);
  }
  for (const r of recentAMRows.results || []) {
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
  for (const r of partLastBLRows.results || []) {
    const k = bodyPartToKey(r.body_part);
    if (k) updatePartLast(k, r.last_date);
  }
  for (const r of partLastAMRows.results || []) {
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

  return json({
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
  });
}

export async function ccWeekly(env: { DB: Env["DB"] }, userId: string): Promise<Response> {
  const todayStr = todayBjt();
  const weekStartStr = dateOffsetBjt(-6);
  const lastWeekStartStr = dateOffsetBjt(-13);
  const lastWeekEndStr = dateOffsetBjt(-7);

  const [thisWeek, lastWeek, blRows, amRows] = await Promise.all([
    aggregateWeek(env, userId, weekStartStr, todayStr),
    aggregateWeek(env, userId, lastWeekStartStr, lastWeekEndStr),
    env.DB.prepare(
      `SELECT bl.body_part, bl.level, COUNT(*) AS n
       FROM session_body_load bl
       JOIN sessions s ON s.user_id=bl.user_id AND s.training_id=bl.training_id
       WHERE bl.user_id=? AND s.date >= ? AND s.date <= ?
       GROUP BY bl.body_part, bl.level`,
    ).bind(userId, weekStartStr, todayStr).all<{ body_part: string; level: string; n: number }>(),
    env.DB.prepare(
      `SELECT e.primary_muscles, COUNT(*) AS n
       FROM action_motions am
       JOIN sessions s ON s.user_id=am.user_id AND s.training_id=am.training_id
       JOIN exercises e ON e.motion_id=am.motion_id
       WHERE am.user_id=? AND s.date >= ? AND s.date <= ?
         AND e.primary_muscles IS NOT NULL AND e.primary_muscles != '[]'
       GROUP BY e.primary_muscles`,
    ).bind(userId, weekStartStr, todayStr).all<{ primary_muscles: string; n: number }>(),
  ]);

  const radar: Record<PartKey, number> = {
    chest: 0, back: 0, shoulder: 0, arm: 0, core: 0, glutes: 0, legs: 0,
  };
  for (const r of blRows.results || []) {
    const k = bodyPartToKey(r.body_part);
    if (!k) continue;
    const w = r.level === "high" ? 3 : r.level === "mid" ? 2 : 1;
    radar[k] += w * (r.n || 1);
  }
  for (const r of amRows.results || []) {
    for (const m of parseJsonArray(r.primary_muscles)) {
      const k = bodyPartToKey(m);
      if (!k) continue;
      radar[k] += r.n || 1;
    }
  }

  return json({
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
  });
}

async function aggregateWeek(env: { DB: Env["DB"] }, userId: string, start: string, end: string) {
  const [sessRow, capRow] = await Promise.all([
    env.DB.prepare(
      `SELECT COUNT(DISTINCT date) AS days, COUNT(*) AS sessions FROM sessions
       WHERE user_id=? AND date >= ? AND date <= ?`,
    ).bind(userId, start, end).first<{ days: number; sessions: number }>(),
    env.DB.prepare(
      `SELECT COALESCE(SUM(rm_kg * times), 0) AS cap, COUNT(*) AS sets_n
       FROM action_sets
       WHERE user_id=? AND date >= ? AND date <= ? AND rm_kg IS NOT NULL AND times IS NOT NULL`,
    ).bind(userId, start, end).first<{ cap: number; sets_n: number }>(),
  ]);
  return {
    sessions: sessRow?.sessions || 0,
    capacity_kg: Math.round((capRow?.cap || 0) * 10) / 10,
    sets: capRow?.sets_n || 0,
  };
}

export async function ccPRs(env: { DB: Env["DB"] }, userId: string): Promise<Response> {
  const monthStart = monthStartBjt();

  const [newPRRows, peakRows] = await Promise.all([
    env.DB.prepare(
      `WITH day_max AS (
         SELECT e.name AS motion_name, a.date, MAX(a.rm_kg) AS day_max
         FROM action_sets a JOIN exercises e ON e.motion_id = a.motion_id
         WHERE a.user_id=? AND a.rm_kg > 0 AND e.name IS NOT NULL
         GROUP BY e.name, a.date
       ),
       hist_before AS (
         SELECT motion_name, MAX(day_max) AS pre_max
         FROM day_max WHERE date < ?
         GROUP BY motion_name
       ),
       this_month AS (
         SELECT motion_name, date, day_max
         FROM day_max WHERE date >= ?
       )
       SELECT tm.motion_name, tm.date, tm.day_max,
              COALESCE(hb.pre_max, 0) AS previous_max,
              (SELECT motion_id FROM exercises WHERE name = tm.motion_name LIMIT 1) AS motion_id
       FROM this_month tm
       LEFT JOIN hist_before hb ON hb.motion_name = tm.motion_name
       WHERE tm.day_max > COALESCE(hb.pre_max, 0)
       ORDER BY tm.day_max DESC, tm.date DESC
       LIMIT 20`,
    ).bind(userId, monthStart, monthStart).all<any>(),
    env.DB.prepare(
      `SELECT e.name AS motion_name, MAX(a.rm_kg) AS peak_kg,
              COUNT(DISTINCT a.date) AS days,
              MAX(a.date) AS last_date,
              (SELECT motion_id FROM exercises WHERE name = e.name LIMIT 1) AS motion_id
       FROM action_sets a JOIN exercises e ON e.motion_id = a.motion_id
       WHERE a.user_id=? AND a.rm_kg > 0 AND e.name IS NOT NULL
       GROUP BY e.name
       HAVING days >= 3 AND peak_kg >= 20
       ORDER BY peak_kg DESC`,
    ).bind(userId).all<any>(),
  ]);

  const seen = new Set<string>();
  const newPRs = (newPRRows.results || [])
    .filter((r) => {
      if (seen.has(r.motion_name)) return false;
      seen.add(r.motion_name);
      return true;
    })
    .slice(0, 5)
    .map((r) => ({
      motion_id: r.motion_id,
      motion_name: r.motion_name,
      date: r.date,
      pr_kg: r.day_max,
      previous_max_kg: r.previous_max || null,
      delta_kg: r.previous_max ? Math.round((r.day_max - r.previous_max) * 10) / 10 : null,
    }));

  const chaseCandidates = (peakRows.results || [])
    .map((r) => {
      const peak = Number(r.peak_kg);
      const nextMilestone = Math.ceil((peak + 0.01) / 5) * 5;
      const gap = Math.round((nextMilestone - peak) * 10) / 10;
      return {
        motion_id: r.motion_id,
        motion_name: r.motion_name,
        peak_kg: peak,
        next_milestone_kg: nextMilestone,
        gap_kg: gap,
        days: r.days,
        last_date: r.last_date,
      };
    })
    .filter((x) => x.gap_kg >= 0.5 && x.gap_kg <= 5)
    .sort((a, b) => a.gap_kg - b.gap_kg)
    .slice(0, 5);

  return json({
    new_prs: newPRs,
    new_pr_count: newPRs.length,
    chase_list: chaseCandidates,
    month_start: monthStart,
  });
}
