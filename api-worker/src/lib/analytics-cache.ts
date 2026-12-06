/**
 * 用户维度统计与战况室快照缓存（D1 持久化 + 写时失效 + 跨日过期）
 */
import type { D1Database } from "../env";

interface CacheRow {
  payload_json: string;
  computed_date: string;
}

export async function getCachedAnalytics<T>(
  env: { DB: D1Database },
  userId: string,
  cacheKey: string,
  expectedDate: string,
): Promise<T | null> {
  try {
    const row = await env.DB.prepare(
      "SELECT payload_json, computed_date FROM user_analytics_cache WHERE user_id=? AND cache_key=?",
    ).bind(userId, cacheKey).first<CacheRow>();
    if (!row || row.computed_date !== expectedDate) return null;
    return JSON.parse(row.payload_json) as T;
  } catch {
    return null;
  }
}

export async function setCachedAnalytics(
  env: { DB: D1Database },
  userId: string,
  cacheKey: string,
  computedDate: string,
  payload: unknown,
): Promise<void> {
  try {
    await env.DB.prepare(
      `INSERT INTO user_analytics_cache (user_id, cache_key, payload_json, computed_date, updated_at)
       VALUES (?, ?, ?, ?, datetime('now'))
       ON CONFLICT(user_id, cache_key) DO UPDATE SET
         payload_json=excluded.payload_json,
         computed_date=excluded.computed_date,
         updated_at=datetime('now')`,
    ).bind(userId, cacheKey, JSON.stringify(payload), computedDate).run();
  } catch {
    // 兼容尚未执行迁移的环境，缓存写入失败不影响主链路
  }
}

export async function invalidateUserAnalyticsCache(
  env: { DB: D1Database },
  userId: string,
): Promise<void> {
  try {
    await env.DB.prepare("DELETE FROM user_analytics_cache WHERE user_id=?")
      .bind(userId).run();
  } catch {
    // ignore
  }
}

export async function invalidateAllAnalyticsCache(env: { DB: D1Database }): Promise<void> {
  try {
    await env.DB.prepare("DELETE FROM user_analytics_cache").run();
  } catch {
    // ignore
  }
}
