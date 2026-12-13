import { api, getAsUser } from "./api";

interface CacheEntry {
  data: unknown;
  ts: number;
}

const cacheMap = new Map<string, CacheEntry>();
const inflightMap = new Map<string, Promise<unknown>>();
let cacheEpoch = 0;

function makeKey(path: string): string {
  const scope = getAsUser() || "self";
  return `${scope}:${path}`;
}

export function getCached<T>(path: string, maxAgeMs?: number): T | null {
  const entry = cacheMap.get(makeKey(path));
  if (!entry) return null;
  if (maxAgeMs !== undefined && Date.now() - entry.ts > maxAgeMs) return null;
  return entry.data as T;
}

export function isCacheFresh(path: string, ttlMs: number): boolean {
  const entry = cacheMap.get(makeKey(path));
  if (!entry) return false;
  return Date.now() - entry.ts <= ttlMs;
}

export function cachedApi<T>(
  path: string,
  opts: { ttlMs?: number; force?: boolean; shouldCache?: (data: T) => boolean } = {},
): Promise<T> {
  const ttlMs = opts.ttlMs ?? 60_000;
  const key = makeKey(path);

  if (!opts.force) {
    const entry = cacheMap.get(key);
    if (entry && Date.now() - entry.ts <= ttlMs) {
      return Promise.resolve(entry.data as T);
    }
  }

  const inflight = inflightMap.get(key);
  if (inflight) {
    return inflight as Promise<T>;
  }

  const epochAtStart = cacheEpoch;
  const req = api<T>(path)
    .then((data) => {
      if (epochAtStart === cacheEpoch && (!opts.shouldCache || opts.shouldCache(data))) {
        cacheMap.set(key, { data, ts: Date.now() });
      }
      return data;
    })
    .finally(() => {
      if (inflightMap.get(key) === req) {
        inflightMap.delete(key);
      }
    });

  inflightMap.set(key, req);
  return req;
}

export function invalidateCache(prefix?: string): void {
  if (!prefix) {
    cacheEpoch++;
    cacheMap.clear();
    inflightMap.clear();
    return;
  }
  for (const key of Array.from(cacheMap.keys())) {
    const pathPart = key.slice(key.indexOf(":") + 1);
    if (pathPart.startsWith(prefix)) {
      cacheMap.delete(key);
    }
  }
  for (const key of Array.from(inflightMap.keys())) {
    const pathPart = key.slice(key.indexOf(":") + 1);
    if (pathPart.startsWith(prefix)) {
      inflightMap.delete(key);
    }
  }
}
