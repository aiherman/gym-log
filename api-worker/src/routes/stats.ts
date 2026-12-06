/**
 * 长期统计查询路由（/api/stats/*）
 */
import type { D1Database, ExecutionContext } from "../env";
import { getCachedAnalytics, setCachedAnalytics } from "../lib/analytics-cache";
import { monthsAgoBjt, todayBjt } from "../lib/date";
import { classifyPrimaryMusclesZone } from "../lib/domain";
import { json } from "../lib/http";
import type { RouteContext, Router } from "../lib/router";
import { getMuscleStats } from "./exercises";

export interface StrengthGrowthDayRow {
  motion_name: string;
  motion_id: number;
  motion_image: string | null;
  zone?: string | null;
  primary_muscles?: string | null;
  date: string;
  day_max: number;
}

export interface StrengthGrowthItem {
  motion_id: number;
  motion_name: string;
  motion_image: string | null;
  first_kg: number;
  peak_kg: number;
  last_kg: number;
  delta_kg: number;
  days: number;
  first_date: string;
  last_date: string;
  zone: string;
}

interface StatsUserSnapshot {
  monthly: any[];
  body_part: any[];
  strength_growth: { upper: StrengthGrowthItem[]; lower: StrengthGrowthItem[] };
  hot_motions: { upper: any[]; lower: any[]; since: string };
  top_classes: any[];
  top_trainers: any[];
  one_rm_motions: any[];
}

export function registerStatsRoutes(router: Router) {
  router.get("/api/stats/overview", ({ env, ctx, targetUserId }) => statsOverview(env, ctx, targetUserId!));
  router.get("/api/stats/monthly", ({ env, targetUserId }) => statsMonthly(env, targetUserId!));
  router.get("/api/stats/body-part", ({ env, targetUserId }) => statsBodyPart(env, targetUserId!));
  router.get("/api/stats/strength-growth", ({ env, targetUserId }) => statsStrengthGrowth(env, targetUserId!));
  router.get("/api/stats/hot-motions", ({ env, targetUserId }) => statsHotMotions(env, targetUserId!));
  router.get("/api/stats/top-classes", ({ env, targetUserId }) => statsTopClasses(env, targetUserId!));
  router.get("/api/stats/top-trainers", ({ env, targetUserId }) => statsTopTrainers(env, targetUserId!));
  router.get("/api/stats/1rm-motions", ({ env, targetUserId }) => statsOneRMMotions(env, targetUserId!));
  router.get(/^\/api\/stats\/pr\/(\d+)$/, ({ env, targetUserId, params }: RouteContext) =>
    statsPR(env, targetUserId!, Number(params[0])),
  );
}

/** Epley 公式估算 1RM（reps<=1 直接返回负重，reps 上限截断 30 避免高次畸变） */
export function calcEstimated1RM(weightKg: number, reps: number): number {
  if (!Number.isFinite(weightKg) || weightKg <= 0) return 0;
  const r = Number.isFinite(reps) && reps > 0 ? Math.min(reps, 30) : 1;
  if (r <= 1) return Math.round(weightKg * 10) / 10;
  return Math.round(weightKg * (1 + r / 30) * 10) / 10;
}

function monthlyStmt(db: D1Database, userId: string) {
  return db.prepare(
    `WITH cap AS (
       SELECT substr(date, 1, 7) AS month,
              COALESCE(SUM(rm_kg * times), 0) AS total_capacity_kg
       FROM action_sets
       WHERE user_id=? AND rm_kg IS NOT NULL AND times IS NOT NULL
       GROUP BY substr(date, 1, 7)
     )
     SELECT s.month,
            COUNT(*) AS session_count,
            SUM(CASE WHEN s.training_type_label='私教' THEN 1 ELSE 0 END) AS pt_count,
            SUM(CASE WHEN s.training_type_label='团体课' THEN 1 ELSE 0 END) AS group_count,
            COALESCE(cap.total_capacity_kg, 0) AS total_capacity_kg
     FROM sessions s
     LEFT JOIN cap ON cap.month = s.month
     WHERE s.user_id=?
     GROUP BY s.month
     ORDER BY s.month`,
  ).bind(userId, userId);
}

function bodyPartStmt(db: D1Database, userId: string) {
  return db.prepare(
    `SELECT body_part,
            SUM(CASE WHEN level='high' THEN 1 ELSE 0 END) AS high_cnt,
            SUM(CASE WHEN level='mid'  THEN 1 ELSE 0 END) AS mid_cnt,
            SUM(CASE WHEN level='low'  THEN 1 ELSE 0 END) AS low_cnt,
            COUNT(*) AS total
     FROM session_body_load WHERE user_id=? GROUP BY body_part ORDER BY total DESC`,
  ).bind(userId);
}

