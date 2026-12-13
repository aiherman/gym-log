/**
 * 训练计划存储、AI 排训与教练课候选/复用路由
 */
import type { Env } from "../env";
import { errorJson, json, readJsonBody, safeJson } from "../lib/http";
import type { RouteContext, Router } from "../lib/router";
import { loadSessionPlanData } from "../lib/session-plan";
import { planWorkout, type PlanReq } from "../services/ai-plan";
import { canAccessPersonalHealth } from "../services/g-health";
import { planCandidatesRoute, planReuseRoute, type CandReq } from "../services/plan-candidates";

export function registerPlanRoutes(router: Router) {
  router.post(/^\/api\/sessions\/(-?\d+)\/save-as-plan$/, ({ request, env, targetUserId, params }: RouteContext) =>
    saveSessionAsPlan(env, targetUserId!, Number(params[0]), request),
  );
  router.get("/api/plans", ({ env, targetUserId }) => listPlans(env, targetUserId!));
  router.post("/api/plans", ({ request, env, targetUserId }) => createPlan(env, targetUserId!, request));
  router.get(/^\/api\/plans\/(\d+)$/, ({ env, targetUserId, params }) => getPlan(env, targetUserId!, Number(params[0])));
  router.patch(/^\/api\/plans\/(\d+)$/, ({ request, env, targetUserId, params }) =>
    updatePlan(env, targetUserId!, Number(params[0]), request),
  );
  router.delete(/^\/api\/plans\/(\d+)$/, ({ env, targetUserId, params }) =>
    deletePlan(env, targetUserId!, Number(params[0])),
  );
  router.post(/^\/api\/plans\/(\d+)\/use$/, ({ env, targetUserId, params }) =>
    usePlan(env, targetUserId!, Number(params[0])),
  );

  router.post("/api/ai/plan", async ({ request, env, user, targetUserId }) => {
    const body = await readJsonBody<PlanReq>(request);
    return planWorkout(env, targetUserId!, body, {
      canUseHealth: canAccessPersonalHealth(user, targetUserId),
    });
  });
  router.post("/api/plan/candidates", ({ request, env, targetUserId }) =>
    planCandidatesRoute(request, env, targetUserId!),
  );
  router.post(/^\/api\/plan\/reuse\/(\d+)$/, async ({ request, env, targetUserId, params }) => {
    const body = await readJsonBody<CandReq>(request);
    return planReuseRoute(env, targetUserId!, Number(params[0]), body);
  });
}

async function listPlans(env: Env, userId: string): Promise<Response> {
  const rows = await env.DB.prepare(
    `SELECT id, name, stage, stage_name, goal_parts, duration_min, source,
            favorite, last_used_at, use_count, created_at, updated_at
     FROM workout_plans WHERE user_id=?
     ORDER BY favorite DESC, updated_at DESC`,
  ).bind(userId).all<any>();
  return json({
    items: (rows.results || []).map((r) => ({ ...r, goal_parts: safeJson(r.goal_parts) })),
  });
}

async function createPlan(env: Env, userId: string, request: Request): Promise<Response> {
  const body = await readJsonBody<any>(request);
  const name = String(body.name || "").trim();
  if (!name) return errorJson("name_required", 400);
  if (!Array.isArray(body.modules) || body.modules.length === 0) {
    return errorJson("modules_required", 400);
  }

  const r = await env.DB.prepare(
    `INSERT INTO workout_plans
      (user_id, name, stage, stage_name, goal_parts, duration_min, source, reasoning, modules_json)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?) RETURNING id`,
  ).bind(
    userId,
    name,
    body.stage || null,
    body.stage_name || null,
    JSON.stringify(body.goal_parts || []),
    body.duration_min || null,
    body.source || "ai",
    body.reasoning || null,
    JSON.stringify(body.modules),
  ).first<{ id: number }>();
  return json({ ok: true, id: r?.id });
}

async function getPlan(env: Env, userId: string, id: number): Promise<Response> {
  const p = await env.DB.prepare("SELECT * FROM workout_plans WHERE id=? AND user_id=?")
    .bind(id, userId).first<any>();
  if (!p) return errorJson("not_found", 404);
  return json({
    ...p,
    goal_parts: safeJson(p.goal_parts),
    modules: safeJson(p.modules_json),
    modules_json: undefined,
  });
}

async function updatePlan(env: Env, userId: string, id: number, request: Request): Promise<Response> {
  const body = await readJsonBody<any>(request);
  const fields: string[] = [];
  const binds: unknown[] = [];
  if (typeof body.name === "string") { fields.push("name=?"); binds.push(body.name.trim()); }
  if (typeof body.favorite === "boolean") { fields.push("favorite=?"); binds.push(body.favorite ? 1 : 0); }
  if (Array.isArray(body.modules)) { fields.push("modules_json=?"); binds.push(JSON.stringify(body.modules)); }
  if (typeof body.reasoning === "string") { fields.push("reasoning=?"); binds.push(body.reasoning); }
  if (fields.length === 0) return errorJson("no_field_to_update", 400);
  fields.push("updated_at=datetime('now')");

  await env.DB.prepare(`UPDATE workout_plans SET ${fields.join(", ")} WHERE id=? AND user_id=?`)
    .bind(...binds, id, userId).run();
  return json({ ok: true });
}

async function deletePlan(env: Env, userId: string, id: number): Promise<Response> {
  await env.DB.prepare("DELETE FROM workout_plans WHERE id=? AND user_id=?").bind(id, userId).run();
  return json({ ok: true });
}

async function usePlan(env: Env, userId: string, id: number): Promise<Response> {
  await env.DB.prepare(
    "UPDATE workout_plans SET use_count=use_count+1, last_used_at=datetime('now') WHERE id=? AND user_id=?",
  ).bind(id, userId).run();
  return json({ ok: true });
}

async function saveSessionAsPlan(env: Env, userId: string, tid: number, request: Request): Promise<Response> {
  const body = await readJsonBody<{ name?: unknown }>(request);
  const name = String(body.name || "").trim();
  if (!name) return errorJson("name_required", 400);

  const built = await loadSessionPlanData(env, userId, tid, { includeHistoricalMax: false, includeCue: false });
  if (!built.ok) {
    return errorJson(built.error, built.error === "session_not_found" ? 404 : 400, { message: built.message });
  }

  const r = await env.DB.prepare(
    `INSERT INTO workout_plans
      (user_id, name, stage, stage_name, goal_parts, duration_min, source, reasoning, modules_json)
     VALUES (?, ?, ?, ?, ?, ?, 'from_session', ?, ?) RETURNING id`,
  ).bind(
    userId,
    name,
    null,
    null,
    JSON.stringify(built.goalParts),
    null,
    `复制自 ${built.meta.date} 的课程：${built.meta.plan_title || ""}`,
    JSON.stringify(built.modules),
  ).first<{ id: number }>();

  return json({ ok: true, id: r?.id });
}
