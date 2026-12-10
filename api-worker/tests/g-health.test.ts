import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import type { D1Database, D1PreparedStatement, D1Result, Env, ExecutionContext, Fetcher } from "../src/env";
import { buildRouter } from "../src/index";
import { dateOffsetBjt, todayBjt } from "../src/lib/date";
import { clearAuthCache, type AuthUser } from "../src/lib/middleware";
import { buildSessionMuscles3D } from "../src/lib/muscle-3d";
import { generateSessionDebrief } from "../src/services/debrief";
import { addMinutesBjt, canAccessPersonalHealth, normalizeBjtTimestamp } from "../src/services/g-health";

const REPO_ROOT = resolve(__dirname, "../../..");
const SCHEMA_SQL = readFileSync(resolve(REPO_ROOT, "schema_v2.sql"), "utf8");
const MIGRATION_002_SQL = readFileSync(resolve(REPO_ROOT, "migrations/002_action_sets_indexes.sql"), "utf8");
const MIGRATION_003_SQL = readFileSync(resolve(REPO_ROOT, "migrations/003_perf_indexes_and_cache.sql"), "utf8");

function isReturningOrReadQuery(sql: string): boolean {
  const s = sql.trim();
  return /^(SELECT|WITH|PRAGMA|EXPLAIN)\b/i.test(s) || /\bRETURNING\b/i.test(s);
}

function createSqliteD1(): { rawDb: DatabaseSync; db: D1Database } {
  const rawDb = new DatabaseSync(":memory:");
  rawDb.exec("PRAGMA foreign_keys = ON;");
  rawDb.exec(SCHEMA_SQL);
  rawDb.exec(MIGRATION_002_SQL);
  rawDb.exec(MIGRATION_003_SQL);

  function makeStatement(sql: string, params: unknown[] = []): D1PreparedStatement & {
    _sql: string;
    _params: unknown[];
  } {
    const stmt: D1PreparedStatement & { _sql: string; _params: unknown[] } = {
      _sql: sql,
      _params: params,
      bind(...values: unknown[]) {
        return makeStatement(sql, values);
      },
      async first<T = Record<string, unknown>>(colName?: string): Promise<T | null> {
        const compiled = rawDb.prepare(sql);
        const row = compiled.get(...params) as Record<string, unknown> | undefined;
        if (!row) return null;
        if (colName) return (row[colName] as T) ?? null;
        return { ...row } as T;
      },
      async run<T = Record<string, unknown>>(): Promise<D1Result<T>> {
        const compiled = rawDb.prepare(sql);
        if (isReturningOrReadQuery(sql)) {
          const rows = compiled.all(...params).map((r) => ({ ...r })) as T[];
          return { results: rows, success: true, meta: { changes: rows.length } };
        }
        const info = compiled.run(...params);
        return {
          results: [],
          success: true,
          meta: {
            changes: Number(info.changes),
            last_row_id: Number(info.lastInsertRowid),
          },
        };
      },
      async all<T = Record<string, unknown>>(): Promise<D1Result<T>> {
        const compiled = rawDb.prepare(sql);
        const rows = compiled.all(...params).map((r) => ({ ...r })) as T[];
        return { results: rows, success: true, meta: {} };
      },
      async raw<T = unknown[]>(): Promise<T[]> {
        const compiled = rawDb.prepare(sql);
        const rows = compiled.all(...params);
        return rows.map((r) => Object.values(r)) as T[];
      },
    };
    return stmt;
  }

  const db: D1Database = {
    prepare(query: string) {
      return makeStatement(query);
    },
    async batch<T = Record<string, unknown>>(statements: D1PreparedStatement[]): Promise<D1Result<T>[]> {
      const results: D1Result<T>[] = [];
      for (const s of statements) {
        const internal = s as D1PreparedStatement & { _sql: string; _params: unknown[] };
        const compiled = rawDb.prepare(internal._sql);
        if (isReturningOrReadQuery(internal._sql)) {
          const rows = compiled.all(...internal._params).map((r) => ({ ...r })) as T[];
          results.push({ results: rows, success: true, meta: { changes: rows.length } });
        } else {
          const info = compiled.run(...internal._params);
          results.push({
            results: [],
            success: true,
            meta: {
              changes: Number(info.changes),
              last_row_id: Number(info.lastInsertRowid),
            },
          });
        }
      }
      return results;
    },
    async exec(query: string) {
      rawDb.exec(query);
      return { count: 1, duration: 0 };
    },
  };

  return { rawDb, db };
}

