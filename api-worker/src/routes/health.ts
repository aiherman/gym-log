/**
 * 个人生理恢复度代理路由（/api/health/readiness）
 * 仅允许管理员本人账号访问；非管理员或未配置绑定时优雅返回 { available: false }。
 */
import { dateOffsetBjt, todayBjt } from "../lib/date";
import { errorJson, json, parseIntSafe } from "../lib/http";
import type { RouteContext, Router } from "../lib/router";
import {
  canAccessPersonalHealth,
  fetchDailyReadiness,
  isGHealthConfigured,
  triggerWorkoutHrSync,
} from "../services/g-health";

export function registerHealthRoutes(router: Router) {
  router.get("/api/health/readiness", getHealthReadiness);
  router.post("/api/health/sync-hr", triggerHealthSyncHr);
}

async function triggerHealthSyncHr({ env, user, targetUserId }: RouteContext): Promise<Response> {
  if (!canAccessPersonalHealth(user, targetUserId)) {
    return errorJson("forbidden", 403, { message: "仅管理员本人视角可触发个人生理数据同步" });
  }
  if (!isGHealthConfigured(env)) {
    return errorJson("g_health_not_configured", 503, { message: "健康数据服务未配置" });
  }

  const result = await triggerWorkoutHrSync(env);
  if (!result) {
    return errorJson("sync_failed", 502, { message: "g-health 同步触发失败" });
  }

  return json(result, 200, { "cache-control": "no-store" });
}

async function getHealthReadiness({ env, url, user, targetUserId }: RouteContext): Promise<Response> {
  if (!canAccessPersonalHealth(user, targetUserId) || !isGHealthConfigured(env)) {
    return json({ available: false }, 200, { "cache-control": "private, max-age=60" });
  }

  const explicitDate = url.searchParams.get("date")?.trim();
  if (explicitDate && !/^\d{4}-\d{2}-\d{2}$/.test(explicitDate)) {
    return errorJson("invalid_date", 400, { message: "date 须为 YYYY-MM-DD 格式" });
  }

  const targetDate = explicitDate || todayBjt();
  const baselineDays = parseIntSafe(url.searchParams.get("baselineDays"), 14, 3, 60);

  const report = await fetchDailyReadiness(env, { date: targetDate, baselineDays });
  if (!report) {
    return json({ available: false, reason: "upstream_unavailable" }, 200, { "cache-control": "no-store" });
  }

  if (!explicitDate && report.dataCompleteness === "missing") {
    const yesterday = dateOffsetBjt(-1);
    const yesterdayReport = await fetchDailyReadiness(env, { date: yesterday, baselineDays });
    if (yesterdayReport && yesterdayReport.dataCompleteness !== "missing") {
      return json(
        {
          available: true,
          is_fallback_yesterday: true,
          ...yesterdayReport,
          ...(report.syncHealth ? { syncHealth: report.syncHealth } : {}),
        },
        200,
        { "cache-control": report.syncHealth && !report.syncHealth.healthy ? "private, max-age=60" : "private, max-age=300" },
      );
    }
    if (report.syncHealth && !report.syncHealth.healthy) {
      return json(
        { available: true, is_fallback_yesterday: false, ...report },
        200,
        { "cache-control": "private, max-age=60" },
      );
    }
  }

  return json(
    { available: true, is_fallback_yesterday: false, ...report },
    200,
    { "cache-control": report.dataCompleteness === "missing" || (report.syncHealth && !report.syncHealth.healthy) ? "private, max-age=60" : "private, max-age=300" },
  );
}
