import type { CurrentUser, MeResponse } from "./types";

export type { CurrentUser, MeResponse };

function resolveDefaultApiBase(): string {
  const envBase = import.meta.env.VITE_API_BASE;
  if (envBase) return envBase;
  if (typeof window !== "undefined") {
    const host = window.location.hostname;
    if (host === "app.amxz.love" || host.endsWith(".amxz.love") || host.endsWith("gym-log-web.pages.dev")) {
      return "https://api.amxz.love";
    }
  }
  return "http://127.0.0.1:8787";
}

export const API_BASE = resolveDefaultApiBase().replace(/\/+$/, "");

const TOKEN_KEY = "gymlog_session";
const AS_USER_KEY = "gymlog_as_user";

export function getToken(): string | null {
  return localStorage.getItem(TOKEN_KEY);
}
export function setToken(t: string | null) {
  if (t) localStorage.setItem(TOKEN_KEY, t);
  else localStorage.removeItem(TOKEN_KEY);
}
export function getAsUser(): string | null {
  return localStorage.getItem(AS_USER_KEY);
}
export function setAsUser(id: string | null) {
  if (id) localStorage.setItem(AS_USER_KEY, id);
  else localStorage.removeItem(AS_USER_KEY);
}

export async function api<T = any>(path: string, opts: RequestInit = {}): Promise<T> {
  const headers: Record<string, string> = {
    ...(opts.body !== undefined ? { "content-type": "application/json" } : {}),
    ...(opts.headers as Record<string, string> | undefined),
  };
  const t = getToken();
  if (t) headers["authorization"] = `Bearer ${t}`;
  const asUser = getAsUser();
  const url = new URL(API_BASE + path);
  const isBiz = /^\/api\/(exercises|sessions|stats|muscles|equipment|ai\/plan|plans|plan\/|cc\/|self-training|profile|recovery|cycles|health)/.test(path);
  if (asUser && isBiz && !url.searchParams.has("as_user")) {
    url.searchParams.set("as_user", asUser);
  }
  const r = await fetch(url.toString(), { ...opts, headers });
  const text = await r.text();
  let data: any = null;
  try { data = text ? JSON.parse(text) : null; } catch {}
  if (!r.ok) {
    throw Object.assign(new Error(data?.message || data?.error || `HTTP ${r.status}`), { status: r.status, data });
  }
  return data as T;
}

export async function fetchMe(): Promise<MeResponse | null> {
  if (!getToken()) return null;
  try { return await api<MeResponse>("/api/auth/me"); }
  catch (e: any) { if (e.status === 401) setToken(null); return null; }
}