const fakeCtx: ExecutionContext = {
  waitUntil() {},
  passThroughOnException() {},
};

function makeWorkoutHrPayload(overrides: Record<string, unknown> = {}) {
  return {
    ok: true,
    window: {
      start: "2026-12-07 12:20:00",
      end: "2026-12-07 13:20:00",
      startTs: 1765081200,
      endTs: 1765084800,
      durationSec: 3600,
      resolution: "15s",
    },
    dataSource: "r2_raw",
    summary: {
      sampleCount: 120,
      avgBpm: 138.4,
      minBpm: 92,
      maxBpm: 172,
      p95Bpm: 164,
      coverageRatio: 0.98,
      maxHrRef: 190,
    },
    zones: [
      { zone: "Z1", label: "热身", minBpm: 95, maxBpm: 113, seconds: 600, pct: 16.7 },
      { zone: "Z2", label: "燃脂", minBpm: 114, maxBpm: 132, seconds: 1200, pct: 33.3 },
      { zone: "Z3", label: "有氧", minBpm: 133, maxBpm: 151, seconds: 1200, pct: 33.3 },
      { zone: "Z4", label: "乳酸阈", minBpm: 152, maxBpm: 170, seconds: 540, pct: 15.0 },
      { zone: "Z5", label: "无氧", minBpm: 171, maxBpm: 190, seconds: 60, pct: 1.7 },
    ],
    points: [
      { ts: "2026-12-07 12:20:00", tOffsetSec: 0, bpm: 98, min: 95, max: 102 },
      { ts: "2026-12-07 12:50:00", tOffsetSec: 1800, bpm: 152, min: 146, max: 160 },
      { ts: "2026-12-07 13:20:00", tOffsetSec: 3600, bpm: 124, min: 118, max: 130 },
    ],
    matchedExercises: [
      {
        exerciseId: "ex-1",
        exerciseType: "WEIGHTS",
        displayName: "力量训练",
        startTs: 1765081200,
        endTs: 1765084800,
        activeDurationSec: 3500,
        caloriesKcal: 420,
        avgHrBpm: 138,
        azm: 44,
      },
    ],
    ...overrides,
  };
}

function makeReadinessPayload(date: string, completeness: "complete" | "partial" | "missing" = "complete") {
  return {
    ok: true,
    date,
    baselineDays: 14,
    dataCompleteness: completeness,
    metrics: {
      restingHr: completeness === "missing" ? null : 54,
      rhrMethod: "sleep_resting",
      hrvRmssdMs: completeness === "missing" ? null : 62.5,
      hrvDeepRmssdMs: completeness === "missing" ? null : 68,
      spo2Avg: completeness === "missing" ? null : 97.4,
      respiratoryRate: completeness === "missing" ? null : 14.2,
      sleepTempDeltaC: completeness === "missing" ? null : 0.12,
      stepsTotal: completeness === "missing" ? null : 8420,
      activeKcal: completeness === "missing" ? null : 510,
      totalKcal: completeness === "missing" ? null : 2380,
      sleep: {
        totalMin: completeness === "missing" ? null : 448,
        deepMin: completeness === "missing" ? null : 88,
        lightMin: completeness === "missing" ? null : 246,
        remMin: completeness === "missing" ? null : 92,
        awakeMin: completeness === "missing" ? null : 22,
        efficiencyPct: completeness === "missing" ? null : 95,
      },
    },
    baseline: {
      sampleDays: { restingHr: 14, hrv: 14, sleep: 14, spo2: 14 },
      avgRestingHr: 55.2,
      avgHrvRmssdMs: 58.0,
      avgSleepTotalMin: 430,
      avgSpo2: 97.1,
    },
    deltas: {
      restingHrDelta: completeness === "missing" ? null : -1.2,
      hrvDeltaMs: completeness === "missing" ? null : 4.5,
      hrvDeltaPct: completeness === "missing" ? null : 7.8,
      sleepDeltaMin: completeness === "missing" ? null : 18,
    },
  };
}

