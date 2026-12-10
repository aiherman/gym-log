/**
 * Cloudflare Workers 运行时与绑定类型声明（权威来源）。
 * 注：若本地安装 Wrangler 后，可执行 `wrangler types` 保持与 wrangler.toml 同步。
 */

export interface D1Meta {
  changed_db?: boolean;
  changes?: number;
  duration?: number;
  last_row_id?: number;
  rows_read?: number;
  rows_written?: number;
}

export interface D1Result<T = Record<string, unknown>> {
  results: T[];
  success: boolean;
  meta: D1Meta;
}

export interface D1PreparedStatement {
  bind(...values: unknown[]): D1PreparedStatement;
  first<T = Record<string, unknown>>(colName?: string): Promise<T | null>;
  run<T = Record<string, unknown>>(): Promise<D1Result<T>>;
  all<T = Record<string, unknown>>(): Promise<D1Result<T>>;
  raw<T = unknown[]>(options?: { columnNames?: boolean }): Promise<T[]>;
}

export interface D1Database {
  prepare(query: string): D1PreparedStatement;
  batch<T = Record<string, unknown>>(statements: D1PreparedStatement[]): Promise<D1Result<T>[]>;
  exec(query: string): Promise<{ count: number; duration: number }>;
}

export interface Ai {
  run(model: string, inputs: Record<string, unknown>): Promise<unknown>;
}

export interface ExecutionContext {
  waitUntil(promise: Promise<unknown>): void;
  passThroughOnException(): void;
}

export interface ScheduledEvent {
  scheduledTime: number;
  cron: string;
  noRetry(): void;
}

export interface Fetcher {
  fetch(input: RequestInfo | URL, init?: RequestInit): Promise<Response>;
}

export interface ExportedHandler<E = unknown> {
  fetch?(request: Request, env: E, ctx: ExecutionContext): Promise<Response> | Response;
  scheduled?(event: ScheduledEvent, env: E, ctx: ExecutionContext): Promise<void> | void;
}

export interface Env {
  DB: D1Database;
  AI: Ai;
  SMC_TOKEN_KEY: string;
  ADMIN_EMAIL: string;
  IMG_PROXY_BASE?: string;
  G_HEALTH?: Fetcher;
  G_HEALTH_API_KEY?: string;
  G_HEALTH_BASE_URL?: string;
}
