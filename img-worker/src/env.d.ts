/**
 * Cloudflare Workers 类型声明（img-worker）。
 * 若本地安装 Wrangler，可用 `wrangler types` 同步。
 */

export interface ExecutionContext {
  waitUntil(promise: Promise<unknown>): void;
  passThroughOnException(): void;
}

export interface RequestInitCfProperties {
  cacheEverything?: boolean;
  cacheTtl?: number;
}

declare global {
  interface RequestInit {
    cf?: RequestInitCfProperties;
  }

  interface Cache {
    match(request: Request | string): Promise<Response | undefined>;
    put(request: Request | string, response: Response): Promise<void>;
    delete(request: Request | string): Promise<boolean>;
  }

  interface CacheStorage {
    default: Cache;
  }

  const caches: CacheStorage;
}

export {};
