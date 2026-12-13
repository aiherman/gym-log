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

function bjtIsoToSec(dateStr: string, hms: string): number {
  const [y, m, d] = dateStr.split("-").map(Number);
  const [hh, mm, ss] = hms.split(":").map(Number);
  return Math.floor(Date.UTC(y, m - 1, d, hh, mm, ss) / 1000) - 8 * 3600;
}

test("GET /api/sessions/:id/heart-rate disables cache on empty HR and auto-calibrates missing end_time via matchedExercises", async () => {
  clearAuthCache();
  const { rawDb, db } = createSqliteD1();
  const { adminToken } = seedUsersAndSessions(rawDb);
  rawDb.prepare(
    `INSERT INTO sessions (training_id, user_id, date, month, start_time, end_time, class_name, trainer, training_type, training_type_label, order_type, has_detail)
     VALUES (201, 'u_admin', '2026-12-08', '2026-12', '19:00:00', NULL, '自主力量', NULL, 2, '自主训练', 4, 1)`,
  ).run();

  const router = buildRouter();
  const hrCalls: string[] = [];
  let mode: "empty" | "calibrate" = "empty";

  const mockFetcher: Fetcher = {
    async fetch(input) {
      const reqUrl = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      hrCalls.push(reqUrl);
      const u = new URL(reqUrl);
      const startParam = u.searchParams.get("start") || "";

      if (mode === "empty") {
        const emptyPayload = makeWorkoutHrPayload({
          dataSource: "none",
          summary: {
            sampleCount: 0,
            avgBpm: null,
            minBpm: null,
            maxBpm: null,
            p95Bpm: null,
            coverageRatio: 0,
            maxHrRef: 190,
          },
          zones: [],
          points: [],
          matchedExercises: [],
        });
        return new Response(JSON.stringify(emptyPayload), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      }

      const endParam = u.searchParams.get("end") || "2026-12-08 20:00:00";
      const winStartTs = bjtIsoToSec("2026-12-08", (startParam.split(" ")[1] || "19:00:00"));
      const winEndTs = bjtIsoToSec("2026-12-08", (endParam.split(" ")[1] || "20:00:00"));
      const calStartTs = bjtIsoToSec("2026-12-08", "19:12:00");
      const calEndTs = bjtIsoToSec("2026-12-08", "20:15:00");
      const payload = makeWorkoutHrPayload({
        window: {
          start: startParam,
          end: endParam,
          startTs: winStartTs,
          endTs: winEndTs,
          durationSec: winEndTs - winStartTs,
          resolution: "15s",
        },
        matchedExercises: [
          {
            exerciseId: "ex_cal_1",
            exerciseType: "WEIGHTLIFTING",
            displayName: "Weight training",
            startTs: calStartTs,
            endTs: calEndTs,
            activeDurationSec: calEndTs - calStartTs,
            caloriesKcal: 360,
            avgHrBpm: 136,
            azm: 32,
          },
        ],
      });
      return new Response(JSON.stringify(payload), {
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

  // 1. Empty HR -> Cache-Control: no-store
  const rEmpty = await router.handle(
    new Request("https://api.example.com/api/sessions/201/heart-rate", {
      headers: { Authorization: `Bearer ${adminToken}` },
    }),
    env,
    fakeCtx,
  );
  assert.equal(rEmpty.status, 200);
  assert.equal(rEmpty.headers.get("cache-control"), "no-store");
  const bEmpty = await rEmpty.json() as any;
  assert.equal(bEmpty.available, true);
  assert.equal(bEmpty.summary.sampleCount, 0);
  assert.equal(hrCalls.length, 1);

  // 2. Non-empty with overlapping shifted matchedExercises -> 2nd calibrated fetch + max-age=300
  mode = "calibrate";
  const rCal = await router.handle(
    new Request("https://api.example.com/api/sessions/201/heart-rate", {
      headers: { Authorization: `Bearer ${adminToken}` },
    }),
    env,
    fakeCtx,
  );
  assert.equal(rCal.status, 200);
  assert.equal(rCal.headers.get("cache-control"), "private, max-age=300");
  const bCal = await rCal.json() as any;
  assert.equal(hrCalls.length, 3);
  assert.equal(new URL(hrCalls[2]).searchParams.get("start"), "2026-12-08 19:12:00");
  assert.equal(new URL(hrCalls[2]).searchParams.get("end"), "2026-12-08 20:15:00");
  assert.equal(bCal.window_estimated, true);
  assert.equal(bCal.window_calibrated, true);
});

test("POST /api/health/sync-hr enforces admin privacy and forwards POST /v1/sync-hr", async () => {
  clearAuthCache();
  const { rawDb, db } = createSqliteD1();
  const { adminToken, userToken } = seedUsersAndSessions(rawDb);
  const router = buildRouter();

  const syncCalls: Array<{ url: string; method: string }> = [];
  const mockFetcher: Fetcher = {
    async fetch(input, init) {
      const reqUrl = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      syncCalls.push({ url: reqUrl, method: init?.method || "GET" });
      return new Response(
        JSON.stringify({ ok: true, skipped: false, syncedAt: "2026-12-13T00:00:00Z" }),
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

  // Non-admin rejected
  const rUser = await router.handle(
    new Request("https://api.example.com/api/health/sync-hr", {
      method: "POST",
      headers: { Authorization: `Bearer ${userToken}` },
    }),
    env,
    fakeCtx,
  );
  assert.equal(rUser.status, 403);
  assert.equal(syncCalls.length, 0);

  // Admin viewing as another user rejected
  const rAsUser = await router.handle(
    new Request("https://api.example.com/api/health/sync-hr?as_user=u_other", {
      method: "POST",
      headers: { Authorization: `Bearer ${adminToken}` },
    }),
    env,
    fakeCtx,
  );
  assert.equal(rAsUser.status, 403);
  assert.equal(syncCalls.length, 0);

  // Admin self succeeds
  const rAdmin = await router.handle(
    new Request("https://api.example.com/api/health/sync-hr", {
      method: "POST",
      headers: { Authorization: `Bearer ${adminToken}` },
    }),
    env,
    fakeCtx,
  );
  assert.equal(rAdmin.status, 200);
  assert.equal(rAdmin.headers.get("cache-control"), "no-store");
  assert.equal(syncCalls.length, 1);
  assert.equal(syncCalls[0].method, "POST");
  assert.ok(syncCalls[0].url.endsWith("/v1/sync-hr"));
});

test("GET /api/health/readiness preserves today's unhealthy syncHealth across fallback and complete-missing states", async () => {
  clearAuthCache();
  const { rawDb, db } = createSqliteD1();
  const { adminToken } = seedUsersAndSessions(rawDb);
  const router = buildRouter();

  let bothMissing = false;
  const mockFetcher: Fetcher = {
    async fetch(input) {
      const reqUrl = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      const qDate = new URL(reqUrl).searchParams.get("date") || todayBjt();
      const todayUnhealthy = {
        healthy: false,
        status: "stale" as const,
        lastSuccessAt: "2026-12-12T00:00:00Z",
        hoursSinceSuccess: 8.5,
        consecutiveErrors: 2,
        latestError: "oauth_invalid_grant",
        message: "最近连续 2 次同步失败，OAuth 可能过期",
      };

      if (qDate === todayBjt()) {
        return new Response(
          JSON.stringify({
            ...makeReadinessPayload(qDate, "missing"),
            syncHealth: todayUnhealthy,
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }

      if (bothMissing) {
        return new Response(JSON.stringify(makeReadinessPayload(qDate, "missing")), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      }

      return new Response(
        JSON.stringify({
          ...makeReadinessPayload(qDate, "complete"),
          readiness: {
            score: 84,
            status: "ready",
            label: "状态佳",
            summary: "HRV 与静息心率均优于基线",
            factors: [],
          },
          alerts: [{ level: "info", code: "ok", title: "恢复良好", detail: "指标稳定" }],
          syncHealth: { healthy: true, status: "ok", lastSuccessAt: null, hoursSinceSuccess: null, consecutiveErrors: 0, latestError: null, message: null },
        }),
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

  // Fallback to yesterday preserves today's unhealthy syncHealth & yesterday's unified score
  const rFallback = await router.handle(
    new Request("https://api.example.com/api/health/readiness", {
      headers: { Authorization: `Bearer ${adminToken}` },
    }),
    env,
    fakeCtx,
  );
  assert.equal(rFallback.status, 200);
  const bFallback = await rFallback.json() as any;
  assert.equal(bFallback.is_fallback_yesterday, true);
  assert.equal(bFallback.readiness.score, 84);
  assert.equal(bFallback.syncHealth.healthy, false);
  assert.equal(bFallback.syncHealth.status, "stale");

  // Both today and yesterday missing while today's syncHealth is unhealthy -> still returns warning + max-age=60
  bothMissing = true;
  const rWarn = await router.handle(
    new Request("https://api.example.com/api/health/readiness", {
      headers: { Authorization: `Bearer ${adminToken}` },
    }),
    env,
    fakeCtx,
  );
  assert.equal(rWarn.status, 200);
  assert.equal(rWarn.headers.get("cache-control"), "private, max-age=60");
  const bWarn = await rWarn.json() as any;
  assert.equal(bWarn.available, true);
  assert.equal(bWarn.syncHealth.healthy, false);
});

test("POST /api/ai/plan adapts volume and load when strained and respects multi-tenant isolation", async () => {
  clearAuthCache();
  const { rawDb, db } = createSqliteD1();
  const { adminToken, userToken } = seedUsersAndSessions(rawDb);

  // Seed a minimal exercise catalog for "胸"
  const catalog = [
    [9101, "平板杠铃卧推", "strength", '["胸大肌"]', '["自重"]'],
    [9102, "上斜俯卧撑", "strength", '["胸肌"]', '["自重"]'],
    [9103, "双杠臂屈伸", "hypertrophy", '["胸大肌"]', '["自重"]'],
    [9104, "窄距俯卧撑", "strength", '["胸大肌"]', '["自重"]'],
    [9105, "宽距俯卧撑", "hypertrophy", '["胸大肌"]', '["自重"]'],
    [9106, "菱形俯卧撑", "strength", '["胸肌"]', '["自重"]'],
    [9107, "前锯肌激活", "activation", '["胸大肌"]', '["自重"]'],
    [9108, "胸肌静力稳定", "stability", '["胸肌"]', '["自重"]'],
    [9109, "SMR 胸部放松", "recovery", '["胸大肌"]', '["自重"]'],
    [9110, "胸部动态伸展", "mobility", '["胸大肌"]', '["自重"]'],
    [9111, "胸大肌静态拉伸", "recovery", '["胸大肌"]', '["自重"]'],
  ] as const;
  for (const [mid, name, cat, prim, equip] of catalog) {
    rawDb.prepare(
      `INSERT OR IGNORE INTO exercises (motion_id, name, category, primary_muscles, secondary_muscles, equipment, movement_pattern, difficulty, unilateral, total_occurrences)
       VALUES (?, ?, ?, ?, '[]', ?, 'push', 2, 0, 5)`,
    ).run(mid, name, cat, prim, equip);
  }
  // Give non-bodyweight item 9112 a historical PR of 100kg for load scaling check
  rawDb.prepare(
    `INSERT OR IGNORE INTO exercises (motion_id, name, category, primary_muscles, secondary_muscles, equipment, movement_pattern, difficulty, unilateral, total_occurrences)
     VALUES (9112, '哑铃卧推', 'strength', '["胸大肌"]', '[]', '["哑铃"]', 'push', 2, 0, 8)`,
  ).run();
  const modId = Number(
    rawDb.prepare(
      `INSERT INTO modules (user_id, training_id, data_order, module_name) VALUES ('u_admin', 101, 9, '主要练习')`,
    ).run().lastInsertRowid,
  );
  const lgId = Number(
    rawDb.prepare(
      `INSERT INTO load_groups (user_id, training_id, module_id, data_order, group_name) VALUES ('u_admin', 101, ?, 0, '抗阻力')`,
    ).run(modId).lastInsertRowid,
  );
  const amId = Number(
    rawDb.prepare(
      `INSERT INTO action_motions (user_id, training_id, module_id, load_group_id, motion_id, data_order, date, max_rm_kg, max_reps)
       VALUES ('u_admin', 101, ?, ?, 9112, 0, '2026-11-01', 100, 8)`,
    ).run(modId, lgId).lastInsertRowid,
  );
  rawDb.prepare(
    `INSERT INTO action_sets (user_id, action_motion_id, motion_id, data_order, required, rm_kg, times, date)
     VALUES ('u_admin', ?, 9112, 0, 1, 100, 8, '2026-11-01')`,
  ).run(amId);

  const router = buildRouter();
  const healthCalls: string[] = [];
  const capturedUsers: any[] = [];
  const capturedSys: string[] = [];

  const mockFetcher: Fetcher = {
    async fetch(input) {
      const reqUrl = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      healthCalls.push(reqUrl);
      const qDate = new URL(reqUrl).searchParams.get("date") || todayBjt();
      return new Response(
        JSON.stringify({
          ...makeReadinessPayload(qDate, "complete"),
          metrics: { ...makeReadinessPayload(qDate, "complete").metrics, restingHr: 60, hrvRmssdMs: 42 },
          deltas: { restingHrDelta: 4.2, hrvDeltaMs: -14, hrvDeltaPct: -25, sleepDeltaMin: -70 },
          readiness: {
            score: 42,
            status: "strained",
            label: "恢复承压",
            summary: "HRV 显著低于基线且 RHR 偏高",
            factors: [],
          },
          alerts: [{ level: "warn", code: "hrv_drop", title: "HRV 下降", detail: "-25%" }],
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    },
  };

  const mockAi = {
    async run(_model: string, input: { messages?: Array<{ role: string; content: string }> }) {
      const sysMsg = input.messages?.find((m) => m.role === "system")?.content || "";
      const userMsg = input.messages?.find((m) => m.role === "user")?.content || "{}";
      capturedSys.push(sysMsg);
      capturedUsers.push(JSON.parse(userMsg));
      return {
        response: JSON.stringify({
          stage: "P3",
          modules: [
            { name: "主要练习", items: [{ id: 9112, sets: 3, reps: 8, duration_s: null, rest_s: 90, tempo: "2-0-2", cue: "沉肩稳定" }] },
          ],
          reasoning: "已根据生理承压状态降载减组",
        }),
      };
    },
  };

  const env: Env = {
    DB: db,
    AI: mockAi,
    SMC_TOKEN_KEY: "",
    ADMIN_EMAIL: "admin@example.com",
    G_HEALTH: mockFetcher,
    G_HEALTH_API_KEY: "ghk_test_key",
  };

  const reqPayload = {
    goal_parts: ["胸"],
    duration_min: 60,
    equipment: ["哑铃"],
    stage: "P3",
    state: { energy: 5 },
    avoid_recent_days: 0,
  };

  // 1. Admin self: strained readiness caps energy <= 2, reduces main count 5 -> 4, scales load 100 * 0.85 * 0.9 = 77
  const rAdmin = await router.handle(
    new Request("https://api.example.com/api/ai/plan", {
      method: "POST",
      headers: { Authorization: `Bearer ${adminToken}`, "Content-Type": "application/json" },
      body: JSON.stringify(reqPayload),
    }),
    env,
    fakeCtx,
  );
  assert.equal(rAdmin.status, 200);
  const bAdmin = await rAdmin.json() as any;
  assert.equal(healthCalls.length, 1);
  assert.equal(capturedUsers[0].energy_1to5, 2);
  assert.equal(capturedUsers[0].target_counts.main, 4);
  const benchCand = capturedUsers[0].pools.main.find((c: any) => c.id === 9112);
  assert.equal(benchCand.suggested_load_kg, 77);
  assert.match(capturedSys[0], /高疲劳保护已自动触发/);
  assert.equal(bAdmin.physiological_readiness.score, 42);
  assert.equal(bAdmin.physiological_readiness.adjusted_for_strain, true);
  assert.equal(bAdmin.modules[0].items[0].load_kg, 77);

  // 2. Normal user: 0 health calls, no readiness adaptation
  const rUser = await router.handle(
    new Request("https://api.example.com/api/ai/plan", {
      method: "POST",
      headers: { Authorization: `Bearer ${userToken}`, "Content-Type": "application/json" },
      body: JSON.stringify(reqPayload),
    }),
    env,
    fakeCtx,
  );
  assert.equal(rUser.status, 200);
  const bUser = await rUser.json() as any;
  assert.equal(healthCalls.length, 1);
  assert.equal(capturedUsers[1].energy_1to5, 5);
  assert.equal(capturedUsers[1].target_counts.main, 5);
  assert.equal(bUser.physiological_readiness, null);
});

test("GET /api/cycles/export-prompt injects Fitbit baseline and matched group-class HR only for admin self", async () => {
  clearAuthCache();
  const { rawDb, db } = createSqliteD1();
  const { adminToken, userToken } = seedUsersAndSessions(rawDb);

  const today = todayBjt();
  rawDb.prepare(
    `INSERT INTO sessions (training_id, user_id, date, month, start_time, end_time, class_name, trainer, training_type, training_type_label, order_type, has_detail)
     VALUES (301, 'u_admin', ?, ?, '19:30:00', '20:30:00', 'BodyCombat', '教练C', 1, '团体课', 4, 0)`,
  ).run(today, today.slice(0, 7));

  const calls: string[] = [];
  const exStart = bjtIsoToSec(today, "19:35:00");
  const exEnd = bjtIsoToSec(today, "20:28:00");

  const mockFetcher: Fetcher = {
    async fetch(input) {
      const reqUrl = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      calls.push(reqUrl);
      const u = new URL(reqUrl);
      if (u.pathname === "/v1/daily") {
        return new Response(
          JSON.stringify({
            ok: true,
            count: 2,
            items: [
              {
                date: today,
                steps_total: 11000,
                distance_m: 8200,
                active_kcal: 640,
                total_kcal: 2500,
                azm_total: 50,
                resting_hr: 54,
                hrv_rmssd_ms: 62,
                spo2_avg: 98,
                respiratory_rate: 15,
                sleep_temp_delta_c: 0,
                sleep_total_min: 450,
                sleep_deep_min: 90,
                sleep_rem_min: 100,
              },
              {
                date: dateOffsetBjt(-1),
                steps_total: 9000,
                distance_m: 6800,
                active_kcal: 560,
                total_kcal: 2400,
                azm_total: 42,
                resting_hr: 56,
                hrv_rmssd_ms: 58,
                spo2_avg: 97.5,
                respiratory_rate: 15.2,
                sleep_temp_delta_c: -0.1,
                sleep_total_min: 430,
                sleep_deep_min: 80,
                sleep_rem_min: 92,
              },
            ],
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }
      if (u.pathname === "/v1/exercises") {
        return new Response(
          JSON.stringify({
            ok: true,
            count: 1,
            items: [
              {
                exercise_id: "fitbit_gc_301",
                local_date: today,
                start_ts: exStart,
                end_ts: exEnd,
                utc_offset_sec: 28800,
                active_duration_sec: exEnd - exStart,
                exercise_type: "AEROBICS",
                display_name: "BodyCombat",
                calories_kcal: 480,
                distance_m: null,
                steps: 5200,
                avg_hr_bpm: 152,
                azm: 44,
              },
            ],
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }
      return new Response("not found", { status: 404 });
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

  const router = buildRouter();

  // 1. Admin self gets Fitbit daily + matched group-class HR injected
  const rAdmin = await router.handle(
    new Request("https://api.example.com/api/cycles/export-prompt?mode=json&days=90", {
      headers: { Authorization: `Bearer ${adminToken}` },
    }),
    env,
    fakeCtx,
  );
  assert.equal(rAdmin.status, 200);
  const bAdmin = await rAdmin.json() as any;
  assert.equal(calls.length, 2);
  assert.equal(bAdmin.summary.health_days_analyzed, 2);
  assert.equal(bAdmin.summary.matched_group_hr_sessions, 1);
  assert.match(bAdmin.prompt, /客观生理与能量基线（Fitbit Air 近 2 天实测）/);
  assert.match(bAdmin.prompt, /日均总消耗\(TDEE\) 2450 kcal/);
  assert.match(bAdmin.prompt, /超猩团课真实心率与消耗/);
  assert.match(bAdmin.prompt, /BodyCombat\(152bpm\/480kcal\/AZM 44\)/);

  // 2. Non-admin & admin ?as_user=u_other -> 0 health calls & no Fitbit injection
  const rAsUser = await router.handle(
    new Request("https://api.example.com/api/cycles/export-prompt?as_user=u_other", {
      headers: { Authorization: `Bearer ${adminToken}` },
    }),
    env,
    fakeCtx,
  );
  assert.equal(rAsUser.status, 200);
  const bAsUser = await rAsUser.json() as any;
  assert.equal(calls.length, 2);
  assert.equal(bAsUser.summary.health_days_analyzed, 0);
  assert.doesNotMatch(bAsUser.prompt, /客观生理与能量基线/);

  const rUser = await router.handle(
    new Request("https://api.example.com/api/cycles/export-prompt", {
      headers: { Authorization: `Bearer ${userToken}` },
    }),
    env,
    fakeCtx,
  );
  assert.equal(rUser.status, 200);
  const bUser = await rUser.json() as any;
  assert.equal(calls.length, 2);
  assert.equal(bUser.summary.health_days_analyzed, 0);
});