function seedUsersAndSessions(rawDb: DatabaseSync) {
  const futureExp = new Date(Date.now() + 86400_000 * 10).toISOString().slice(0, 19).replace("T", " ");
  const adminToken = "sess_" + "a".repeat(64);
  const userToken = "sess_" + "b".repeat(64);

  rawDb.prepare(
    "INSERT INTO users (id, email, display_name, password_hash, password_salt, role) VALUES (?, ?, ?, 'h', 's', 'admin')",
  ).run("u_admin", "admin@example.com", "Admin Owner");
  rawDb.prepare(
    "INSERT INTO users (id, email, display_name, password_hash, password_salt, role) VALUES (?, ?, ?, 'h', 's', 'user')",
  ).run("u_other", "other@example.com", "Other User");

  rawDb.prepare("INSERT INTO auth_sessions (token, user_id, expires_at) VALUES (?, ?, ?)").run(
    adminToken,
    "u_admin",
    futureExp,
  );
  rawDb.prepare("INSERT INTO auth_sessions (token, user_id, expires_at) VALUES (?, ?, ?)").run(
    userToken,
    "u_other",
    futureExp,
  );

  // Admin session with explicit end_time
  rawDb.prepare(
    `INSERT INTO sessions (training_id, user_id, start_time, end_time, date, month, training_type, training_type_label, class_name, has_detail)
     VALUES (?, ?, ?, ?, ?, '2026-12', 3, '私教', '下肢力量', 1)`,
  ).run(101, "u_admin", "2026-12-07 12:20:00", "2026-12-07 13:20:00", "2026-12-07");

  // Admin session without end_time and with HH:mm start_time
  rawDb.prepare(
    `INSERT INTO sessions (training_id, user_id, start_time, end_time, date, month, training_type, training_type_label, class_name, has_detail)
     VALUES (?, ?, ?, NULL, ?, '2026-12', 1, '团体课', 'PUMP', 0)`,
  ).run(102, "u_admin", "18:30", "2026-12-08");

  // Regular user session
  rawDb.prepare(
    `INSERT INTO sessions (training_id, user_id, start_time, end_time, date, month, training_type, training_type_label, class_name, has_detail)
     VALUES (?, ?, ?, ?, ?, '2026-12', 3, '自训', '推胸日', 1)`,
  ).run(201, "u_other", "2026-12-08 10:00:00", "2026-12-08 11:00:00", "2026-12-08");

  // Seed exercise & sets for session 101 so debrief tests real exercise payload too
  rawDb.prepare(
    `INSERT INTO exercises (motion_id, name, image, unit, primary_muscles, secondary_muscles, equipment, movement_pattern, category, difficulty, unilateral, total_occurrences)
     VALUES (101, '杠铃深蹲', 'https://img.example.com/101', 'TIMES', '["股四头肌","臀大肌"]', '["竖脊肌"]', '["杠铃"]', 'squat', 'strength', 4, 0, 10)`,
  ).run();
  const modId = Number(
    rawDb.prepare("INSERT INTO modules (user_id, training_id, data_order, module_name) VALUES ('u_admin', 101, 0, '主练')").run()
      .lastInsertRowid,
  );
  const lgId = Number(
    rawDb.prepare("INSERT INTO load_groups (user_id, training_id, module_id, data_order, group_name) VALUES ('u_admin', 101, ?, 0, '抗阻')").run(modId)
      .lastInsertRowid,
  );
  const amId = Number(
    rawDb.prepare(
      "INSERT INTO action_motions (user_id, training_id, module_id, load_group_id, data_order, motion_id, date) VALUES ('u_admin', 101, ?, ?, 0, 101, '2026-12-07')",
    ).run(modId, lgId).lastInsertRowid,
  );
  rawDb.prepare(
    "INSERT INTO action_sets (user_id, action_motion_id, motion_id, data_order, required, alternate, rm_kg, times, second, set_type, rir, date) VALUES ('u_admin', ?, 101, 0, 1, 0, 100, 5, 0, 'working', 2, '2026-12-07')",
  ).run(amId);

  return { adminToken, userToken };
}

