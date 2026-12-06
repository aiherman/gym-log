/**
 * 超猩（SMC）绑定与同步路由
 */
import { encryptSmcToken } from "../lib/auth";
import { errorJson, json, readJsonBody } from "../lib/http";
import { invalidateAuthUser } from "../lib/middleware";
import type { RouteContext, Router } from "../lib/router";
import { labelUnlabeled, publicProgress, readProgress, smcWhoAmI, startSync, stepSync } from "../services/sync";

export function registerSmcRoutes(router: Router) {
  router.post("/api/smc/bind", smcBind);
  router.post("/api/smc/unbind", smcUnbind);
  router.post("/api/smc/sync", smcStart);
  router.post("/api/smc/sync/step", smcStep);
  router.post("/api/smc/label", smcLabel);
  router.get(/^\/api\/smc\/sync\/(\d+)$/, smcStatus);
}

async function smcLabel({ env }: RouteContext): Promise<Response> {
  const r = await labelUnlabeled(env, 8);
  return json(r);
}

async function smcBind({ request, env, user }: RouteContext): Promise<Response> {
  const body = await readJsonBody<{ token?: unknown }>(request);
  const token = String(body.token || "").trim();
  if (!token) return errorJson("token_required", 400);

  let whoami: any;
  try {
    whoami = await smcWhoAmI(token);
  } catch (e: unknown) {
    return errorJson("smc_auth_failed", 400, { message: String(e instanceof Error ? e.message : e) });
  }

  const { ciphertext, iv } = await encryptSmcToken(token, env.SMC_TOKEN_KEY);
  await env.DB.prepare(
    `INSERT INTO smc_credentials (user_id, ciphertext, iv, smc_user_id, scopes, authorized_at, last_used_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, datetime('now'))
     ON CONFLICT(user_id) DO UPDATE SET
       ciphertext=excluded.ciphertext, iv=excluded.iv,
       smc_user_id=excluded.smc_user_id, scopes=excluded.scopes,
       authorized_at=excluded.authorized_at, updated_at=datetime('now')`,
  ).bind(
    user!.id,
    ciphertext,
    iv,
    whoami?.userInfo?.userId || null,
    JSON.stringify(whoami?.authInfo?.authScopes || []),
    whoami?.authInfo?.authorizedAt || null,
    whoami?.authInfo?.lastUsedAt || null,
  ).run();

  if (whoami?.userInfo) {
    await env.DB.prepare(
      "UPDATE users SET smc_user_id=?, smc_avatar_url=? WHERE id=?",
    ).bind(whoami.userInfo.userId, whoami.userInfo.userAvatarUrl, user!.id).run();
    invalidateAuthUser(env.DB, user!.id);
  }

  return json({
    ok: true,
    smc_user_id: whoami?.userInfo?.userId,
    avatar_url: whoami?.userInfo?.userAvatarUrl,
  });
}

async function smcUnbind({ env, user }: RouteContext): Promise<Response> {
  await env.DB.prepare("DELETE FROM smc_credentials WHERE user_id=?").bind(user!.id).run();
  return json({ ok: true });
}

async function smcStart({ request, env, user }: RouteContext): Promise<Response> {
  const body = await readJsonBody<{ kind?: unknown }>(request);
  const kind = body.kind === "full" ? "full" : "incremental";
  try {
    const r = await startSync(env, user!.id, kind);
    return json(r);
  } catch (e: unknown) {
    return errorJson("sync_start_failed", 500, { message: String(e instanceof Error ? e.message : e) });
  }
}

async function smcStep({ request, env, user }: RouteContext): Promise<Response> {
  const body = await readJsonBody<{ job_id?: unknown }>(request);
  const jobId = Number(body.job_id);
  if (!jobId) return errorJson("job_id_required", 400);
  const r = await stepSync(env, user!.id, jobId);
  return json(r);
}

async function smcStatus({ env, user, params }: RouteContext): Promise<Response> {
  const jobId = Number(params[0]);
  const job = await env.DB.prepare(
    "SELECT id, kind, status, started_at, finished_at, new_sessions, updated_sessions, new_exercises, error FROM sync_jobs WHERE id=? AND user_id=?",
  ).bind(jobId, user!.id).first<any>();
  if (!job) return errorJson("not_found", 404);
  const progress = await readProgress(env, jobId);
  return json({
    job,
    progress: publicProgress(progress),
    done: job.status !== "running",
  });
}
