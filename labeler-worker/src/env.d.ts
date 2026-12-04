/**
 * Cloudflare Workers 类型声明（labeler-worker）。
 * 若本地安装 Wrangler，可用 `wrangler types` 同步。
 */

export interface Ai {
  run(model: string, inputs: Record<string, unknown>): Promise<unknown>;
}

export interface ExecutionContext {
  waitUntil(promise: Promise<unknown>): void;
  passThroughOnException(): void;
}

export interface Env {
  AI: Ai;
  ADMIN_TOKEN: string;
}