test("canAccessPersonalHealth strictly allows only admin viewing self", () => {
  const admin: AuthUser = { id: "u_admin", email: "a@x.com", display_name: "Admin", role: "admin", smc_user_id: null };
  const regular: AuthUser = { id: "u_user", email: "u@x.com", display_name: "User", role: "user", smc_user_id: null };

  assert.equal(canAccessPersonalHealth(admin, "u_admin"), true);
  assert.equal(canAccessPersonalHealth(admin, "u_other"), false);
  assert.equal(canAccessPersonalHealth(regular, "u_user"), false);
  assert.equal(canAccessPersonalHealth(null, "u_admin"), false);
  assert.equal(canAccessPersonalHealth(admin, null), false);
});

test("addMinutesBjt and normalizeBjtTimestamp handle naive BJT, HH:mm, midnight rollover, ISO, and invalid inputs", () => {
  assert.equal(addMinutesBjt("2026-12-07 12:20:00", 60), "2026-12-07 13:20:00");
  assert.equal(addMinutesBjt("2026-12-07 23:30:00", 60), "2026-12-08 00:30:00");
  assert.equal(addMinutesBjt("2026-12-07T12:20:00Z", 30), "2026-12-07T12:50:00.000Z");
  assert.equal(addMinutesBjt("", 60), null);
  assert.equal(addMinutesBjt("invalid-time", 60), null);

  assert.equal(normalizeBjtTimestamp("2026-12-07", "12:20"), "2026-12-07 12:20:00");
  assert.equal(normalizeBjtTimestamp("2026-12-07", "12:20:45"), "2026-12-07 12:20:45");
  assert.equal(normalizeBjtTimestamp("2026-12-07", "2026-12-07 12:20:00"), "2026-12-07 12:20:00");
  assert.equal(normalizeBjtTimestamp("2026-12-07", ""), "");
});

test("GET /api/sessions/:id/heart-rate enforces admin-self access, handles estimated end_time, validates params, and degrades upstream errors", async () => {
  clearAuthCache();
  const { rawDb, db } = createSqliteD1();
  const { adminToken, userToken } = seedUsersAndSessions(rawDb);
  const router = buildRouter();

  const calls: Array<{ url: string; apiKey: string | null }> = [];
  let forceUpstream500 = false;

  const mockFetcher: Fetcher = {
    async fetch(input, init) {
      const reqUrl = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      const headers = new Headers(init?.headers || (input instanceof Request ? input.headers : undefined));
      calls.push({ url: reqUrl, apiKey: headers.get("X-API-Key") });
      if (forceUpstream500) {
        return new Response("upstream error", { status: 500 });
      }
      const parsed = new URL(reqUrl);
      return new Response(
        JSON.stringify(
          makeWorkoutHrPayload({
            window: {
              start: parsed.searchParams.get("start"),
              end: parsed.searchParams.get("end"),
              startTs: 1,
              endTs: 2,
              durationSec: 3600,
              resolution: parsed.searchParams.get("resolution"),
            },
          }),
        ),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    },
  };

  const env: Env = {
    DB: db,
    AI: { run: async () => ({}) },
    SMC_TOKEN_KEY: "",
    ADMIN_EMAIL: "admin@example.com",
    G_HEALTH: mockFetcher,
    G_HEALTH_API_KEY: "ghk_test_key",
  };

  // 1. Admin self with explicit end_time
  const r1 = await router.handle(
    new Request("https://api.example.com/api/sessions/101/heart-rate", {
      headers: { Authorization: `Bearer ${adminToken}` },
    }),
    env,
    fakeCtx,
  );
  assert.equal(r1.status, 200);
  const b1 = await r1.json() as any;
  assert.equal(b1.available, true);
  assert.equal(b1.window_estimated, false);
  assert.equal(b1.summary.avgBpm, 138.4);
  assert.equal(b1.zones.length, 5);
  assert.equal(b1.points.length, 3);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].apiKey, "ghk_test_key");

  // 2. Admin self with null end_time and HH:mm start_time -> +60m window & window_estimated: true
  const r2 = await router.handle(
    new Request("https://api.example.com/api/sessions/102/heart-rate?resolution=60s", {
      headers: { Authorization: `Bearer ${adminToken}` },
    }),
    env,
    fakeCtx,
  );
  assert.equal(r2.status, 200);
  const b2 = await r2.json() as any;
  assert.equal(b2.available, true);
  assert.equal(b2.window_estimated, true);
  const u2 = new URL(calls[1].url);
  assert.equal(u2.searchParams.get("start"), "2026-12-08 18:30:00");
  assert.equal(u2.searchParams.get("end"), "2026-12-08 19:30:00");
  assert.equal(u2.searchParams.get("resolution"), "60s");

  // 3. Invalid resolution
  const rBad = await router.handle(
    new Request("https://api.example.com/api/sessions/101/heart-rate?resolution=999s", {
      headers: { Authorization: `Bearer ${adminToken}` },
    }),
    env,
    fakeCtx,
  );
  assert.equal(rBad.status, 400);
  assert.equal((await rBad.json() as any).error, "invalid_resolution");

  // 4. Non-admin user & admin ?as_user=u_other -> available: false with 0 upstream calls
  const countBefore = calls.length;
  const rUser = await router.handle(
    new Request("https://api.example.com/api/sessions/201/heart-rate", {
      headers: { Authorization: `Bearer ${userToken}` },
    }),
    env,
    fakeCtx,
  );
  assert.equal(rUser.status, 200);
  assert.deepEqual(await rUser.json(), { available: false });

  const rAsUser = await router.handle(
    new Request("https://api.example.com/api/sessions/201/heart-rate?as_user=u_other", {
      headers: { Authorization: `Bearer ${adminToken}` },
    }),
    env,
    fakeCtx,
  );
  assert.equal(rAsUser.status, 200);
  assert.deepEqual(await rAsUser.json(), { available: false });
  assert.equal(calls.length, countBefore);

  // 5. Upstream 500 degrades gracefully
  forceUpstream500 = true;
  const rErr = await router.handle(
    new Request("https://api.example.com/api/sessions/101/heart-rate", {
      headers: { Authorization: `Bearer ${adminToken}` },
    }),
    env,
    fakeCtx,
  );
  assert.equal(rErr.status, 200);
  assert.deepEqual(await rErr.json(), { available: false, reason: "upstream_unavailable" });
});

