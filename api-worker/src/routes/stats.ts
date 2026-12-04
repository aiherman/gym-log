/**
 * 长期统计查询路由（/api/stats/*）
 */
import type { Env } from "../env";
import { monthsAgoBjt } from "../lib/date";
import { zoneSqlExpr } from "../lib/domain";
import { json } from "../lib/http";
import type { RouteContext, Router } from "../lib/router";

export function registerStatsRoutes(router: Router) {
  router.get("/api/stats/monthly", ({ env, targetUserId }) => statsMonthly(env, targetUserId!));
  router.get("/api/stats/body-part", ({ env, targetUserId }) => statsBodyPart(env, targetUserId!));
  router.get("/api/stats/strength-growth", ({ env, targetUserId }) => statsStrengthGrowth(env, targetUserId!));
  router.get("/api/stats/hot-motions", ({ env, targetUserId }) => statsHotMotions(env, targetUserId!));
  router.get("/api/stats/top-classes", ({ env, targetUserId }) => statsTopClasses(env, targetUserId!));
  router.get("/api/stats/top-trainers", ({ env, targetUserId }) => statsTopTrainers(env, targetUserId!));
  router.get(/^\/api\/stats\/pr\/(\d+)$/, ({ env, targetUserId, params }: RouteContext) =>
    statsPR(env, targetUserId!, Number(params[0])),
  );
}

async function statsMonthly(env: Env, userId: string): Promise<Response> {
  const rows = await env.DB.prepare(
    `SELECT month,
            COUNT(*) AS session_count,
            SUM(CASE WHEN training_type_label='私教' THEN 1 ELSE 0 END) AS pt_count,
            SUM(CASE WHEN training_type_label='团体课' THEN 1 ELSE 0 END) AS group_count,
            (SELECT COALESCE(SUM(rm_kg*times),0) FROM action_sets act WHERE act.user_id=sessions.user_id AND substr(act.date,1,7)=sessions.month AND rm_kg IS NOT NULL AND times IS NOT NULL) AS total_capacity_kg
     FROM sessions WHERE user_id=? GROUP BY month ORDER BY month`,
  ).bind(userId).all();
  return json({ items: rows.results || [] });
}

async function statsBodyPart(env: Env, userId: string): Promise<Response> {
  const rows = await env.DB.prepare(
    `SELECT body_part,
            SUM(CASE WHEN level='high' THEN 1 ELSE 0 END) AS high_cnt,
            SUM(CASE WHEN level='mid'  THEN 1 ELSE 0 END) AS mid_cnt,
            SUM(CASE WHEN level='low'  THEN 1 ELSE 0 END) AS low_cnt,
            COUNT(*) AS total
     FROM session_body_load WHERE user_id=? GROUP BY body_part ORDER BY total DESC`,
  ).bind(userId).all();
  return json({ items: rows.results || [] });
}

async function statsPR(env: Env, userId: string, motionId: number): Promise<Response> {
  const rows = await env.DB.prepare(
    `SELECT date, MAX(rm_kg) AS max_load_kg, MAX(times) AS reps
     FROM action_sets WHERE user_id=? AND motion_id=? AND rm_kg IS NOT NULL
     GROUP BY date ORDER BY date`,
  ).bind(userId, motionId).all();
  return json({ motion_id: motionId, series: rows.results || [] });
}

async function statsStrengthGrowth(env: Env, userId: string): Promise<Response> {
  const zoneExpr = zoneSqlExpr("e_pick");
  const rows = await env.DB.prepare(
    `WITH sets AS (
       SELECT e.name AS motion_name, a.motion_id, a.date, MAX(a.rm_kg) AS day_max
       FROM action_sets a
       JOIN exercises e ON e.motion_id = a.motion_id
       WHERE a.user_id=? AND a.rm_kg IS NOT NULL AND a.rm_kg > 0
         AND e.name IS NOT NULL AND e.name != ''
       GROUP BY e.name, a.motion_id, a.date
     ),
     name_agg AS (
       SELECT motion_name, date, MAX(day_max) AS day_max
       FROM sets GROUP BY motion_name, date
     ),
     agg AS (
       SELECT motion_name,
              COUNT(*) AS days,
              MIN(date) AS first_date,
              MAX(date) AS last_date,
              MAX(day_max) AS peak_kg
       FROM name_agg GROUP BY motion_name HAVING days >= 3
     )
     SELECT a.motion_name, a.days, a.first_date, a.last_date, a.peak_kg,
            (SELECT day_max FROM name_agg WHERE motion_name=a.motion_name AND date=a.first_date) AS first_kg,
            (SELECT day_max FROM name_agg WHERE motion_name=a.motion_name AND date=a.last_date)  AS last_kg,
            (SELECT image FROM exercises e2 WHERE e2.name = a.motion_name AND e2.image IS NOT NULL LIMIT 1) AS motion_image,
            (SELECT motion_id FROM exercises e3 WHERE e3.name = a.motion_name ORDER BY motion_id LIMIT 1) AS motion_id,
            (SELECT ${zoneExpr} FROM exercises e_pick WHERE e_pick.name = a.motion_name AND e_pick.primary_muscles IS NOT NULL LIMIT 1) AS zone
     FROM agg a
     WHERE a.peak_kg > (SELECT day_max FROM name_agg WHERE motion_name=a.motion_name AND date=a.first_date)
     ORDER BY (a.peak_kg - (SELECT day_max FROM name_agg WHERE motion_name=a.motion_name AND date=a.first_date)) DESC`,
  ).bind(userId).all<any>();

  const all = (rows.results || []).map((r) => ({
    motion_id: r.motion_id,
    motion_name: r.motion_name,
    motion_image: r.motion_image,
    first_kg: r.first_kg,
    peak_kg: r.peak_kg,
    last_kg: r.last_kg,
    delta_kg: Number(r.peak_kg) - Number(r.first_kg),
    days: r.days,
    first_date: r.first_date,
    last_date: r.last_date,
    zone: r.zone || "other",
  }));

  return json({
    upper: all.filter((x) => x.zone === "upper").slice(0, 3),
    lower: all.filter((x) => x.zone === "lower").slice(0, 3),
  });
}