export function computeStrengthGrowth(rows: StrengthGrowthDayRow[]): {
  upper: StrengthGrowthItem[];
  lower: StrengthGrowthItem[];
} {
  const byMotion = new Map<
    string,
    {
      motion_id: number;
      motion_name: string;
      motion_image: string | null;
      zone: string;
      dayMaxMap: Map<string, number>;
    }
  >();

  for (const r of rows) {
    const kg = Number(r.day_max) || 0;
    if (kg <= 0 || !r.motion_name) continue;
    const rowZone = r.zone || classifyPrimaryMusclesZone(r.primary_muscles);
    let cur = byMotion.get(r.motion_name);
    if (!cur) {
      const dayMaxMap = new Map<string, number>();
      dayMaxMap.set(r.date, kg);
      byMotion.set(r.motion_name, {
        motion_id: r.motion_id,
        motion_name: r.motion_name,
        motion_image: r.motion_image ?? null,
        zone: rowZone || "other",
        dayMaxMap,
      });
    } else {
      if (r.motion_id < cur.motion_id) cur.motion_id = r.motion_id;
      if (!cur.motion_image && r.motion_image) cur.motion_image = r.motion_image;
      if ((cur.zone === "other" || !cur.zone) && rowZone && rowZone !== "other") cur.zone = rowZone;
      const prevKg = cur.dayMaxMap.get(r.date);
      if (prevKg === undefined || kg > prevKg) {
        cur.dayMaxMap.set(r.date, kg);
      }
    }
  }

  const all: StrengthGrowthItem[] = [];
  for (const m of byMotion.values()) {
    const days = m.dayMaxMap.size;
    if (days < 3) continue;
    let firstDate = "";
    let firstKg = 0;
    let lastDate = "";
    let lastKg = 0;
    let peakKg = 0;
    for (const [dt, kg] of m.dayMaxMap.entries()) {
      if (!firstDate || dt < firstDate) {
        firstDate = dt;
        firstKg = kg;
      }
      if (!lastDate || dt > lastDate) {
        lastDate = dt;
        lastKg = kg;
      }
      if (kg > peakKg) peakKg = kg;
    }
    if (peakKg <= firstKg) continue;
    all.push({
      motion_id: m.motion_id,
      motion_name: m.motion_name,
      motion_image: m.motion_image,
      first_kg: firstKg,
      peak_kg: peakKg,
      last_kg: lastKg,
      delta_kg: Math.round((peakKg - firstKg) * 10) / 10,
      days,
      first_date: firstDate,
      last_date: lastDate,
      zone: m.zone || "other",
    });
  }

  all.sort((a, b) => b.delta_kg - a.delta_kg);

  return {
    upper: all.filter((x) => x.zone === "upper").slice(0, 3),
    lower: all.filter((x) => x.zone === "lower").slice(0, 3),
  };
}

function strengthGrowthStmt(db: D1Database, userId: string) {
  return db.prepare(
    `WITH by_md AS (
       SELECT motion_id, date, MAX(rm_kg) AS day_max
       FROM action_sets
       WHERE user_id=? AND rm_kg IS NOT NULL AND rm_kg > 0
       GROUP BY motion_id, date
     )
     SELECT e.name AS motion_name,
            d.motion_id,
            e.image AS motion_image,
            e.primary_muscles,
            d.date,
            d.day_max
     FROM by_md d
     JOIN exercises e ON e.motion_id = d.motion_id
     WHERE e.name IS NOT NULL AND e.name != ''`,
  ).bind(userId);
}

function hotMotionsStmt(db: D1Database, userId: string, cutoff: string) {
  return db.prepare(
    `WITH by_md AS (
       SELECT motion_id, date,
              COUNT(*) AS day_sets,
              SUM(COALESCE(rm_kg, 0) * COALESCE(times, 0)) AS day_cap,
              SUM(COALESCE(times, 0)) AS day_reps,
              MAX(rm_kg) AS day_peak
       FROM action_sets
       WHERE user_id=? AND date >= ?
       GROUP BY motion_id, date
     )
     SELECT e.name AS motion_name,
            d.motion_id,
            e.image AS motion_image,
            e.primary_muscles,
            d.date,
            d.day_sets,
            d.day_cap,
            d.day_reps,
            d.day_peak
     FROM by_md d
     JOIN exercises e ON e.motion_id = d.motion_id
     WHERE e.name IS NOT NULL AND e.name != ''`,
  ).bind(userId, cutoff);
}