test("GET /api/health/readiness handles explicit date, today->yesterday fallback, validation, privacy, and upstream errors", async () => {
  clearAuthCache();
  const { rawDb, db } = createSqliteD1();
  const { adminToken, userToken } = seedUsersAndSessions(rawDb);
  const router = buildRouter();

  const calls: string[] = [];
  let mode: "complete" | "missing_today" | "error" = "complete";

  const mockFetcher: Fetcher = {
    async fetch(input) {
      const reqUrl = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      calls.push(reqUrl);
      if (mode === "error") {
        return new Response("error", { status: 502 });
      }
      const parsed = new URL(reqUrl);
      const qDate = parsed.searchParams.get("date") || todayBjt();
      if (mode === "missing_today" && qDate === todayBjt()) {
        return new Response(JSON.stringify(makeReadinessPayload(qDate, "missing")), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      }
      return new Response(JSON.stringify(makeReadinessPayload(qDate, "complete")), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    },
  };

  const env: Env = {
    DB: db,
    AI: { run: async () => ({}) },
    SMC_TOKEN_KEY: "",
    ADMIN_EMAIL: "admin@example.com",
    G_HEALTH: mockFetcher,
    G_HEALTH_API_KEY: "ghk_test_key",
  };

  // 1. Explicit date for admin self
  const r1 = await router.handle(
    new Request("https://api.example.com/api/health/readiness?date=2026-12-09", {
      headers: { Authorization: `Bearer ${adminToken}` },
    }),
    env,
    fakeCtx,
  );
  assert.equal(r1.status, 200);
  const b1 = await r1.json() as any;
  assert.equal(b1.available, true);
  assert.equal(b1.is_fallback_yesterday, false);
  assert.equal(b1.date, "2026-12-09");
  assert.equal(b1.metrics.restingHr, 54);
  assert.equal(b1.deltas.hrvDeltaPct, 7.8);

  // 2. Missing today falls back to yesterday when ?date= is omitted
  mode = "missing_today";
  const beforeFallbackCalls = calls.length;
  const r2 = await router.handle(
    new Request("https://api.example.com/api/health/readiness", {
      headers: { Authorization: `Bearer ${adminToken}` },
    }),
    env,
    fakeCtx,
  );
  assert.equal(r2.status, 200);
  const b2 = await r2.json() as any;
  assert.equal(b2.available, true);
  assert.equal(b2.is_fallback_yesterday, true);
  assert.equal(b2.date, dateOffsetBjt(-1));
  assert.equal(calls.length, beforeFallbackCalls + 2);

  // 3. Invalid date
  const rBad = await router.handle(
    new Request("https://api.example.com/api/health/readiness?date=2026-99", {
      headers: { Authorization: `Bearer ${adminToken}` },
    }),
    env,
    fakeCtx,
  );
  assert.equal(rBad.status, 400);
  assert.equal((await rBad.json() as any).error, "invalid_date");

  // 4. Non-admin & admin ?as_user=u_other -> 0 upstream calls
  const countBefore = calls.length;
  const rUser = await router.handle(
    new Request("https://api.example.com/api/health/readiness", {
      headers: { Authorization: `Bearer ${userToken}` },
    }),
    env,
    fakeCtx,
  );
  assert.equal(rUser.status, 200);
  assert.deepEqual(await rUser.json(), { available: false });

  const rAsUser = await router.handle(
    new Request("https://api.example.com/api/health/readiness?as_user=u_other", {
      headers: { Authorization: `Bearer ${adminToken}` },
    }),
    env,
    fakeCtx,
  );
  assert.equal(rAsUser.status, 200);
  assert.deepEqual(await rAsUser.json(), { available: false });
  assert.equal(calls.length, countBefore);

  // 5. Upstream failure degrades cleanly
  mode = "error";
  const rErr = await router.handle(
    new Request("https://api.example.com/api/health/readiness", {
      headers: { Authorization: `Bearer ${adminToken}` },
    }),
    env,
    fakeCtx,
  );
  assert.equal(rErr.status, 200);
  assert.deepEqual(await rErr.json(), { available: false, reason: "upstream_unavailable" });
});

test("generateSessionDebrief injects Fitbit HR into export_prompt, Qwen3 prompt, and result only when eligible and configured", async () => {
  const { rawDb, db } = createSqliteD1();
  seedUsersAndSessions(rawDb);

  const gHealthCalls: string[] = [];
  const aiUserPrompts: string[] = [];

  const mockFetcher: Fetcher = {
    async fetch(input) {
      const reqUrl = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      gHealthCalls.push(reqUrl);
      return new Response(JSON.stringify(makeWorkoutHrPayload()), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    },
  };

  const mockAi = {
    async run(_model: string, input: { messages?: Array<{ role: string; content: string }> }) {
      const userMsg = input.messages?.find((m) => m.role === "user")?.content || "";
      aiUserPrompts.push(userMsg);
      return { response: "1) 训练强度适中。2) 肌群均衡。3) 注意睡眠恢复。" };
    },
  };

  const configuredEnv: Env = {
    DB: db,
    AI: mockAi,
    SMC_TOKEN_KEY: "",
    ADMIN_EMAIL: "admin@example.com",
    G_HEALTH: mockFetcher,
    G_HEALTH_API_KEY: "ghk_test_key",
  };

  // 1. Eligible + configured -> HR summary injected
  const respWithHr = await generateSessionDebrief(configuredEnv, "u_admin", 101, { canUseHealth: true });
  assert.equal(respWithHr.status, 200);
  const bodyWithHr = await respWithHr.json() as any;
  assert.equal(gHealthCalls.length, 1);
  assert.equal(new URL(gHealthCalls[0]).searchParams.get("resolution"), "60s");
  assert.ok(bodyWithHr.heart_rate);
  assert.equal(bodyWithHr.heart_rate.avg_bpm, 138.4);
  assert.equal(bodyWithHr.heart_rate.max_bpm, 172);
  assert.equal(bodyWithHr.heart_rate.matched_calories_kcal, 420);
  assert.match(bodyWithHr.export_prompt, /心率负荷（Fitbit Air）/);
  assert.match(aiUserPrompts[0], /心率\(Fitbit\):均值138\.4bpm/);

  // 2. canUseHealth: false -> 0 g-health calls, no HR fields or lines
  const respNoPerm = await generateSessionDebrief(configuredEnv, "u_admin", 101, { canUseHealth: false });
  assert.equal(respNoPerm.status, 200);
  const bodyNoPerm = await respNoPerm.json() as any;
  assert.equal(gHealthCalls.length, 1);
  assert.equal(bodyNoPerm.heart_rate, undefined);
  assert.doesNotMatch(bodyNoPerm.export_prompt, /心率负荷（Fitbit Air）/);
  assert.doesNotMatch(aiUserPrompts[1], /心率\(Fitbit\)/);

  // 3. Unconfigured G_HEALTH even with canUseHealth: true -> skips gracefully
  const unconfiguredEnv: Env = {
    DB: db,
    AI: mockAi,
    SMC_TOKEN_KEY: "",
    ADMIN_EMAIL: "admin@example.com",
  };
  const respUnconf = await generateSessionDebrief(unconfiguredEnv, "u_admin", 101, { canUseHealth: true });
  assert.equal(respUnconf.status, 200);
  const bodyUnconf = await respUnconf.json() as any;
  assert.equal(bodyUnconf.heart_rate, undefined);
});

test("buildSessionMuscles3D separates primary vs secondary muscles and falls back cleanly for body_load / plan_part", () => {
  // 1. Primary + secondary action mapping
  const m1 = buildSessionMuscles3D({
    date: "2026-12-07",
    actionRows: [
      {
        primary_muscles: '["胸大肌"]',
        secondary_muscles: '["肱三头肌","三角肌前束"]',
        motion_name: "杠铃卧推",
        working_sets: 4,
      },
    ],
    bodyLoadRows: [],
  });
  assert.equal(m1.pec_major_mid?.days_since, 0);
  assert.equal(m1.pec_major_upper?.days_since, 0);
  assert.equal(m1.pec_major_mid?.volume_7d, 8);
  assert.equal(m1.triceps_lateral_head?.days_since, 2);
  assert.equal(m1.deltoid_anterior?.days_since, 2);
  assert.deepEqual(m1.pec_major_mid?.recent_exercises, ["杠铃卧推"]);

  // 2. Group class body_load fallback
  const m2 = buildSessionMuscles3D({
    date: "2026-12-08",
    actionRows: [],
    bodyLoadRows: [
      { body_part: "臀部", level: "high" },
      { body_part: "核心", level: "mid" },
    ],
  });
  assert.equal(m2.gluteus_maximus?.days_since, 0);
  assert.equal(m2.rectus_abdominis_upper?.days_since, 2);

  // 3. plan_part fallback when both actions and body_load are empty
  const m3 = buildSessionMuscles3D({
    date: "2026-12-08",
    actionRows: [],
    bodyLoadRows: [],
    planPart: "背、手臂",
  });
  assert.equal(m3.latissimus_dorsi?.days_since, 0);
  assert.equal(m3.biceps_long_head?.days_since, 0);
});

test("GET /api/sessions/:id returns single-session muscles_3d for both detailed workouts and group classes", async () => {
  clearAuthCache();
  const { rawDb, db } = createSqliteD1();
  const { adminToken } = seedUsersAndSessions(rawDb);
  rawDb.prepare("INSERT INTO session_body_load (user_id, training_id, body_part, level) VALUES ('u_admin', 102, '大腿', 'high')").run();
  rawDb.prepare("UPDATE sessions SET plan_part='腿部' WHERE user_id='u_admin' AND training_id=102").run();

  const router = buildRouter();
  const env: Env = {
    DB: db,
    AI: { run: async () => ({}) },
    SMC_TOKEN_KEY: "",
    ADMIN_EMAIL: "admin@example.com",
  };

  // Detailed session 101 (Squat -> primary quads & glutes, secondary erector spinae)
  const r1 = await router.handle(
    new Request("https://api.example.com/api/sessions/101", {
      headers: { Authorization: `Bearer ${adminToken}` },
    }),
    env,
    fakeCtx,
  );
  assert.equal(r1.status, 200);
  const b1 = await r1.json() as any;
  assert.ok(b1.muscles_3d);
  assert.equal(b1.muscles_3d.rectus_femoris?.days_since, 0);
  assert.equal(b1.muscles_3d.gluteus_maximus?.days_since, 0);
  assert.equal(b1.muscles_3d.erector_spinae_lower?.days_since, 2);

  // Group class 102 (no actions, falls back to body_load / plan_part)
  const r2 = await router.handle(
    new Request("https://api.example.com/api/sessions/102", {
      headers: { Authorization: `Bearer ${adminToken}` },
    }),
    env,
    fakeCtx,
  );
  assert.equal(r2.status, 200);
  const b2 = await r2.json() as any;
  assert.ok(b2.muscles_3d);
  assert.equal(b2.muscles_3d.rectus_femoris?.days_since, 0);
});
