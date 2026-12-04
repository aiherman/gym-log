/**
 * gym-log-img — 图片边缘缓存代理
 */
import type { ExecutionContext } from "./env";

const ORIGIN_BASE = "https://img8.supermonkey.com.cn/smartapp/personal_motion/";
const CACHE_TTL = 60 * 60 * 24 * 30;
const CACHE_SWR = 60 * 60 * 24;
const MAX_IMAGE_BYTES = 15 * 1024 * 1024;

const KEY_RE = /^orp_[A-Za-z0-9_]{6,80}$/;
const UID_RE = /^\d{1,12}$/;

export default {
  async fetch(request: Request, _env: unknown, ctx: ExecutionContext): Promise<Response> {
    const url = new URL(request.url);

    if (request.method === "OPTIONS") return cors(new Response(null, { status: 204 }));
    if (url.pathname === "/" || url.pathname === "/healthz") {
      return cors(new Response("ok", { status: 200 }));
    }
    if (!url.pathname.startsWith("/img/")) {
      return cors(new Response("not found", { status: 404 }));
    }
    if (request.method !== "GET" && request.method !== "HEAD") {
      return cors(new Response("method not allowed", { status: 405 }));
    }

    const rest = url.pathname.slice(5);
    const parts = rest.split("/").filter(Boolean);
    let subpath: string;
    if (parts.length === 1 && KEY_RE.test(parts[0])) {
      subpath = parts[0];
    } else if (parts.length === 2 && UID_RE.test(parts[0]) && KEY_RE.test(parts[1])) {
      subpath = `${parts[0]}/${parts[1]}`;
    } else {
      return cors(new Response("invalid path", { status: 400 }));
    }

    const cacheKey = new Request(`${url.origin}/img/${subpath}`, { method: "GET" });
    const cache = caches.default;

    const cached = await cache.match(cacheKey);
    if (cached) {
      return cors(withHeader(cached, "x-edge-cache", "HIT"));
    }

    const originUrl = ORIGIN_BASE + subpath;
    let originResp: Response;
    try {
      originResp = await fetch(originUrl, {
        cf: { cacheEverything: true, cacheTtl: CACHE_TTL },
        headers: {
          "User-Agent":
            "Mozilla/5.0 (Macintosh; Intel Mac OS X 13_0) AppleWebKit/537.36 " +
            "(KHTML, like Gecko) Chrome/120.0 Safari/537.36",
          Accept: "image/webp,image/avif,image/*,*/*;q=0.8",
          Referer: "https://www.supermonkey.com.cn/",
        },
      });
    } catch (e: unknown) {
      console.error(JSON.stringify({
        level: "error",
        op: "img_origin_fetch",
        subpath,
        message: e instanceof Error ? e.message : String(e),
      }));
      return cors(new Response("upstream fetch failed", { status: 502, headers: { "x-edge-cache": "MISS-ORIGIN-ERR" } }));
    }

    if (!originResp.ok) {
      return cors(
        new Response(`origin ${originResp.status}`, {
          status: originResp.status === 404 ? 404 : 502,
          headers: { "x-edge-cache": "MISS-ORIGIN-FAIL" },
        }),
      );
    }

    const declaredLen = Number(originResp.headers.get("content-length") || "0");
    if (declaredLen > MAX_IMAGE_BYTES) {
      return cors(new Response("image too large", { status: 502, headers: { "x-edge-cache": "MISS-TOO-LARGE" } }));
    }

    const buf = await originResp.arrayBuffer();
    if (buf.byteLength > MAX_IMAGE_BYTES) {
      return cors(new Response("image too large", { status: 502, headers: { "x-edge-cache": "MISS-TOO-LARGE" } }));
    }

    const ctype =
      sniffImageType(buf) ||
      (originResp.headers.get("content-type") !== "application/octet-stream"
        ? originResp.headers.get("content-type") || "image/jpeg"
        : "image/jpeg");

    const headers = new Headers();
    headers.set("content-type", ctype);
    headers.set("content-length", String(buf.byteLength));
    headers.set(
      "cache-control",
      `public, max-age=${CACHE_TTL}, s-maxage=${CACHE_TTL}, stale-while-revalidate=${CACHE_SWR}, immutable`,
    );
    headers.set("x-edge-cache", "MISS");
    headers.set("x-origin-status", String(originResp.status));

    const response = new Response(buf, { status: 200, headers });
    ctx.waitUntil(cache.put(cacheKey, response.clone()));
    return cors(response);
  },
};

function withHeader(resp: Response, k: string, v: string): Response {
  const h = new Headers(resp.headers);
  h.set(k, v);
  return new Response(resp.body, { status: resp.status, headers: h });
}

function cors(resp: Response): Response {
  const h = new Headers(resp.headers);
  h.set("access-control-allow-origin", "*");
  h.set("access-control-allow-methods", "GET, HEAD, OPTIONS");
  h.set("access-control-max-age", "86400");
  return new Response(resp.body, { status: resp.status, headers: h });
}

function sniffImageType(buf: ArrayBuffer): string | null {
  const b = new Uint8Array(buf, 0, Math.min(16, buf.byteLength));
  if (b.length < 4) return null;
  if (b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return "image/jpeg";
  if (b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47) return "image/png";
  if (b[0] === 0x47 && b[1] === 0x49 && b[2] === 0x46 && b[3] === 0x38) return "image/gif";
  if (
    b[0] === 0x52 && b[1] === 0x49 && b[2] === 0x46 && b[3] === 0x46 &&
    b.length >= 12 && b[8] === 0x57 && b[9] === 0x45 && b[10] === 0x42 && b[11] === 0x50
  ) return "image/webp";
  if (b.length >= 12 && b[4] === 0x66 && b[5] === 0x74 && b[6] === 0x79 && b[7] === 0x70) {
    const brand = String.fromCharCode(b[8], b[9], b[10], b[11]);
    if (brand.startsWith("avif") || brand.startsWith("avis")) return "image/avif";
    if (brand.startsWith("heic") || brand.startsWith("heix") || brand.startsWith("mif1")) return "image/heic";
  }
  return null;
}
