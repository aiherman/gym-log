/**
 * Cron 触发的定时任务：每天扫开了自动同步的用户，跑一次增量同步
 */
import type { Env, ExecutionContext, ScheduledEvent } from "../env";
import { startSync, stepSync } from "./sync";

const MAX_STEPS_PER_USER = 30;
const MIN_HOURS_BETWEEN_SYNCS = 20;

export async function runCron(env: Env, _event: ScheduledEvent, ctx: ExecutionContext): Promise<void> {
  const users = await env.DB.prepare(
    `SELECT u.id, u.email
     FROM users u
     JOIN smc_credentials c ON c.user_id = u.id
     WHERE u.auto_sync_enabled = 1 AND u.is_active = 1
       AND (u.last_auto_sync_at IS NULL
            OR julianday('now') - julianday(u.last_auto_sync_at) > ?/24.0)`,
  ).bind(MIN_HOURS_BETWEEN_SYNCS).all<{ id: string; email: string }>();

  const list = users.results || [];
  console.log(JSON.stringify({ level: "info", op: "cron_start", user_count: list.length }));

  for (const u of list) {
    ctx.waitUntil(
      syncOneUser(env, u.id).catch((e: unknown) => {
        const msg = e instanceof Error ? e.message : String(e);
        console.error(JSON.stringify({ level: "error", op: "cron_sync_fail", email: u.email, message: msg }));
      }),
    );
  }
}

async function syncOneUser(env: Env, userId: string): Promise<void> {
  const start = await startSync(env, userId, "incremental");
  if (!start.job_id) return;
  const jobId = start.job_id as number;

  for (let i = 0; i < MAX_STEPS_PER_USER; i++) {
    let r: any;
    try {
      r = await stepSync(env, userId, jobId);
    } catch {
      return;
    }
    if (r.done) break;
    await new Promise((res) => setTimeout(res, 300));
  }

  await env.DB.prepare("UPDATE users SET last_auto_sync_at=datetime('now') WHERE id=?").bind(userId).run();
}
