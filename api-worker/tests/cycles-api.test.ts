import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import type { D1Database, D1PreparedStatement, D1Result, Env, ExecutionContext } from "../src/env";
import { buildRouter } from "../src/index";
import { dateOffsetBjt, todayBjt } from "../src/lib/date";
import { VOLUME_POOL_MUSCLES } from "../src/lib/domain";
import { clearAuthCache } from "../src/lib/middleware";
import { clearExerciseEnumCache } from "../src/routes/exercises";

const REPO_ROOT = resolve(__dirname, "../../..");
const SCHEMA_SQL = readFileSync(resolve(REPO_ROOT, "schema_v2.sql"), "utf8");

function isReturningOrReadQuery(sql: string): boolean {
  const s = sql.trim();
  return /^(SELECT|WITH|PRAGMA|EXPLAIN)\b/i.test(s) || /\bRETURNING\b/i.test(s);
}

function createSqliteD1(): { rawDb: DatabaseSync; db: D1Database } {
  const rawDb = new DatabaseSync(":memory:");
  rawDb.exec("PRAGMA foreign_keys = ON;");
  rawDb.exec(SCHEMA_SQL);

  function makeStatement(sql: string, params: unknown[] = []): D1PreparedStatement & {
    _sql: string;
    _params: unknown[];
  } {
    return {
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

function createFakeCtx(): { ctx: ExecutionContext; flush: () => Promise<void> } {
  const pending: Promise<unknown>[] = [];
  return {
    ctx: {
      waitUntil(p: Promise<unknown>) {
        pending.push(p);
      },
      passThroughOnException() {},
    },
    async flush() {
      await Promise.all(pending.splice(0));
    },
  };
}

function createTestEnv(db: D1Database): Env {
  return {
    DB: db,
    AI: { run: async () => ({ response: "" }) },
    SMC_TOKEN_KEY: "",
    ADMIN_EMAIL: "admin@example.com",
    IMG_PROXY_BASE: "https://img.example.com/img/",
  };
}

function seedFixture(rawDb: DatabaseSync) {
  const futureExp = new Date(Date.now() + 86400_000 * 10).toISOString().slice(0, 19).replace("T", " ");
  const token1 = "sess_" + "a".repeat(64);
  const token2 = "sess_" + "b".repeat(64);

  rawDb.prepare(
    "INSERT INTO users (id, email, display_name, password_hash, password_salt, role) VALUES ('u1', 'u1@test.dev', 'U1', 'h', 's', 'user')",
  ).run();
  rawDb.prepare(
    "INSERT INTO users (id, email, display_name, password_hash, password_salt, role) VALUES ('u2', 'u2@test.dev', 'U2', 'h', 's', 'user')",
  ).run();
  rawDb.prepare("INSERT INTO auth_sessions (token, user_id, expires_at) VALUES (?, 'u1', ?)").run(token1, futureExp);
  rawDb.prepare("INSERT INTO auth_sessions (token, user_id, expires_at) VALUES (?, 'u2', ?)").run(token2, futureExp);

  const insertEx = rawDb.prepare(
    `INSERT INTO exercises (
      motion_id, name, unit, primary_muscles, secondary_muscles, equipment, movement_pattern, category, difficulty, unilateral,
      muscle_length_bias, resistance_profile, recovery_cost_tier, total_occurrences
     ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  );
  insertEx.run(101, "高位下拉", "TIMES", '["背阔肌"]', '["肱二头肌"]', '["高位下拉机"]', "pull_vertical", "hypertrophy", 2, 0, "lengthened", "descending", "medium", 25);
  insertEx.run(102, "绳索侧平举", "TIMES", '["三角肌中束"]', "[]", '["龙门架","绳索"]', "isolation", "hypertrophy", 2, 1, "lengthened", "constant", "low", 20);
  insertEx.run(103, "杠铃硬拉", "TIMES", '["腘绳肌","竖脊肌"]', '["臀大肌"]', '["杠铃"]', "hinge", "strength", 5, 0, "lengthened", "descending", "high", 15);
  insertEx.run(104, "坐姿推胸机推胸", "TIMES", '["胸大肌"]', '["肱三头肌","三角肌前束"]', '["坐姿推胸机"]', "push_horizontal", "hypertrophy", 2, 0, "mid", "constant", "low", 18);
  insertEx.run(105, "SMR-背阔肌", "SECOND", '["背阔肌"]', "[]", '["泡沫轴"]', "mobility", "recovery", 1, 0, null, null, "low", 10);
  insertEx.run(106, "哑铃侧平举", "TIMES", '["三角肌中束"]', "[]", '["哑铃"]', "isolation", "hypertrophy", 2, 0, "shortened", "ascending", "low", 16);
  insertEx.run(107, "单臂哑铃划船", "TIMES", '["背阔肌"]', '["肱二头肌"]', '["哑铃"]', "pull_horizontal", "hypertrophy", 3, 1, "mid", "ascending", "medium", 14);

  return { token1, token2 };
}

async function callJson(
  router: ReturnType<typeof buildRouter>,
  env: Env,
  ctx: ExecutionContext,
  token: string,
  method: string,
  path: string,
  body?: unknown,
): Promise<{ status: number; data: any; headers: Headers }> {
  const init: RequestInit = {
    method,
    headers: {
      Authorization: `Bearer ${token}`,
      ...(body !== undefined ? { "content-type": "application/json" } : {}),
    },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  };
  const resp = await router.handle(new Request(`https://api.test.dev${path}`, init), env, ctx);
  const data = await resp.json().catch(() => null);
  return { status: resp.status, data, headers: resp.headers };
}

test("CORS preflight allows PUT and training profile + recovery logs CRUD work end-to-end", async () => {
  const { rawDb, db } = createSqliteD1();
  const { token1 } = seedFixture(rawDb);
  clearAuthCache(db);
  const env = createTestEnv(db);
  const router = buildRouter();
  const { ctx } = createFakeCtx();

  // CORS preflight includes PUT
  const preflight = await router.handle(
    new Request("https://api.test.dev/api/profile/training", { method: "OPTIONS" }),
    env,
    ctx,
  );
  assert.equal(preflight.status, 204);
  assert.match(preflight.headers.get("access-control-allow-methods") || "", /\bPUT\b/);

  // Empty profile returns defaults with all 16 anatomical muscles
  const r1 = await callJson(router, env, ctx, token1, "GET", "/api/profile/training");
  assert.equal(r1.status, 200);
  assert.equal(r1.data.profile.muscle_priorities.length, 16);
  assert.deepEqual(
    r1.data.profile.muscle_priorities.map((m: any) => m.muscle),
    [...VOLUME_POOL_MUSCLES],
  );

  // Seed analytics cache to verify PUT invalidates it
  rawDb.prepare(
    "INSERT INTO user_analytics_cache (user_id, cache_key, payload_json, computed_date) VALUES ('u1', 'cc_overview_v2', '{}', ?)",
  ).run(todayBjt());

  // PUT training profile
  const r2 = await callJson(router, env, ctx, token1, "PUT", "/api/profile/training", {
    basics: { age: 29, sex: "male", height_cm: 178, weight_kg: 74, training_years: 3, is_natural: true, available_equipment: ["高位下拉机", "龙门架", "绳索", "哑铃", "坐姿推胸机"] },
    stage: { phase: "bulk", calories_kcal: 2700, protein_g: 155 },
    schedule: { days_per_week: 4, train_days: 4, rest_days: 1, split_label: "4练1休", session_duration_cap_min: 65, session_working_sets_cap: 18 },
    muscle_priorities: [
      { muscle: "三角肌中束", priority: 1, target_weekly_sets: 12, explore_range: [10, 14] },
      { muscle: "竖脊肌", priority: 0, target_weekly_sets: 0, explore_range: [0, 0] },
    ],
  });
  assert.equal(r2.status, 200);
  assert.equal(r2.data.ok, true);
  assert.equal(r2.data.profile.basics.age, 29);
  assert.equal(r2.data.profile.schedule.split_label, "4练1休");
  assert.equal(r2.data.profile.muscle_priorities.length, 16);
  const sideDelt = r2.data.profile.muscle_priorities.find((m: any) => m.muscle === "三角肌中束");
  assert.equal(sideDelt.priority, 1);
  assert.equal(sideDelt.target_weekly_sets, 12);

  // Cache invalidated
  const cacheLeft = rawDb.prepare("SELECT COUNT(*) AS n FROM user_analytics_cache WHERE user_id='u1'").get() as { n: number };
  assert.equal(cacheLeft.n, 0);

  // Recovery logs upsert & query
  const today = todayBjt();
  const r3 = await callJson(router, env, ctx, token1, "POST", "/api/recovery/logs", {
    date: today,
    sleep_hours: 7.5,
    sleep_quality: 4,
    stress_level: 2,
    fatigue_level: 2,
    bodyweight_kg: 74.2,
    soreness: ["背阔肌"],
    joint_discomfort: [{ joint: "右肩", severity: "mild", note: "推举末端微紧" }],
    cardio_note: "散步30分钟",
  });
  assert.equal(r3.status, 200);
  assert.equal(r3.data.log.sleep_hours, 7.5);
  assert.deepEqual(r3.data.log.soreness, ["背阔肌"]);

  const r4 = await callJson(router, env, ctx, token1, "GET", "/api/recovery/logs?days=14");
  assert.equal(r4.status, 200);
  assert.equal(r4.data.items.length, 1);
  assert.equal(r4.data.items[0].joint_discomfort[0].joint, "右肩");

  rawDb.close();
});

test("exercise prefs, custom exercise allocation/isolation, and double progression hints work", async () => {
  const { rawDb, db } = createSqliteD1();
  const { token1, token2 } = seedFixture(rawDb);
  clearAuthCache(db);
  clearExerciseEnumCache();
  const env = createTestEnv(db);
  const router = buildRouter();
  const { ctx } = createFakeCtx();

  // Set prefs: core + excluded
  const p1 = await callJson(router, env, ctx, token1, "PUT", "/api/exercises/prefs", {
    motion_id: 101,
    pref_status: "core",
    note: "背阔肌核心追踪动作",
  });
  assert.equal(p1.status, 200);
  const p2 = await callJson(router, env, ctx, token1, "PUT", "/api/exercises/prefs", {
    motion_id: 103,
    pref_status: "excluded",
    exclude_variants: true,
    note: "不喜欢硬拉及其变式",
  });
  assert.equal(p2.status, 200);

  const prefsList = await callJson(router, env, ctx, token1, "GET", "/api/exercises/prefs");
  assert.equal(prefsList.status, 200);
  assert.equal(prefsList.data.items.length, 2);

  // GET /api/exercises includes pref_status & biomechanics fields
  const exList = await callJson(router, env, ctx, token1, "GET", "/api/exercises?pref=excluded");
  assert.equal(exList.status, 200);
  assert.equal(exList.data.total, 1);
  assert.equal(exList.data.items[0].motion_id, 103);
  assert.equal(exList.data.items[0].pref_status, "excluded");
  assert.equal(exList.data.items[0].recovery_cost_tier, "high");

  // Delete pref with null
  const pDel = await callJson(router, env, ctx, token1, "PUT", "/api/exercises/prefs", {
    motion_id: 101,
    pref_status: null,
  });
  assert.equal(pDel.status, 200);
  assert.equal(pDel.data.deleted, true);

  // Create custom exercise -> allocates negative motion_id & isolates from u2
  const customRes = await callJson(router, env, ctx, token1, "POST", "/api/exercises/custom", {
    name: "哈克深蹲机",
    primary_muscles: ["股四头肌"],
    secondary_muscles: ["臀大肌"],
    equipment: ["哈克机"],
    movement_pattern: "squat",
    category: "hypertrophy",
    muscle_length_bias: "lengthened",
    resistance_profile: "descending",
    recovery_cost_tier: "medium",
  });
  assert.equal(customRes.status, 200);
  assert.equal(customRes.data.ok, true);
  const customId = customRes.data.exercise.motion_id;
  assert.ok(customId < 0, `expected negative motion_id, got ${customId}`);
  assert.equal(customRes.data.exercise.is_custom, 1);

  // u1 sees custom exercise, u2 does not (list, catalog, global enums, detail, prefs, progression)
  const u1Custom = await callJson(router, env, ctx, token1, "GET", "/api/exercises?q=哈克");
  assert.equal(u1Custom.data.total, 1);
  const u2Custom = await callJson(router, env, ctx, token2, "GET", "/api/exercises?q=哈克");
  assert.equal(u2Custom.data.total, 0);

  const u1Catalog = await callJson(router, env, ctx, token1, "GET", "/api/exercises/catalog");
  assert.equal(u1Catalog.status, 200);
  assert.equal(u1Catalog.data.items.some((e: any) => e.motion_id === customId), true);
  assert.equal(u1Catalog.data.muscles.some((m: any) => m.name === "股四头肌"), true);
  assert.equal(u1Catalog.data.equipment.some((eq: any) => eq.name === "哈克机"), true);

  const u2Catalog = await callJson(router, env, ctx, token2, "GET", "/api/exercises/catalog");
  assert.equal(u2Catalog.status, 200);
  assert.equal(u2Catalog.data.items.some((e: any) => e.motion_id === customId), false);
  assert.equal(u2Catalog.data.muscles.some((m: any) => m.name === "股四头肌"), false);
  assert.equal(u2Catalog.data.equipment.some((eq: any) => eq.name === "哈克机"), false);

  // Global /api/muscles & /api/equipment exclude custom-only values (both via catalog cache and fresh SQL query)
  const globalMusclesCached = await callJson(router, env, ctx, token2, "GET", "/api/muscles");
  assert.equal(globalMusclesCached.status, 200);
  assert.equal(globalMusclesCached.data.muscles.some((m: any) => m.name === "股四头肌"), false);
  const globalEquipCached = await callJson(router, env, ctx, token2, "GET", "/api/equipment");
  assert.equal(globalEquipCached.status, 200);
  assert.equal(globalEquipCached.data.equipment.some((eq: any) => eq.name === "哈克机"), false);

  clearExerciseEnumCache();
  const globalMusclesFresh = await callJson(router, env, ctx, token2, "GET", "/api/muscles");
  assert.equal(globalMusclesFresh.status, 200);
  assert.equal(globalMusclesFresh.data.muscles.some((m: any) => m.name === "股四头肌"), false);
  const globalEquipFresh = await callJson(router, env, ctx, token2, "GET", "/api/equipment");
  assert.equal(globalEquipFresh.status, 200);
  assert.equal(globalEquipFresh.data.equipment.some((eq: any) => eq.name === "哈克机"), false);

  // GET /api/exercises/:negativeId works for owner u1, returns 404 for u2
  const customDetail = await callJson(router, env, ctx, token1, "GET", `/api/exercises/${customId}`);
  assert.equal(customDetail.status, 200);
  assert.equal(customDetail.data.exercise.name, "哈克深蹲机");
  const u2CustomDetail = await callJson(router, env, ctx, token2, "GET", `/api/exercises/${customId}`);
  assert.equal(u2CustomDetail.status, 404);

  // PUT /api/exercises/prefs for customId succeeds for owner u1, returns 404 for u2
  const u1CustomPref = await callJson(router, env, ctx, token1, "PUT", "/api/exercises/prefs", {
    motion_id: customId,
    pref_status: "favorite",
  });
  assert.equal(u1CustomPref.status, 200);
  const u2CustomPref = await callJson(router, env, ctx, token2, "PUT", "/api/exercises/prefs", {
    motion_id: customId,
    pref_status: "favorite",
  });
  assert.equal(u2CustomPref.status, 404);

  // GET /api/exercises/:customId/progression succeeds for owner u1, returns 404 for u2
  const u1CustomProg = await callJson(router, env, ctx, token1, "GET", `/api/exercises/${customId}/progression`);
  assert.equal(u1CustomProg.status, 200);
  const u2CustomProg = await callJson(router, env, ctx, token2, "GET", `/api/exercises/${customId}/progression`);
  assert.equal(u2CustomProg.status, 404);

  // Seed 2 self-training sessions for motion 101 hitting top reps (12) @ RIR 1-2 to test double progression
  // Include a skipped required=0 working set (90kg x 5) in session 2 to verify required=0 sets are ignored when required=1 sets exist
  const d1 = dateOffsetBjt(-6);
  const d2 = dateOffsetBjt(-2);
  await callJson(router, env, ctx, token1, "POST", "/api/self-training/create", {
    name: "背练1",
    date: d1,
    modules: [
      {
        name: "主要练习",
        items: [
          {
            motion_id: 101,
            sets: [
              { rm_kg: 50, times: 10, set_type: "warmup" },
              { rm_kg: 60, times: 10, rir: 2, set_type: "working" },
              { rm_kg: 60, times: 10, rir: 2, set_type: "working" },
            ],
          },
        ],
      },
    ],
  });
  await callJson(router, env, ctx, token1, "POST", "/api/self-training/create", {
    name: "背练2",
    date: d2,
    modules: [
      {
        name: "主要练习",
        items: [
          {
            motion_id: 101,
            sets: [
              { rm_kg: 40, times: 12, set_type: "warmup" },
              { rm_kg: 60, times: 12, rir: 2, set_type: "working" },
              { rm_kg: 60, times: 12, rir: 1, set_type: "working" },
              { rm_kg: 60, times: 12, rir: 1, set_type: "working" },
              { rm_kg: 90, times: 5, rir: 0, set_type: "working", required: false },
            ],
          },
        ],
      },
    ],
  });

  const prog = await callJson(router, env, ctx, token1, "GET", "/api/exercises/101/progression?target_min=8&target_max=12");
  assert.equal(prog.status, 200);
  assert.equal(prog.data.sessions.length, 2);
  assert.equal(prog.data.sessions[0].sets.length, 3); // warmup AND required=0 skipped set excluded
  assert.equal(prog.data.best_kg, 60); // 90kg required=0 skipped set ignored
  assert.equal(prog.data.best_e1rm, 84); // 60 * (1 + 12/30), not polluted by 90kg x 5
  assert.equal(prog.data.ready_to_progress, true); // 5-rep required=0 set did not break allHitTopReps
  assert.match(prog.data.suggestion, /\+2\.5kg/);

  // Fallback check: when ALL sets in a session have required=0, exerciseProgression falls back to all non-disabled rows
  await callJson(router, env, ctx, token1, "POST", "/api/self-training/create", {
    name: "中束全未标required",
    date: d2,
    modules: [
      {
        name: "主要练习",
        items: [
          {
            motion_id: 102,
            sets: [
              { rm_kg: 12, times: 12, rir: 2, set_type: "working", required: false },
              { rm_kg: 12, times: 12, rir: 2, set_type: "working", required: false },
            ],
          },
        ],
      },
    ],
  });
  const progFallback = await callJson(router, env, ctx, token1, "GET", "/api/exercises/102/progression?target_min=8&target_max=12");
  assert.equal(progFallback.status, 200);
  assert.equal(progFallback.data.sessions.length, 1);
  assert.equal(progFallback.data.sessions[0].sets.length, 2);
  assert.equal(progFallback.data.best_kg, 12);
  assert.equal(progFallback.data.ready_to_progress, true);

  rawDb.close();
});

test("Supermonkey fusion volume pools, set classification (without mutating raw_detail_json), prompt export, JSON import, validation, round advancement, review, adjust, CC & debrief", async () => {
  const { rawDb, db } = createSqliteD1();
  const { token1 } = seedFixture(rawDb);
  clearAuthCache(db);
  clearExerciseEnumCache();
  const env = createTestEnv(db);
  const router = buildRouter();
  const { ctx, flush } = createFakeCtx();

  const today = todayBjt();
  const d3 = dateOffsetBjt(-3);
  const d5 = dateOffsetBjt(-5);
  const d10 = dateOffsetBjt(-10);

  // Mark 103 (杠铃硬拉) as excluded and 101 (高位下拉) as core
  await callJson(router, env, ctx, token1, "PUT", "/api/exercises/prefs", {
    motion_id: 103,
    pref_status: "excluded",
    exclude_variants: true,
  });
  await callJson(router, env, ctx, token1, "PUT", "/api/exercises/prefs", {
    motion_id: 101,
    pref_status: "core",
  });

  // Seed Supermonkey PT session with warmup module (SMR) + main module (bilateral 101 + unilateral paired 107)
  const rawBackup = '{"original_smc_payload":true}';
  rawDb.prepare(
    `INSERT INTO sessions (training_id, user_id, start_time, end_time, date, month, class_name, trainer, training_type, training_type_label, order_type, has_detail, plan_title, plan_part, raw_detail_json, source)
     VALUES (5001, 'u1', ?, ?, ?, ?, '私教课', '教练A', 3, '私教', 20, 1, '肌肉发展：背-经典组', '背', ?, 'smc-api')`,
  ).run(`${d3} 10:00:00`, `${d3} 11:00:00`, d3, d3.slice(0, 7), rawBackup);

  const modWarm = Number(rawDb.prepare("INSERT INTO modules (user_id, training_id, data_order, module_name) VALUES ('u1', 5001, 0, '训练准备')").run().lastInsertRowid);
  const lgWarm = Number(rawDb.prepare("INSERT INTO load_groups (user_id, training_id, module_id, data_order, group_name, disabled) VALUES ('u1', 5001, ?, 0, '柔韧性-SMR', 0)").run(modWarm).lastInsertRowid);
  const amWarm = Number(rawDb.prepare("INSERT INTO action_motions (user_id, training_id, module_id, load_group_id, motion_id, data_order, date) VALUES ('u1', 5001, ?, ?, 105, 0, ?)").run(modWarm, lgWarm, d3).lastInsertRowid);
  const warmSetId = Number(rawDb.prepare("INSERT INTO action_sets (user_id, action_motion_id, motion_id, data_order, required, second, date) VALUES ('u1', ?, 105, 0, 1, 60, ?)").run(amWarm, d3).lastInsertRowid);

  const modMain = Number(rawDb.prepare("INSERT INTO modules (user_id, training_id, data_order, module_name) VALUES ('u1', 5001, 1, '主要练习')").run().lastInsertRowid);
  const lgMain = Number(rawDb.prepare("INSERT INTO load_groups (user_id, training_id, module_id, data_order, group_name, disabled) VALUES ('u1', 5001, ?, 0, '抗阻力元素', 0)").run(modMain).lastInsertRowid);
  const am101 = Number(rawDb.prepare("INSERT INTO action_motions (user_id, training_id, module_id, load_group_id, motion_id, data_order, date, max_rm_kg, max_reps) VALUES ('u1', 5001, ?, ?, 101, 0, ?, 60, 10)").run(modMain, lgMain, d3).lastInsertRowid);
  const mainSet1 = Number(rawDb.prepare("INSERT INTO action_sets (user_id, action_motion_id, motion_id, data_order, required, alternate, rm_kg, times, date) VALUES ('u1', ?, 101, 0, 1, 0, 60, 10, ?)").run(am101, d3).lastInsertRowid);
  rawDb.prepare("INSERT INTO action_sets (user_id, action_motion_id, motion_id, data_order, required, alternate, rm_kg, times, date) VALUES ('u1', ?, 101, 1, 1, 0, 60, 10, ?)").run(am101, d3);
  rawDb.prepare("INSERT INTO action_sets (user_id, action_motion_id, motion_id, data_order, required, alternate, rm_kg, times, date) VALUES ('u1', ?, 101, 2, 1, 0, 60, 10, ?)").run(am101, d3);

  // Unilateral paired sets (4 rows with alternate=1 -> normalized to 2 effective working sets)
  const am107 = Number(rawDb.prepare("INSERT INTO action_motions (user_id, training_id, module_id, load_group_id, motion_id, data_order, date, max_rm_kg, max_reps) VALUES ('u1', 5001, ?, ?, 107, 1, ?, 22, 12)").run(modMain, lgMain, d3).lastInsertRowid);
  for (let i = 0; i < 4; i++) {
    rawDb.prepare("INSERT INTO action_sets (user_id, action_motion_id, motion_id, data_order, required, alternate, rm_kg, times, date) VALUES ('u1', ?, 107, ?, 1, 1, 22, 12, ?)").run(am107, i, d3);
  }

  // Seed Supermonkey Group Class (must NOT add fake hypertrophy sets, only cardio load)
  rawDb.prepare(
    `INSERT INTO sessions (training_id, user_id, start_time, end_time, date, month, class_name, trainer, training_type, training_type_label, order_type, has_detail, source)
     VALUES (5002, 'u1', ?, ?, ?, ?, 'BODYCOMBAT', '教练B', 1, '团体课', 4, 0, 'smc-api')`,
  ).run(`${d5} 19:00:00`, `${d5} 20:00:00`, d5, d5.slice(0, 7));

  // Verify GET /api/sessions/5001 returns auto-classified set_type (warmup vs working)
  const sessBefore = await callJson(router, env, ctx, token1, "GET", "/api/sessions/5001");
  assert.equal(sessBefore.status, 200);
  assert.equal(sessBefore.data.modules[0].load_groups[0].action_motions[0].sets[0].set_type, "warmup");
  assert.equal(sessBefore.data.modules[1].load_groups[0].action_motions[0].sets[0].set_type, "working");

  // Verify GET /api/stats/volume-pools?days=90: 3 (101) + 2 (107 unilateral normalized) = 5 working sets for 背阔肌, 1 warmup, 1 group class
  const vp1 = await callJson(router, env, ctx, token1, "GET", "/api/stats/volume-pools?days=90");
  assert.equal(vp1.status, 200);
  assert.equal(vp1.data.total_working_sets, 5);
  assert.equal(vp1.data.total_warmup_sets, 1);
  assert.equal(vp1.data.pools.length, 16);
  const latPool = vp1.data.pools.find((p: any) => p.muscle === "背阔肌");
  const bicepPool = vp1.data.pools.find((p: any) => p.muscle === "肱二头肌");
  assert.equal(latPool.direct_sets, 5);
  assert.equal(bicepPool.indirect_sets, 2.5); // 5 * 0.5
  assert.equal(vp1.data.group_cardio.total_sessions, 1);
  assert.equal(vp1.data.group_cardio.high_fatigue_count, 1);
  assert.equal(vp1.data.heatmap.length, 28);

  // PATCH /api/sessions/5001/sets/classify: mark mainSet1 as warmup; raw_detail_json must remain untouched
  const clsRes = await callJson(router, env, ctx, token1, "PATCH", "/api/sessions/5001/sets/classify", {
    updates: [{ set_id: mainSet1, set_type: "warmup" }],
  });
  assert.equal(clsRes.status, 200);
  assert.equal(clsRes.data.updated, 1);
  const rawAfter = rawDb.prepare("SELECT raw_detail_json FROM sessions WHERE user_id='u1' AND training_id=5001").get() as { raw_detail_json: string };
  assert.equal(rawAfter.raw_detail_json, rawBackup);
  assert.ok(warmSetId > 0);

  // Volume pools now drops from 5 to 4 working sets
  const vp2 = await callJson(router, env, ctx, token1, "GET", "/api/stats/volume-pools?days=90");
  assert.equal(vp2.data.total_working_sets, 4);

  // Export pre-filled 11-section prompt (json & discuss modes)
  const promptJson = await callJson(router, env, ctx, token1, "GET", "/api/cycles/export-prompt?mode=json&days=90");
  assert.equal(promptJson.status, 200);
  assert.ok(promptJson.data.prompt.includes("### 01｜角色与任务"));
  assert.ok(promptJson.data.prompt.includes("### 11｜最终限制及质量检查"));
  assert.ok(promptJson.data.prompt.includes("BODYCOMBAT"));
  assert.ok(promptJson.data.prompt.includes("杠铃硬拉"));
  assert.ok(promptJson.data.prompt.includes('"schema_version": "1.0"'));
  assert.equal(promptJson.data.summary.pt_sessions, 1);
  assert.equal(promptJson.data.summary.group_classes, 1);
  assert.equal(promptJson.data.summary.excluded_count, 1);

  const promptDiscuss = await callJson(router, env, ctx, token1, "GET", "/api/cycles/export-prompt?mode=discuss&days=90");
  assert.equal(promptDiscuss.status, 200);
  assert.ok(promptDiscuss.data.prompt.includes("先核查信息缺口"));

  // Validate catches excluded exercise variant (罗马尼亚硬拉 matches excluded 杠铃硬拉)
  const badPayload = {
    schema_version: "1.0",
    cycle: { name: "坏方案", split_label: "2练1休", train_days: 2, rest_days: 1, target_weekly_working_sets: 4 },
    muscle_pools: [{ muscle: "腘绳肌", priority: 1, weekly_direct_sets: 4 }],
    days: [
      {
        day_index: 1,
        day_type: "train",
        title: "D1 腿",
        priority_muscles: ["腘绳肌"],
        modules: [{ name: "主要练习", items: [{ name: "哑铃罗马尼亚硬拉", set_type: "working", target_muscle: "腘绳肌", sets: 4 }] }],
      },
      { day_index: 2, day_type: "train", title: "D2 休", modules: [] },
      { day_index: 3, day_type: "rest", title: "D3 休", modules: [] },
    ],
  };
  const valRes = await callJson(router, env, ctx, token1, "POST", "/api/cycles/validate", { payload: badPayload });
  assert.equal(valRes.status, 200);
  assert.equal(valRes.data.validation.ok, false);
  assert.ok(valRes.data.validation.errors >= 1);

  // Import JSON from markdown-fenced LLM output with an unmatched working exercise -> needs_resolution=true
  const llmMarkdown = `这里是完整分析和容量切割方案：

\`\`\`json
{
  "schema_version": "1.0",
  "cycle": {
    "name": "自然增肌2练1休 · 试运行v1",
    "split_label": "2练1休",
    "train_days": 2,
    "rest_days": 1,
    "target_weekly_working_sets": 14,
    "target_daily_avg_sets": 7,
    "notes": "试运行起始容量"
  },
  "muscle_pools": [
    { "muscle": "背阔肌", "priority": 1, "weekly_direct_sets": 4, "explore_range": [4, 8] },
    { "muscle": "三角肌中束", "priority": 1, "weekly_direct_sets": 6, "explore_range": [6, 10] },
    { "muscle": "胸肌", "priority": 2, "weekly_direct_sets": 4, "explore_range": [4, 8] }
  ],
  "days": [
    {
      "day_index": 1,
      "day_type": "train",
      "title": "D1 · 背阔肌+中束",
      "priority_muscles": ["背阔肌", "三角肌中束"],
      "estimated_duration_min": 50,
      "modules": [
        {
          "name": "热身与激活",
          "items": [
            { "name": "胸椎灵活性动态拉伸", "motion_id": null, "set_type": "warmup", "sets": 1, "duration_s": 45, "rest_s": 30 }
          ]
        },
        {
          "name": "主要练习",
          "items": [
            { "name": "高位下拉", "set_type": "working", "target_muscle": "背阔肌", "sets": 4, "reps_range": [8, 12], "rir": "1-2", "rest_s": 120, "muscle_length_bias": "lengthened", "resistance_profile": "descending", "recovery_cost": "medium" },
            { "name": "绳索侧平举", "set_type": "working", "target_muscle": "三角肌中束", "sets": 3, "reps_range": [12, 15], "rir": "1-2", "rest_s": 60, "muscle_length_bias": "lengthened", "resistance_profile": "constant", "recovery_cost": "low" }
          ]
        }
      ]
    },
    {
      "day_index": 2,
      "day_type": "train",
      "title": "D2 · 胸肌+中束",
      "priority_muscles": ["胸肌", "三角肌中束"],
      "estimated_duration_min": 50,
      "modules": [
        {
          "name": "主要练习",
          "items": [
            { "name": "自定义蝴蝶机夹胸", "set_type": "working", "target_muscle": "胸肌", "sets": 4, "reps_range": [10, 12], "rir": "1-2", "rest_s": 90, "muscle_length_bias": "mid", "resistance_profile": "constant", "recovery_cost": "low" },
            { "name": "哑铃侧平举", "set_type": "working", "target_muscle": "三角肌中束", "sets": 3, "reps_range": [12, 15], "rir": "1-2", "rest_s": 60, "muscle_length_bias": "shortened", "resistance_profile": "ascending", "recovery_cost": "low" }
          ]
        }
      ]
    },
    {
      "day_index": 3,
      "day_type": "rest",
      "title": "D3 · 主动恢复与休息日",
      "priority_muscles": [],
      "modules": []
    }
  ]
}
\`\`\``;

  const imp1 = await callJson(router, env, ctx, token1, "POST", "/api/cycles/import-json", {
    raw_text: llmMarkdown,
    create_missing_exercises: false,
  });
  assert.equal(imp1.status, 200);
  assert.equal(imp1.data.ok, false);
  assert.equal(imp1.data.needs_resolution, true);
  assert.equal(imp1.data.unmatched.length, 1);
  assert.equal(imp1.data.unmatched[0].name, "自定义蝴蝶机夹胸");

  // Re-import with create_missing_exercises: true -> persists cycle, cycle_days, workout_plans
  const imp2 = await callJson(router, env, ctx, token1, "POST", "/api/cycles/import-json", {
    raw_text: llmMarkdown,
    create_missing_exercises: true,
    activate: true,
  });
  assert.equal(imp2.status, 200);
  assert.equal(imp2.data.ok, true);
  const cycleId = imp2.data.cycle_id;
  assert.ok(cycleId > 0);
  assert.equal(imp2.data.cycle.days.length, 3);
  assert.ok(imp2.data.cycle.days[0].workout_plan_id > 0);
  assert.equal(imp2.data.validation.ok, true);

  // Verify workout_plans created with source='cycle_import'
  const wpCount = rawDb.prepare("SELECT COUNT(*) AS n FROM workout_plans WHERE user_id='u1' AND source='cycle_import'").get() as { n: number };
  assert.equal(wpCount.n, 2);

  // List cycles & get cycle detail & PATCH cycle
  const listRes = await callJson(router, env, ctx, token1, "GET", "/api/cycles");
  assert.equal(listRes.status, 200);
  assert.equal(listRes.data.items.length, 1);
  assert.equal(listRes.data.active_cycle.id, cycleId);

  const patchRes = await callJson(router, env, ctx, token1, "PATCH", `/api/cycles/${cycleId}`, {
    name: "自然增肌2练1休 · 重命名",
    notes: "已确认动作库",
  });
  assert.equal(patchRes.status, 200);
  assert.equal(patchRes.data.cycle.name, "自然增肌2练1休 · 重命名");

  // Load imported D1 workout_plan (includes id: 0 / motion_id: null warmup "胸椎灵活性动态拉伸")
  const d1PlanId = imp2.data.cycle.days[0].workout_plan_id;
  const d1PlanRes = await callJson(router, env, ctx, token1, "GET", `/api/plans/${d1PlanId}`);
  assert.equal(d1PlanRes.status, 200);
  const d1PlanModules: any[] = d1PlanRes.data.modules;
  assert.equal(d1PlanModules.length, 2);
  assert.equal(d1PlanModules[0].items[0].name, "胸椎灵活性动态拉伸");
  assert.equal(d1PlanModules[0].items[0].id, 0);
  assert.equal(d1PlanModules[0].items[0].motion_id, null);

  const d1RunnerModules = d1PlanModules.map((mod: any) => ({
    name: mod.name,
    items: (mod.items || []).map((it: any) => ({
      motion_id: it.id, // preserves 0 for unlinked warmup item to verify clean skipping without FK error
      sets:
        it.id === 101
          ? [
              { rm_kg: 55, times: 10, rir: 2, set_type: "working" },
              { rm_kg: 55, times: 10, rir: 2, set_type: "working" },
            ]
          : it.id === 102
            ? [{ rm_kg: 10, times: 12, rir: 1, set_type: "working" }]
            : [{ second: it.duration_s ?? 45, interval_s: it.rest_s ?? 30, set_type: it.set_type || "warmup" }],
    })),
  }));
  assert.equal(d1RunnerModules[0].items[0].motion_id, 0);

  // Log D1 and D2 via self-training/from-plan with cycle context + RIR -> round_count advances from 0 to 1
  const st1 = await callJson(router, env, ctx, token1, "POST", "/api/self-training/from-plan", {
    name: "D1 背+中束",
    date: d10,
    cycle_id: cycleId,
    cycle_day_index: 1,
    cycle_round: 1,
    post_feedback: { pump: 4, local_recovery: 4, overall_fatigue: 2 },
    modules: d1RunnerModules,
  });
  assert.equal(st1.status, 200);
  assert.equal(st1.data.ok, true);
  assert.equal(st1.data.modules_count, 1); // unlinked warmup module (motion_id: 0) cleanly skipped
  assert.equal(st1.data.actions_count, 2);
  assert.equal(st1.data.cycle_progress.round_completed, false);
  assert.equal(st1.data.cycle_progress.round_count, 0);
  const st1Motions = rawDb
    .prepare("SELECT motion_id FROM action_motions WHERE user_id='u1' AND training_id=? ORDER BY data_order")
    .all(st1.data.training_id)
    .map((r: any) => Number(r.motion_id));
  assert.deepEqual(st1Motions, [101, 102]);

  const st2 = await callJson(router, env, ctx, token1, "POST", "/api/self-training/from-plan", {
    name: "D2 胸+中束",
    date: today,
    cycle_id: cycleId,
    cycle_day_index: 2,
    cycle_round: 1,
    modules: [
      {
        name: "主要练习",
        items: [
          {
            motion_id: 104,
            sets: [
              { rm_kg: 40, times: 12, set_type: "warmup" },
              { rm_kg: 65, times: 10, rir: 1.5, set_type: "working" },
              { rm_kg: 65, times: 10, rir: 1, set_type: "working" },
            ],
          },
          {
            motion_id: 106,
            sets: [{ rm_kg: 10, times: 12, rir: 2, set_type: "working" }],
          },
        ],
      },
    ],
  });
  assert.equal(st2.status, 200);
  assert.equal(st2.data.cycle_progress.round_completed, true);
  assert.equal(st2.data.cycle_progress.round_count, 1);

  // Debrief separates working vs warmup, includes RIR summary & active cycle context
  const deb = await callJson(router, env, ctx, token1, "GET", `/api/sessions/${st2.data.training_id}/debrief`);
  assert.equal(deb.status, 200);
  assert.equal(deb.data.metrics.working_sets, 3);
  assert.equal(deb.data.metrics.warmup_sets, 1);
  assert.equal(deb.data.rir_summary.recorded_sets, 3);
  assert.equal(deb.data.active_cycle.id, cycleId);
  assert.ok(deb.data.export_prompt.includes("当前活跃训练周期上下文"));
  assert.ok(deb.data.ai_comment.includes("有效正式组 3 组"));

  // Command Center overview includes active_cycle, volume_pools_7d, recovery_7d and keeps legacy fields
  await callJson(router, env, ctx, token1, "POST", "/api/recovery/logs", {
    date: today,
    sleep_hours: 7.5,
    sleep_quality: 4,
    stress_level: 2,
    fatigue_level: 2,
    joint_discomfort: [{ joint: "右肩", severity: "moderate" }],
  });
  const cc = await callJson(router, env, ctx, token1, "GET", "/api/cc/overview");
  await flush();
  assert.equal(cc.status, 200);
  assert.ok(cc.data.briefing && cc.data.weekly && cc.data.prs && cc.data.muscles_3d);
  assert.equal(cc.data.active_cycle.id, cycleId);
  assert.equal(cc.data.volume_pools_7d.pools.length, 16);
  assert.equal(cc.data.recovery_7d.today_logged, true);
  assert.ok(!String(cc.data.briefing.status_text).includes("状态在流失"));

  // Cycle review returns A/B/C/D/E diagnoses (shoulder moderate discomfort triggers Case E on 胸肌 / 三角肌中束)
  const rev = await callJson(router, env, ctx, token1, "GET", `/api/cycles/${cycleId}/review`);
  assert.equal(rev.status, 200);
  assert.equal(rev.data.diagnoses.length, 3);
  const deltDiag = rev.data.diagnoses.find((d: any) => d.muscle === "三角肌中束");
  assert.equal(deltDiag.diagnosis_case, "E");
  assert.ok(deltDiag.joint_warning);

  // Cycle adjust with >2 non-deload muscles returns guardrail_warning and logs to cycle_adjustment_logs
  const adj = await callJson(router, env, ctx, token1, "POST", `/api/cycles/${cycleId}/adjust`, {
    adjustments: [
      { muscle: "背阔肌", diagnosis_case: "B", new_weekly_sets: 6, rationale: "停滞+2组" },
      { muscle: "三角肌中束", diagnosis_case: "E", new_weekly_sets: 5, rationale: "肩部不适减1组" },
      { muscle: "胸肌", diagnosis_case: "C", new_weekly_sets: 3, rationale: "局部恢复不足减1组" },
    ],
  });
  assert.equal(adj.status, 200);
  assert.equal(adj.data.applied, 3);
  assert.ok(adj.data.guardrail_warning);
  assert.equal(adj.data.adjustment_logs.length, 3);

  // Stats cycle-iterations returns points + adjustment_logs
  const iter = await callJson(router, env, ctx, token1, "GET", "/api/stats/cycle-iterations");
  assert.equal(iter.status, 200);
  assert.equal(iter.data.points.length, 1);
  assert.equal(iter.data.adjustment_logs.length, 3);

  // Import a 2nd cycle with activate:false, then activate it -> archives 1st cycle, then delete 1st cycle
  const imp3 = await callJson(router, env, ctx, token1, "POST", "/api/cycles/import-json", {
    raw_text: llmMarkdown,
    create_missing_exercises: true,
    activate: false,
  });
  assert.equal(imp3.status, 200);
  const cycle2Id = imp3.data.cycle_id;
  assert.equal(imp3.data.cycle.status, "archived");

  const actRes = await callJson(router, env, ctx, token1, "POST", `/api/cycles/${cycle2Id}/activate`);
  assert.equal(actRes.status, 200);
  assert.equal(actRes.data.cycle.status, "active");

  const c1After = await callJson(router, env, ctx, token1, "GET", `/api/cycles/${cycleId}`);
  assert.equal(c1After.data.status, "archived");

  const delRes = await callJson(router, env, ctx, token1, "DELETE", `/api/cycles/${cycleId}`);
  assert.equal(delRes.status, 200);

  rawDb.close();
});

test("Command Center briefing never emits guilt messaging after 7-day gap", async () => {
  const { rawDb, db } = createSqliteD1();
  const { token1 } = seedFixture(rawDb);
  clearAuthCache(db);
  const env = createTestEnv(db);
  const router = buildRouter();
  const { ctx } = createFakeCtx();

  const d7 = dateOffsetBjt(-7);
  rawDb.prepare(
    `INSERT INTO sessions (training_id, user_id, start_time, date, month, training_type, training_type_label, has_detail)
     VALUES (7001, 'u1', ?, ?, ?, 3, '私教', 1)`,
  ).run(`${d7} 10:00:00`, d7, d7.slice(0, 7));

  const br = await callJson(router, env, ctx, token1, "GET", "/api/cc/briefing");
  assert.equal(br.status, 200);
  assert.equal(br.data.days_since_last, 7);
  assert.ok(!String(br.data.status_text).includes("状态在流失"));
  assert.ok(!String(br.data.status_text).includes("断档"));

  rawDb.close();
});
