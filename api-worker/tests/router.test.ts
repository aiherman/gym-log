import assert from "node:assert/strict";
import test from "node:test";
import type { Env, ExecutionContext } from "../src/env";
import { json } from "../src/lib/http";
import { Router } from "../src/lib/router";

function createFakeEnv(sessionRow: Record<string, unknown> | null = null): Env {
  const stmt = {
    bind: () => stmt,
    first: async <T>() => sessionRow as T | null,
    run: async () => ({ results: [], success: true, meta: { changes: 0 } }),
    all: async () => ({ results: [], success: true, meta: {} }),
    raw: async () => [],
  };
  return {
    SMC_TOKEN_KEY: "",
    ADMIN_EMAIL: "admin@example.com",
    AI: { run: async () => ({}) },
    DB: {
      prepare: () => stmt,
      batch: async () => [],
      exec: async () => ({ count: 0, duration: 0 }),
    },
  };
}

const fakeCtx: ExecutionContext = {
  waitUntil: () => {},
  passThroughOnException: () => {},
};

test("Router handles OPTIONS preflight, static routes, regex params including negative IDs, and 404", async () => {
  const router = new Router();
  router.get("/healthz", () => json({ ok: true }), "none");
  router.get(/^\/api\/sessions\/(-?\d+)$/, ({ params }) => json({ tid: Number(params[0]) }), "none");

  const env = createFakeEnv();

  const optResp = await router.handle(new Request("https://api.example.com/healthz", { method: "OPTIONS" }), env, fakeCtx);
  assert.equal(optResp.status, 204);
  assert.equal(optResp.headers.get("access-control-allow-origin"), "*");

  const healthResp = await router.handle(new Request("https://api.example.com/healthz"), env, fakeCtx);
  assert.equal(healthResp.status, 200);
  assert.deepEqual(await healthResp.json(), { ok: true });

  const negResp = await router.handle(new Request("https://api.example.com/api/sessions/-12"), env, fakeCtx);
  assert.equal(negResp.status, 200);
  assert.deepEqual(await negResp.json(), { tid: -12 });

  const missResp = await router.handle(new Request("https://api.example.com/api/unknown"), env, fakeCtx);
  assert.equal(missResp.status, 404);
  assert.deepEqual(await missResp.json(), { error: "not_found", path: "/api/unknown" });
});

test("Router enforces user and admin authentication and sanitizes 500 errors", async () => {
  const router = new Router();
  router.get("/api/private", ({ targetUserId }) => json({ uid: targetUserId }), "user");
  router.get("/api/admin/only", () => json({ admin: true }), "admin");
  router.get("/api/boom", () => { throw new Error("sensitive SQL failure"); }, "none");

  const token = "sess_" + "a".repeat(64);
  const futureExp = new Date(Date.now() + 86400_000).toISOString().slice(0, 19).replace("T", " ");

  const unauthResp = await router.handle(new Request("https://api.example.com/api/private"), createFakeEnv(null), fakeCtx);
  assert.equal(unauthResp.status, 401);

  const userEnv = createFakeEnv({
    id: "u1",
    email: "u1@example.com",
    display_name: "U1",
    role: "user",
    smc_user_id: null,
    expires_at: futureExp,
  });

  const privResp = await router.handle(
    new Request("https://api.example.com/api/private?as_user=u2", {
      headers: { Authorization: `Bearer ${token}` },
    }),
    userEnv,
    fakeCtx,
  );
  assert.equal(privResp.status, 200);
  assert.deepEqual(await privResp.json(), { uid: "u1" }); // non-admin cannot spoof as_user

  const adminDenyResp = await router.handle(
    new Request("https://api.example.com/api/admin/only", {
      headers: { Authorization: `Bearer ${token}` },
    }),
    userEnv,
    fakeCtx,
  );
  assert.equal(adminDenyResp.status, 403);

  const adminEnv = createFakeEnv({
    id: "admin1",
    email: "admin@example.com",
    display_name: "Admin",
    role: "admin",
    smc_user_id: null,
    expires_at: futureExp,
  });
  const asUserResp = await router.handle(
    new Request("https://api.example.com/api/private?as_user=u2", {
      headers: { Authorization: `Bearer ${token}` },
    }),
    adminEnv,
    fakeCtx,
  );
  assert.deepEqual(await asUserResp.json(), { uid: "u2" });

  // Capture structured error log without leaking internal details in response
  const origErr = console.error;
  console.error = () => {};
  try {
    const boomResp = await router.handle(new Request("https://api.example.com/api/boom"), userEnv, fakeCtx);
    assert.equal(boomResp.status, 500);
    const body = (await boomResp.json()) as { error: string; message: string };
    assert.equal(body.error, "server_error");
    assert.ok(!body.message.includes("sensitive SQL failure"));

    router.get("/api/d1-limit", () => {
      throw new Error("D1_ERROR: exceeded D1's free tier daily row read limit [code: 7500]");
    }, "none");
    const quotaResp = await router.handle(new Request("https://api.example.com/api/d1-limit"), userEnv, fakeCtx);
    assert.equal(quotaResp.status, 503);
    const quotaBody = (await quotaResp.json()) as { error: string; message: string };
    assert.equal(quotaBody.error, "d1_quota_exceeded");
    assert.ok(quotaBody.message.includes("08:00"));
  } finally {
    console.error = origErr;
  }
});
