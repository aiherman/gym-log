/**
 * 零依赖轻量 Router：统一 CORS 预检、鉴权中间件、as_user 解析、404 与结构化 500 错误处理
 */
import type { Env, ExecutionContext } from "../env";
import { corsPreflight, errorJson } from "./http";
import { authenticate, resolveTargetUserId, type AuthUser } from "./middleware";

export type AuthMode = "none" | "user" | "admin";

export interface RouteContext {
  request: Request;
  env: Env;
  ctx: ExecutionContext;
  url: URL;
  params: string[];
  user: AuthUser | null;
  targetUserId: string | null;
}

export type RouteHandler = (ctx: RouteContext) => Promise<Response> | Response;

interface RouteEntry {
  method: string;
  pattern: string | RegExp;
  auth: AuthMode;
  handler: RouteHandler;
}

export class Router {
  private readonly routes: RouteEntry[] = [];

  add(method: string, pattern: string | RegExp, handler: RouteHandler, auth: AuthMode = "user"): this {
    this.routes.push({ method: method.toUpperCase(), pattern, auth, handler });
    return this;
  }

  get(pattern: string | RegExp, handler: RouteHandler, auth: AuthMode = "user"): this {
    return this.add("GET", pattern, handler, auth);
  }

  post(pattern: string | RegExp, handler: RouteHandler, auth: AuthMode = "user"): this {
    return this.add("POST", pattern, handler, auth);
  }

  put(pattern: string | RegExp, handler: RouteHandler, auth: AuthMode = "user"): this {
    return this.add("PUT", pattern, handler, auth);
  }

  patch(pattern: string | RegExp, handler: RouteHandler, auth: AuthMode = "user"): this {
    return this.add("PATCH", pattern, handler, auth);
  }

  delete(pattern: string | RegExp, handler: RouteHandler, auth: AuthMode = "user"): this {
    return this.add("DELETE", pattern, handler, auth);
  }

  async handle(request: Request, env: Env, execCtx: ExecutionContext): Promise<Response> {
    if (request.method === "OPTIONS") {
      return corsPreflight();
    }

    const url = new URL(request.url);
    const pathname = url.pathname;
    const method = request.method.toUpperCase();

    try {
      for (const route of this.routes) {
        if (route.method !== method) continue;

        let params: string[] | null = null;
        if (typeof route.pattern === "string") {
          if (route.pattern === pathname) params = [];
        } else {
          const match = pathname.match(route.pattern);
          if (match) params = match.slice(1);
        }
        if (!params) continue;

        let user: AuthUser | null = null;
        let targetUserId: string | null = null;

        if (route.auth !== "none") {
          user = await authenticate(env, request);
          if (!user) return errorJson("not_authenticated", 401);
          if (route.auth === "admin" && user.role !== "admin") {
            return errorJson("forbidden", 403);
          }
          targetUserId = resolveTargetUserId(user, url);
          if (!targetUserId) return errorJson("not_authenticated", 401);
        }

        return await route.handler({
          request,
          env,
          ctx: execCtx,
          url,
          params,
          user,
          targetUserId,
        });
      }

      return errorJson("not_found", 404, { path: pathname });
    } catch (e: unknown) {
      const err = e instanceof Error ? e : new Error(String(e));
      console.error(JSON.stringify({
        level: "error",
        method,
        path: pathname,
        message: err.message,
        stack: err.stack,
      }));
      if (/exceeded D1.*limit|code:\s*7500|D1_ERROR.*7500/i.test(err.message)) {
        return errorJson("d1_quota_exceeded", 503, {
          message: "今日数据库免费读取额度已用完，将于北京时间 08:00 自动重置",
        });
      }
      return errorJson("server_error", 500, { message: "服务器内部错误，请稍后重试" });
    }
  }
}