function formatHotMotions(rows: any[], cutoff: string): { upper: any[]; lower: any[]; since: string } {
  const byMotion = new Map<
    string,
    {
      motion_id: number;
      motion_name: string;
      motion_image: string | null;
      dates: Set<string>;
      total_sets: number;
      total_capacity_kg: number;
      total_reps: number;
      peak_kg: number | null;
      zone: string;
    }
  >();

  for (const r of rows) {
    if (!r.motion_name) continue;
    const rowZone = r.zone || classifyPrimaryMusclesZone(r.primary_muscles);
    const rowPeak = r.day_peak !== null && r.day_peak !== undefined ? Number(r.day_peak) : null;
    let cur = byMotion.get(r.motion_name);
    if (!cur) {
      const dates = new Set<string>();
      if (r.date) dates.add(r.date);
      byMotion.set(r.motion_name, {
        motion_id: r.motion_id,
        motion_name: r.motion_name,
        motion_image: r.motion_image ?? null,
        dates,
        total_sets: Number(r.day_sets) || 0,
        total_capacity_kg: Number(r.day_cap) || 0,
        total_reps: Number(r.day_reps) || 0,
        peak_kg: rowPeak,
        zone: rowZone || "other",
      });
    } else {
      if (r.motion_id < cur.motion_id) cur.motion_id = r.motion_id;
      if (!cur.motion_image && r.motion_image) cur.motion_image = r.motion_image;
      if ((cur.zone === "other" || !cur.zone) && rowZone && rowZone !== "other") cur.zone = rowZone;
      if (r.date) cur.dates.add(r.date);
      cur.total_sets += Number(r.day_sets) || 0;
      cur.total_capacity_kg += Number(r.day_cap) || 0;
      cur.total_reps += Number(r.day_reps) || 0;
      if (rowPeak !== null && (cur.peak_kg === null || rowPeak > cur.peak_kg)) {
        cur.peak_kg = rowPeak;
      }
    }
  }

  const all = [...byMotion.values()]
    .map((m) => ({
      motion_id: m.motion_id,
      motion_name: m.motion_name,
      motion_image: m.motion_image,
      days: m.dates.size,
      total_sets: m.total_sets,
      total_capacity_kg: m.total_capacity_kg,
      total_reps: m.total_reps,
      peak_kg: m.peak_kg,
      zone: m.zone,
      score: 0 as number,
    }))
    .filter((x) => x.days >= 2 && x.total_capacity_kg > 0);

  const scoreOf = (subset: typeof all) => {
    const maxCap = Math.max(...subset.map((x) => x.total_capacity_kg), 1);
    const maxDays = Math.max(...subset.map((x) => x.days), 1);
    for (const x of subset) {
      x.score = Math.round((0.6 * (x.total_capacity_kg / maxCap) + 0.4 * (x.days / maxDays)) * 1000) / 10;
    }
    subset.sort((a, b) => b.score - a.score);
    return subset;
  };

  return {
    upper: scoreOf(all.filter((x) => x.zone === "upper")).slice(0, 3),
    lower: scoreOf(all.filter((x) => x.zone === "lower")).slice(0, 3),
    since: cutoff,
  };
}

function topClassesStmt(db: D1Database, userId: string) {
  return db.prepare(
    `SELECT class_name, COUNT(*) AS n,
            MIN(date) AS first_date, MAX(date) AS last_date
     FROM sessions
     WHERE user_id=? AND training_type_label='团体课' AND class_name IS NOT NULL AND class_name != ''
     GROUP BY class_name
     ORDER BY n DESC
     LIMIT 5`,
  ).bind(userId);
}

function topTrainersStmt(db: D1Database, userId: string) {
  return db.prepare(
    `SELECT trainer, COUNT(*) AS n,
            SUM(CASE WHEN training_type_label='私教' THEN 1 ELSE 0 END) AS pt_count,
            SUM(CASE WHEN training_type_label='团体课' THEN 1 ELSE 0 END) AS group_count,
            MIN(date) AS first_date, MAX(date) AS last_date
     FROM sessions
     WHERE user_id=? AND trainer IS NOT NULL AND TRIM(trainer) != ''
     GROUP BY trainer
     ORDER BY n DESC
     LIMIT 5`,
  ).bind(userId);
}

function oneRMMotionsStmt(db: D1Database, userId: string) {
  return db.prepare(
    `SELECT a.motion_id,
            e.name AS motion_name,
            COUNT(DISTINCT a.date) AS days,
            MAX(a.rm_kg) AS peak_kg,
            MAX(a.date) AS last_date
     FROM action_sets a
     JOIN exercises e ON e.motion_id = a.motion_id
     WHERE a.user_id=? AND a.rm_kg IS NOT NULL AND a.rm_kg > 0
       AND e.name IS NOT NULL AND e.name != ''
     GROUP BY a.motion_id, e.name
     HAVING days >= 2
     ORDER BY days DESC, last_date DESC
     LIMIT 20`,
  ).bind(userId);
}

