/**
 * D1 批量写入辅助：按分片大小调用 env.DB.batch()，保持结果数组与输入语句 1:1 顺序对应。
 */
import type { D1Database, D1PreparedStatement, D1Result } from "../env";

export async function batchChunked<T = Record<string, unknown>>(
  db: D1Database,
  stmts: D1PreparedStatement[],
  chunkSize = 100,
): Promise<D1Result<T>[]> {
  if (stmts.length === 0) return [];
  const results: D1Result<T>[] = [];
  for (let i = 0; i < stmts.length; i += chunkSize) {
    const chunk = stmts.slice(i, i + chunkSize);
    const res = await db.batch<T>(chunk);
    results.push(...res);
  }
  return results;
}
