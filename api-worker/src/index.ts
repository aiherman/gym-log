/**
 * gym-log-api 入口：装配路由并导出 Worker handler
 */
import type { Env, ExecutionContext, ExportedHandler, ScheduledEvent } from "./env";
import { json } from "./lib/http";
import { Router } from "./lib/router";
import { registerAdminRoutes } from "./routes/admin";
import { registerAuthRoutes } from "./routes/auth";
import { registerCommandCenterRoutes } from "./routes/command-center";
import { registerCycleRoutes } from "./routes/cycles";
import { registerExerciseRoutes } from "./routes/exercises";
import { registerHealthRoutes } from "./routes/health";
import { registerPlanRoutes } from "./routes/plans";
import { registerProfileRoutes } from "./routes/profile";
import { registerSelfTrainingRoutes } from "./routes/self-training";
import { registerSessionRoutes } from "./routes/sessions";
import { registerInviteRoutes, registerSettingsRoutes } from "./routes/settings";
import { registerShareRoutes } from "./routes/shares";
import { registerSmcRoutes } from "./routes/smc";
import { registerStatsRoutes } from "./routes/stats";
import { runCron } from "./services/cron";

export function buildRouter(): Router {
  const router = new Router();

  router.get("/", () => json({ ok: true, name: "gym-log-api" }), "none");
  router.get("/healthz", () => json({ ok: true, name: "gym-log-api" }), "none");

  registerAuthRoutes(router);
  registerSmcRoutes(router);
  registerSettingsRoutes(router);
  registerInviteRoutes(router);
  registerAdminRoutes(router);
  registerProfileRoutes(router);
  registerExerciseRoutes(router);
  registerSessionRoutes(router);
  registerStatsRoutes(router);
  registerCommandCenterRoutes(router);
  registerPlanRoutes(router);
  registerCycleRoutes(router);
  registerShareRoutes(router);
  registerSelfTrainingRoutes(router);
  registerHealthRoutes(router);

  return router;
}

const router = buildRouter();

const worker: ExportedHandler<Env> = {
  fetch(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
    return router.handle(request, env, ctx);
  },

  async scheduled(event: ScheduledEvent, env: Env, ctx: ExecutionContext): Promise<void> {
    await runCron(env, event, ctx);
  },
};

export default worker;