async function statsHotMotions(env: Env, userId: string): Promise<Response> {
  const cutoff = monthsAgoBjt(6);
  const zoneExpr = zoneSqlExpr("e_pick");

  const rows = await env.DB.prepare(
    `WITH raw AS (
       SELECT e.name AS motion_name,
              a.date,
              COUNT(*) AS set_cnt,
              SUM(COALESCE(a.rm_kg, 0) * COALESCE(a.times, 0)) AS load_vol,
              SUM(COALESCE(a.times, 0)) AS rep_vol
       FROM action_sets a
       JOIN exercises e ON e.motion_id = a.motion_id
       WHERE a.user_id=? AND a.date >= ?
         AND e.name IS NOT NULL AND e.name != ''
       GROUP BY e.name, a.date
     ),
     agg AS (
       SELECT motion_name,
              COUNT(*) AS days,
              SUM(set_cnt) AS total_sets,
              SUM(load_vol) AS total_capacity_kg,
              SUM(rep_vol) AS total_reps
       FROM raw
       GROUP BY motion_name
       HAVING days >= 2 AND total_capacity_kg > 0
     )
     SELECT a.motion_name, a.days, a.total_sets, a.total_capacity_kg, a.total_reps,
            (SELECT image FROM exercises e2
             WHERE e2.name = a.motion_name AND e2.image IS NOT NULL LIMIT 1) AS motion_image,
            (SELECT motion_id FROM exercises e3
             WHERE e3.name = a.motion_name ORDER BY motion_id LIMIT 1) AS motion_id,
            (SELECT MAX(rm_kg) FROM action_sets s JOIN exercises e4 ON e4.motion_id=s.motion_id
             WHERE s.user_id=? AND e4.name=a.motion_name AND s.date >= ?) AS peak_kg,
            (SELECT ${zoneExpr} FROM exercises e_pick
             WHERE e_pick.name = a.motion_name AND e_pick.primary_muscles IS NOT NULL LIMIT 1) AS zone
     FROM agg a`,
  ).bind(userId, cutoff, userId, cutoff).all<any>();

  const all = (rows.results || []).map((r) => ({
    motion_id: r.motion_id,
    motion_name: r.motion_name,
    motion_image: r.motion_image,
    days: r.days,
    total_sets: r.total_sets,
    total_capacity_kg: Number(r.total_capacity_kg) || 0,
    total_reps: Number(r.total_reps) || 0,
    peak_kg: r.peak_kg,
    zone: r.zone || "other",
    score: 0 as number,
  }));

  const scoreOf = (subset: typeof all) => {
    const maxCap = Math.max(...subset.map((x) => x.total_capacity_kg), 1);
    const maxDays = Math.max(...subset.map((x) => x.days), 1);
    for (const x of subset) {
      x.score = Math.round((0.6 * (x.total_capacity_kg / maxCap) + 0.4 * (x.days / maxDays)) * 1000) / 10;
    }
    subset.sort((a, b) => b.score - a.score);
    return subset;
  };

  return json({
    upper: scoreOf(all.filter((x) => x.zone === "upper")).slice(0, 3),
    lower: scoreOf(all.filter((x) => x.zone === "lower")).slice(0, 3),
    since: cutoff,
  });
}

async function statsTopClasses(env: Env, userId: string): Promise<Response> {
  const rows = await env.DB.prepare(
    `SELECT class_name, COUNT(*) AS n,
            MIN(date) AS first_date, MAX(date) AS last_date
     FROM sessions
     WHERE user_id=? AND training_type_label='团体课' AND class_name IS NOT NULL AND class_name != ''
     GROUP BY class_name
     ORDER BY n DESC
     LIMIT 5`,
  ).bind(userId).all();
  return json({ items: rows.results || [] });
}

async function statsTopTrainers(env: Env, userId: string): Promise<Response> {
  const rows = await env.DB.prepare(
    `SELECT trainer, COUNT(*) AS n,
            SUM(CASE WHEN training_type_label='私教' THEN 1 ELSE 0 END) AS pt_count,
            SUM(CASE WHEN training_type_label='团体课' THEN 1 ELSE 0 END) AS group_count,
            MIN(date) AS first_date, MAX(date) AS last_date
     FROM sessions
     WHERE user_id=? AND trainer IS NOT NULL AND TRIM(trainer) != ''
     GROUP BY trainer
     ORDER BY n DESC
     LIMIT 5`,
  ).bind(userId).all();
  return json({ items: rows.results || [] });
}