export async function statsOverview(
  env: { DB: D1Database },
  ctx: ExecutionContext,
  userId: string,
): Promise<Response> {
  const today = todayBjt();
  const cached = await getCachedAnalytics<StatsUserSnapshot>(env, userId, "stats_overview_v2", today);
  if (cached) {
    const muscles = await getMuscleStats(env);
    return json({ ...cached, muscles }, 200, { "cache-control": "private, max-age=60" });
  }

  const cutoff = monthsAgoBjt(6);
  const [batchRes, muscles] = await Promise.all([
    env.DB.batch<any>([
      monthlyStmt(env.DB, userId),
      bodyPartStmt(env.DB, userId),
      strengthGrowthStmt(env.DB, userId),
      hotMotionsStmt(env.DB, userId, cutoff),
      topClassesStmt(env.DB, userId),
      topTrainersStmt(env.DB, userId),
      oneRMMotionsStmt(env.DB, userId),
    ]),
    getMuscleStats(env),
  ]);

  const userPayload: StatsUserSnapshot = {
    monthly: batchRes[0].results || [],
    body_part: batchRes[1].results || [],
    strength_growth: computeStrengthGrowth((batchRes[2].results || []) as StrengthGrowthDayRow[]),
    hot_motions: formatHotMotions(batchRes[3].results || [], cutoff),
    top_classes: batchRes[4].results || [],
    top_trainers: batchRes[5].results || [],
    one_rm_motions: batchRes[6].results || [],
  };

  ctx.waitUntil(setCachedAnalytics(env, userId, "stats_overview_v2", today, userPayload));
  return json({ ...userPayload, muscles }, 200, { "cache-control": "private, max-age=60" });
}

export async function statsMonthly(env: { DB: D1Database }, userId: string): Promise<Response> {
  const rows = await monthlyStmt(env.DB, userId).all();
  return json({ items: rows.results || [] });
}

export async function statsBodyPart(env: { DB: D1Database }, userId: string): Promise<Response> {
  const rows = await bodyPartStmt(env.DB, userId).all();
  return json({ items: rows.results || [] });
}

export async function statsOneRMMotions(env: { DB: D1Database }, userId: string): Promise<Response> {
  const rows = await oneRMMotionsStmt(env.DB, userId).all<any>();
  return json({ items: rows.results || [] });
}

export async function statsPR(env: { DB: D1Database }, userId: string, motionId: number): Promise<Response> {
  const rows = await env.DB.prepare(
    `SELECT date, rm_kg, times
     FROM action_sets
     WHERE user_id=? AND motion_id=? AND rm_kg IS NOT NULL AND rm_kg > 0
     ORDER BY date ASC`,
  ).bind(userId, motionId).all<{ date: string; rm_kg: number; times: number | null }>();

  const byDate = new Map<
    string,
    { date: string; max_load_kg: number; reps: number; e1rm_kg: number; best_set_kg: number; best_set_reps: number }
  >();

  for (const r of rows.results || []) {
    const kg = Number(r.rm_kg) || 0;
    const reps = Number(r.times) || 1;
    const e1rm = calcEstimated1RM(kg, reps);
    const cur = byDate.get(r.date);
    if (!cur) {
      byDate.set(r.date, {
        date: r.date,
        max_load_kg: kg,
        reps,
        e1rm_kg: e1rm,
        best_set_kg: kg,
        best_set_reps: reps,
      });
    } else {
      if (kg > cur.max_load_kg) {
        cur.max_load_kg = kg;
        cur.reps = reps;
      }
      if (e1rm > cur.e1rm_kg) {
        cur.e1rm_kg = e1rm;
        cur.best_set_kg = kg;
        cur.best_set_reps = reps;
      }
    }
  }

  return json({ motion_id: motionId, series: [...byDate.values()] });
}

export async function statsStrengthGrowth(env: { DB: D1Database }, userId: string): Promise<Response> {
  const rows = await strengthGrowthStmt(env.DB, userId).all<StrengthGrowthDayRow>();
  return json(computeStrengthGrowth(rows.results || []));
}

export async function statsHotMotions(env: { DB: D1Database }, userId: string): Promise<Response> {
  const cutoff = monthsAgoBjt(6);
  const rows = await hotMotionsStmt(env.DB, userId, cutoff).all<any>();
  return json(formatHotMotions(rows.results || [], cutoff));
}

export async function statsTopClasses(env: { DB: D1Database }, userId: string): Promise<Response> {
  const rows = await topClassesStmt(env.DB, userId).all();
  return json({ items: rows.results || [] });
}

export async function statsTopTrainers(env: { DB: D1Database }, userId: string): Promise<Response> {
  const rows = await topTrainersStmt(env.DB, userId).all();
  return json({ items: rows.results || [] });
}
