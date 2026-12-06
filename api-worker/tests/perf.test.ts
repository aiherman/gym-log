import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import type { D1Database, D1PreparedStatement, D1Result, Env, ExecutionContext } from "../src/env";
import { buildRouter } from "../src/index";
import { encryptSmcToken } from "../src/lib/auth";
import { dateOffsetBjt, todayBjt } from "../src/lib/date";
import { loadSessionPlanData } from "../src/lib/session-plan";
import { clearExerciseEnumCache } from "../src/routes/exercises";
import { createSelfTraining } from "../src/routes/self-training";
import { statsHotMotions, statsMonthly, statsStrengthGrowth } from "../src/routes/stats";
import { insertSessionsBatch, startSync, stepSync } from "../src/services/sync";

const REPO_ROOT = resolve(__dirname, "../../..");
const SCHEMA_SQL = readFileSync(resolve(REPO_ROOT, "schema_v2.sql"), "utf8");
const MIGRATION_002_SQL = readFileSync(resolve(REPO_ROOT, "migrations/002_action_sets_indexes.sql"), "utf8");
const MIGRATION_003_SQL = readFileSync(resolve(REPO_ROOT, "migrations/003_perf_indexes_and_cache.sql"), "utf8");

interface DbCounters {
  prepareCalls: number;
  batchCalls: number;
  singleExecs: number;
  queryExecs: number;
}

function cloneRow<T>(row: Record<string, unknown> | undefined): T | null {
  if (!row) return null;
  return { ...row } as T;
}

function isReturningOrReadQuery(sql: string): boolean {
  const s = sql.trim();
  return /^(SELECT|WITH|PRAGMA|EXPLAIN)\b/i.test(s) || /\bRETURNING\b/i.test(s);
}

function createSqliteD1(): {
  rawDb: DatabaseSync;
  db: D1Database;
  counters: DbCounters;
  resetCounters: () => void;
} {
  const rawDb = new DatabaseSync(":memory:");
  rawDb.exec("PRAGMA foreign_keys = ON;");
  rawDb.exec(SCHEMA_SQL);
  rawDb.exec(MIGRATION_002_SQL);
  rawDb.exec(MIGRATION_003_SQL);

  const counters: DbCounters = {
    prepareCalls: 0,
    batchCalls: 0,
    singleExecs: 0,
    queryExecs: 0,
  };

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
        counters.singleExecs++;
        counters.queryExecs++;
        const compiled = rawDb.prepare(sql);
        const row = compiled.get(...params);
        if (!row) return null;
        if (colName) return (row[colName] as T) ?? null;
        return cloneRow<T>(row);
      },
      async run<T = Record<string, unknown>>(): Promise<D1Result<T>> {
        counters.singleExecs++;
        counters.queryExecs++;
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
        counters.singleExecs++;
        counters.queryExecs++;
        const compiled = rawDb.prepare(sql);
        const rows = compiled.all(...params).map((r) => ({ ...r })) as T[];
        return { results: rows, success: true, meta: {} };
      },
      async raw<T = unknown[]>(): Promise<T[]> {
        counters.singleExecs++;
        counters.queryExecs++;
        const compiled = rawDb.prepare(sql);
        const rows = compiled.all(...params);
        return rows.map((r) => Object.values(r)) as T[];
      },
    };
    return stmt;
  }

  const db: D1Database = {
    prepare(query: string) {
      counters.prepareCalls++;
      return makeStatement(query);
    },
    async batch<T = Record<string, unknown>>(statements: D1PreparedStatement[]): Promise<D1Result<T>[]> {
      counters.batchCalls++;
      counters.queryExecs += statements.length;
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

  return {
    rawDb,
    db,
    counters,
    resetCounters: () => {
      counters.prepareCalls = 0;
      counters.batchCalls = 0;
      counters.singleExecs = 0;
      counters.queryExecs = 0;
    },
  };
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

function createTestEnv(db: D1Database, smcKeyB64 = ""): Env {
  return {
    DB: db,
    AI: { run: async () => ({ response: "" }) },
    SMC_TOKEN_KEY: smcKeyB64,
    ADMIN_EMAIL: "admin@example.com",
    IMG_PROXY_BASE: "https://img.example.com/img/",
  };
}

function seedBaseUsersAndExercises(rawDb: DatabaseSync) {
  const futureExp = new Date(Date.now() + 86400_000 * 10).toISOString().slice(0, 19).replace("T", " ");
  const token1 = "sess_" + "1".repeat(64);
  const token2 = "sess_" + "2".repeat(64);

  rawDb.prepare(
    "INSERT INTO users (id, email, display_name, password_hash, password_salt, role) VALUES (?, ?, ?, 'h', 's', 'user')",
  ).run("u1", "u1@example.com", "User One");
  rawDb.prepare(
    "INSERT INTO users (id, email, display_name, password_hash, password_salt, role) VALUES (?, ?, ?, 'h', 's', 'user')",
  ).run("u2", "u2@example.com", "User Two");

  rawDb.prepare("INSERT INTO auth_sessions (token, user_id, expires_at) VALUES (?, ?, ?)").run(token1, "u1", futureExp);
  rawDb.prepare("INSERT INTO auth_sessions (token, user_id, expires_at) VALUES (?, ?, ?)").run(token2, "u2", futureExp);

  const insertEx = rawDb.prepare(
    `INSERT INTO exercises (motion_id, name, image, unit, primary_muscles, secondary_muscles, equipment, movement_pattern, category, difficulty, unilateral, total_occurrences)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  );
  insertEx.run(101, "杠铃卧推", "https://img.example.com/101", "TIMES", '["胸大肌"]', '["肱三头肌"]', '["杠铃"]', "push_horizontal", "strength", 3, 0, 20);
  insertEx.run(102, "杠铃深蹲", "https://img.example.com/102", "TIMES", '["股四头肌","臀大肌"]', '["竖脊肌"]', '["杠铃"]', "squat", "strength", 4, 0, 30);
  insertEx.run(103, "高位下拉", "https://img.example.com/103", "TIMES", '["背阔肌"]', '["肱二头肌"]', '["高位下拉机"]', "pull_vertical", "hypertrophy", 2, 0, 15);
  insertEx.run(104, "SMR-胸大肌", "https://img.example.com/104", "SECOND", '["胸大肌"]', "[]", '["泡沫轴"]', "mobility", "recovery", 1, 0, 10);

  return { token1, token2 };
}

test("EXPLAIN QUERY PLAN uses composite indexes and avoids full scans/temp sorts", () => {
  const { rawDb } = createSqliteD1();
  seedBaseUsersAndExercises(rawDb);

  // Seed enough records across u1 and u2 so query planner reliably prefers indexes
  for (let i = 1; i <= 25; i++) {
    const uid = i <= 15 ? "u1" : "u2";
    const dt = `2026-10-${String((i % 28) + 1).padStart(2, "0")}`;
    rawDb.prepare(
      `INSERT INTO sessions (training_id, user_id, start_time, date, month, training_type, training_type_label, has_detail)
       VALUES (?, ?, ?, ?, '2026-10', 3, '私教', 1)`,
    ).run(i, uid, `${dt} 10:00:00`, dt);
    const modId = Number(
      rawDb.prepare("INSERT INTO modules (user_id, training_id, data_order, module_name) VALUES (?, ?, 0, '主练')").run(uid, i).lastInsertRowid,
    );
    const lgId = Number(
      rawDb.prepare("INSERT INTO load_groups (user_id, training_id, module_id, data_order, group_name) VALUES (?, ?, ?, 0, '抗阻')").run(uid, i, modId).lastInsertRowid,
    );
    const amId = Number(
      rawDb.prepare(
        "INSERT INTO action_motions (user_id, training_id, module_id, load_group_id, motion_id, data_order, date) VALUES (?, ?, ?, ?, ?, 0, ?)",
      ).run(uid, i, modId, lgId, 101 + (i % 3), dt).lastInsertRowid,
    );
    rawDb.prepare(
      "INSERT INTO action_sets (user_id, action_motion_id, motion_id, data_order, required, rm_kg, times, date) VALUES (?, ?, ?, 0, 1, 60, 10, ?)",
    ).run(uid, amId, 101 + (i % 3), dt);
  }
  rawDb.exec("ANALYZE;");

  const explain = (sql: string, ...params: unknown[]) =>
    rawDb.prepare(`EXPLAIN QUERY PLAN ${sql}`).all(...params).map((r) => String(r.detail)).join(" | ");

  const lgPlan = explain("SELECT id, module_id, data_order FROM load_groups WHERE user_id=? AND training_id=? ORDER BY data_order", "u1", 1);
  assert.match(lgPlan, /idx_lg_user_train/);
  assert.ok(!lgPlan.includes("SCAN load_groups"), `unexpected full scan: ${lgPlan}`);
  assert.ok(!lgPlan.includes("TEMP B-TREE FOR ORDER BY"), `unexpected sort: ${lgPlan}`);

  const amPlan = explain("SELECT id, data_order FROM action_motions WHERE user_id=? AND training_id=? ORDER BY data_order", "u1", 1);
  assert.match(amPlan, /idx_am_user_train/);
  assert.ok(!amPlan.includes("TEMP B-TREE FOR ORDER BY"), `unexpected sort: ${amPlan}`);

  const setsPlan = explain(
    `SELECT act.action_motion_id, act.data_order
     FROM action_motions am
     JOIN action_sets act ON act.action_motion_id = am.id
     WHERE am.user_id=? AND am.training_id=?
     ORDER BY act.action_motion_id, act.data_order`,
    "u1",
    1,
  );
  assert.match(setsPlan, /idx_am_user_train/);
  assert.match(setsPlan, /idx_as_am/);
  assert.ok(!setsPlan.includes("idx_as_user_date"), `unexpected user scan on action_sets: ${setsPlan}`);

  const exDetailPlan = explain(
    `SELECT am.date, am.max_rm_kg
     FROM action_motions am JOIN sessions s ON s.user_id=am.user_id AND s.training_id=am.training_id
     WHERE am.user_id=? AND am.motion_id=?
     ORDER BY am.date DESC LIMIT 200`,
    "u1",
    101,
  );
  assert.match(exDetailPlan, /idx_am_user_motion_date/);
  assert.ok(!exDetailPlan.includes("idx_am_date"), `unexpected idx_am_date scan: ${exDetailPlan}`);
  assert.ok(!exDetailPlan.includes("TEMP B-TREE FOR ORDER BY"), `unexpected sort: ${exDetailPlan}`);

  const listSessPlan = explain(
    "SELECT training_id, start_time FROM sessions WHERE user_id=? ORDER BY start_time DESC LIMIT 40 OFFSET 0",
    "u1",
  );
  assert.match(listSessPlan, /idx_sess_user_start/);
  assert.ok(!listSessPlan.includes("TEMP B-TREE FOR ORDER BY"), `unexpected sort: ${listSessPlan}`);

  rawDb.close();
});

test("sessionDetail excludes raw_detail_json, preserves hierarchy, and batches DB queries", async () => {
  const { rawDb, db, counters, resetCounters } = createSqliteD1();
  const { token1 } = seedBaseUsersAndExercises(rawDb);
  const env = createTestEnv(db);
  const router = buildRouter();
  const { ctx } = createFakeCtx();

  rawDb.prepare(
    `INSERT INTO sessions (training_id, user_id, start_time, end_time, date, month, class_name, trainer, training_type, training_type_label, order_type, has_detail, plan_title, plan_part, raw_detail_json, source)
     VALUES (5001, 'u1', '2026-12-01 10:00:00', '2026-12-01 11:00:00', '2026-12-01', '2026-12', '私教课', '教练A', 3, '私教', 20, 1, '增肌-胸', '胸', '{"huge":"secret_backup"}', 'smc-api')`,
  ).run();
  rawDb.prepare("INSERT INTO session_body_load (user_id, training_id, body_part, level) VALUES ('u1', 5001, '胸大肌', 'high')").run();
  const modId = Number(rawDb.prepare("INSERT INTO modules (user_id, training_id, data_order, module_name) VALUES ('u1', 5001, 0, '主要练习')").run().lastInsertRowid);
  const lgId = Number(rawDb.prepare("INSERT INTO load_groups (user_id, training_id, module_id, data_order, group_name, load_type) VALUES ('u1', 5001, ?, 0, '抗阻力元素', 'Horizontal')").run(modId).lastInsertRowid);
  const amId = Number(rawDb.prepare("INSERT INTO action_motions (user_id, training_id, module_id, load_group_id, motion_id, data_order, description, date, max_rm_kg, max_reps) VALUES ('u1', 5001, ?, ?, 101, 0, '沉肩收核心', '2026-12-01', 60, 10)").run(modId, lgId).lastInsertRowid);
  rawDb.prepare("INSERT INTO action_sets (user_id, action_motion_id, motion_id, data_order, required, alternate, rm_kg, times, interval_raw, date) VALUES ('u1', ?, 101, 0, 1, 0, 60, 10, '60-90', '2026-12-01')").run(amId);

  resetCounters();
  const resp = await router.handle(
    new Request("https://api.example.com/api/sessions/5001", {
      headers: { Authorization: `Bearer ${token1}` },
    }),
    env,
    ctx,
  );
  assert.equal(resp.status, 200);
  const data = (await resp.json()) as any;
  assert.equal(data.session.training_id, 5001);
  assert.equal("raw_detail_json" in data.session, false);
  assert.equal(data.body_load.length, 1);
  assert.equal(data.modules.length, 1);
  assert.equal(data.modules[0].load_groups[0].action_motions[0].sets[0].rm_kg, 60);
  // 1 auth query + 1 batch() for all 6 detail queries
  assert.equal(counters.singleExecs, 1);
  assert.equal(counters.batchCalls, 1);

  resetCounters();
  const planData = await loadSessionPlanData({ DB: db }, "u1", 5001, {
    includeHistoricalMax: true,
    includeCue: true,
  });
  assert.equal(planData.ok, true);
  if (planData.ok) {
    assert.equal(planData.modules[0].items[0].id, 101);
    assert.equal(planData.modules[0].items[0].load_kg, 60);
    assert.equal(planData.modules[0].items[0].cue, "沉肩收核心");
  }
  assert.equal(counters.singleExecs, 0);
  assert.equal(counters.batchCalls, 1);

  resetCounters();
  const debriefResp = await router.handle(
    new Request("https://api.example.com/api/sessions/5001/debrief", {
      headers: { Authorization: `Bearer ${token1}` },
    }),
    env,
    ctx,
  );
  assert.equal(debriefResp.status, 200);
  const debrief = (await debriefResp.json()) as any;
  assert.equal(counters.singleExecs, 1); // 1 auth query
  assert.equal(counters.batchCalls, 1); // 1 batch for all 6 debrief queries
  assert.equal(debrief.metrics.exercise_count, 1);
  assert.equal(debrief.metrics.total_volume_kg, 600);
  assert.ok(String(debrief.export_prompt).includes("杠铃卧推"));
  assert.ok(String(debrief.ai_comment).includes("容量汇总"));

  rawDb.close();
});

test("stats SQL rewrites, overview endpoints, snapshot cache hit/miss/rollover/invalidation/fallback", async () => {
  const { rawDb, db, counters, resetCounters } = createSqliteD1();
  const { token1 } = seedBaseUsersAndExercises(rawDb);
  clearExerciseEnumCache();
  const env = createTestEnv(db);
  const router = buildRouter();
  const { ctx, flush } = createFakeCtx();

  const today = todayBjt();
  const d1 = dateOffsetBjt(-20);
  const d2 = dateOffsetBjt(-10);
  const d3 = dateOffsetBjt(-8); // last week
  const d4 = dateOffsetBjt(-1); // this week + this month (unless today is 1st -> use today)
  const recentDate = today.slice(0, 7) === d4.slice(0, 7) ? d4 : today;

  const sessionsToSeed = [
    { tid: 1001, dt: d1, rm101: 40, rm102: 60 },
    { tid: 1002, dt: d2, rm101: 50, rm102: 75 },
    { tid: 1003, dt: d3, rm101: 55, rm102: 88 },
    { tid: 1004, dt: recentDate, rm101: 65, rm102: 88 },
  ];

  for (const s of sessionsToSeed) {
    const month = s.dt.slice(0, 7);
    rawDb.prepare(
      `INSERT INTO sessions (training_id, user_id, start_time, date, month, class_name, trainer, training_type, training_type_label, order_type, has_detail)
       VALUES (?, 'u1', ?, ?, ?, '私教课', '教练A', 3, '私教', 20, 1)`,
    ).run(s.tid, `${s.dt} 10:00:00`, s.dt, month);
    rawDb.prepare("INSERT INTO session_body_load (user_id, training_id, body_part, level) VALUES ('u1', ?, '胸大肌', 'high')").run(s.tid);
    const modId = Number(rawDb.prepare("INSERT INTO modules (user_id, training_id, data_order, module_name) VALUES ('u1', ?, 0, '主要练习')").run(s.tid).lastInsertRowid);
    const lgId = Number(rawDb.prepare("INSERT INTO load_groups (user_id, training_id, module_id, data_order, group_name) VALUES ('u1', ?, ?, 0, '抗阻力')").run(s.tid, modId).lastInsertRowid);

    const am1 = Number(rawDb.prepare("INSERT INTO action_motions (user_id, training_id, module_id, load_group_id, motion_id, data_order, date, max_rm_kg, max_reps) VALUES ('u1', ?, ?, ?, 101, 0, ?, ?, 10)").run(s.tid, modId, lgId, s.dt, s.rm101).lastInsertRowid);
    rawDb.prepare("INSERT INTO action_sets (user_id, action_motion_id, motion_id, data_order, required, rm_kg, times, date) VALUES ('u1', ?, 101, 0, 1, ?, 10, ?)").run(am1, s.rm101, s.dt);

    const am2 = Number(rawDb.prepare("INSERT INTO action_motions (user_id, training_id, module_id, load_group_id, motion_id, data_order, date, max_rm_kg, max_reps) VALUES ('u1', ?, ?, ?, 102, 1, ?, ?, 5)").run(s.tid, modId, lgId, s.dt, s.rm102).lastInsertRowid);
    rawDb.prepare("INSERT INTO action_sets (user_id, action_motion_id, motion_id, data_order, required, rm_kg, times, date) VALUES ('u1', ?, 102, 0, 1, ?, 5, ?)").run(am2, s.rm102, s.dt);
  }
  // Group class
  rawDb.prepare(
    `INSERT INTO sessions (training_id, user_id, start_time, date, month, class_name, trainer, training_type, training_type_label, order_type, has_detail)
     VALUES (1005, 'u1', ?, ?, ?, 'BodyPump', '教练B', 1, '团体课', 4, 0)`,
  ).run(`${d2} 19:00:00`, d2, d2.slice(0, 7));

  // Verify standalone rewritten stats functions match expected numbers
  const monthlyData = (await (await statsMonthly({ DB: db }, "u1")).json()) as any;
  const totalVol = monthlyData.items.reduce((acc: number, x: any) => acc + x.total_capacity_kg, 0);
  const expectedVol = (40 * 10 + 60 * 5) + (50 * 10 + 75 * 5) + (55 * 10 + 88 * 5) + (65 * 10 + 88 * 5);
  assert.equal(totalVol, expectedVol);

  const growthData = (await (await statsStrengthGrowth({ DB: db }, "u1")).json()) as any;
  assert.equal(growthData.upper.length, 1);
  assert.equal(growthData.upper[0].motion_name, "杠铃卧推");
  assert.equal(growthData.upper[0].first_kg, 40);
  assert.equal(growthData.upper[0].peak_kg, 65);
  assert.equal(growthData.upper[0].delta_kg, 25);
  assert.equal(growthData.lower.length, 1);
  assert.equal(growthData.lower[0].motion_name, "杠铃深蹲");
  assert.equal(growthData.lower[0].delta_kg, 28);

  const hotData = (await (await statsHotMotions({ DB: db }, "u1")).json()) as any;
  assert.equal(hotData.upper[0].motion_name, "杠铃卧推");
  assert.equal(hotData.upper[0].peak_kg, 65);
  assert.equal(hotData.lower[0].motion_name, "杠铃深蹲");
  assert.equal(hotData.lower[0].peak_kg, 88);

  // 1st GET /api/stats/overview -> computes + caches
  resetCounters();
  const statsResp1 = await router.handle(
    new Request("https://api.example.com/api/stats/overview", {
      headers: { Authorization: `Bearer ${token1}` },
    }),
    env,
    ctx,
  );
  await flush();
  assert.equal(statsResp1.status, 200);
  assert.equal(statsResp1.headers.get("cache-control"), "private, max-age=60");
  const statsBody1 = (await statsResp1.json()) as any;
  assert.equal(statsBody1.strength_growth.upper[0].delta_kg, 25);
  assert.equal(statsBody1.top_classes[0].class_name, "BodyPump");
  assert.ok(statsBody1.muscles.length > 0);
  assert.ok(statsBody1.one_rm_motions.some((m: any) => m.motion_name === "杠铃卧推"));
  assert.ok(statsBody1.one_rm_motions.some((m: any) => m.motion_name === "杠铃深蹲"));
  assert.equal(counters.batchCalls, 1);

  // 2nd GET /api/stats/overview -> D1 cache hit (no batch, only auth + cache read; muscles served from memory cache)
  resetCounters();
  const statsResp2 = await router.handle(
    new Request("https://api.example.com/api/stats/overview", {
      headers: { Authorization: `Bearer ${token1}` },
    }),
    env,
    ctx,
  );
  await flush();
  assert.equal(statsResp2.status, 200);
  const statsBody2 = (await statsResp2.json()) as any;
  assert.deepEqual(statsBody2, statsBody1);
  assert.equal(counters.batchCalls, 0);
  assert.equal(counters.singleExecs, 2); // 1 auth + 1 user_analytics_cache hit

  // Cross-day rollover invalidates snapshot cache
  rawDb.prepare("UPDATE user_analytics_cache SET computed_date = '2020-01-01' WHERE user_id='u1'").run();
  resetCounters();
  const statsResp3 = await router.handle(
    new Request("https://api.example.com/api/stats/overview", {
      headers: { Authorization: `Bearer ${token1}` },
    }),
    env,
    ctx,
  );
  await flush();
  assert.equal(statsResp3.status, 200);
  assert.equal(counters.batchCalls, 1);

  // GET /api/cc/overview -> compute + cache hit
  resetCounters();
  const ccResp1 = await router.handle(
    new Request("https://api.example.com/api/cc/overview", {
      headers: { Authorization: `Bearer ${token1}` },
    }),
    env,
    ctx,
  );
  await flush();
  assert.equal(ccResp1.status, 200);
  const ccBody1 = (await ccResp1.json()) as any;
  assert.equal(ccBody1.briefing.total_train_days, 4);
  assert.equal(typeof ccBody1.briefing.part_days_since.chest, "number");
  assert.equal(ccBody1.weekly.this_week.sessions, 1);
  assert.equal(ccBody1.prs.new_prs[0].motion_name, "杠铃卧推");
  assert.equal(ccBody1.prs.new_prs[0].pr_kg, 65);
  assert.equal(ccBody1.prs.chase_list[0].motion_name, "杠铃深蹲");
  assert.equal(ccBody1.prs.chase_list[0].next_milestone_kg, 90);
  assert.equal(ccBody1.prs.chase_list[0].gap_kg, 2);
  assert.ok(ccBody1.muscles_3d?.muscles?.pec_major_upper?.volume_7d > 0);
  assert.ok(ccBody1.muscles_3d?.muscles?.rectus_femoris?.volume_7d > 0);
  assert.equal(counters.batchCalls, 1);

  // 2nd GET /api/cc/overview -> cache hit
  resetCounters();
  const ccResp2 = await router.handle(
    new Request("https://api.example.com/api/cc/overview", {
      headers: { Authorization: `Bearer ${token1}` },
    }),
    env,
    ctx,
  );
  await flush();
  assert.equal(ccResp2.status, 200);
  assert.deepEqual(await ccResp2.json(), ccBody1);
  assert.equal(counters.batchCalls, 0);
  assert.equal(counters.singleExecs, 2);

  // Write via createSelfTraining invalidates user_analytics_cache
  const selfResp = await createSelfTraining(
    { DB: db },
    "u1",
    {
      name: "自训补充",
      date: recentDate,
      modules: [
        {
          name: "主要练习",
          items: [
            {
              motion_id: 103,
              sets: [
                { rm_kg: 45, times: 12, interval_s: 60 },
                { rm_kg: 45, times: 12, interval_s: 60 },
              ],
            },
          ],
        },
      ],
    },
    "self-runner",
  );
  assert.equal(selfResp.status, 200);
  const cacheRowsAfterWrite = rawDb.prepare("SELECT COUNT(*) AS n FROM user_analytics_cache WHERE user_id='u1'").get() as { n: number };
  assert.equal(cacheRowsAfterWrite.n, 0);

  // Subsequent /api/cc/overview recomputes and reflects the new self-training session
  resetCounters();
  const ccResp3 = await router.handle(
    new Request("https://api.example.com/api/cc/overview", {
      headers: { Authorization: `Bearer ${token1}` },
    }),
    env,
    ctx,
  );
  await flush();
  const ccBody3 = (await ccResp3.json()) as any;
  assert.equal(ccBody3.weekly.this_week.sessions, 2);
  assert.equal(counters.batchCalls, 1);

  // Graceful fallback when user_analytics_cache table does not exist
  rawDb.exec("DROP TABLE user_analytics_cache;");
  const fallbackStats = await router.handle(
    new Request("https://api.example.com/api/stats/overview", {
      headers: { Authorization: `Bearer ${token1}` },
    }),
    env,
    ctx,
  );
  await flush();
  assert.equal(fallbackStats.status, 200);
  const fallbackCC = await router.handle(
    new Request("https://api.example.com/api/cc/overview", {
      headers: { Authorization: `Bearer ${token1}` },
    }),
    env,
    ctx,
  );
  await flush();
  assert.equal(fallbackCC.status, 200);

  rawDb.close();
});

test("stepSync pre-checks existing sessions, transitions listing->processing, strips tids_pending, and insertSessionsBatch writes in O(1) batches", async () => {
  const { rawDb, db, counters, resetCounters } = createSqliteD1();
  seedBaseUsersAndExercises(rawDb);
  const keyBytes = new Uint8Array(32);
  for (let i = 0; i < 32; i++) keyBytes[i] = i + 1;
  const smcKeyB64 = btoa(String.fromCharCode(...keyBytes));
  const { ciphertext, iv } = await encryptSmcToken("smc_secret_tok", smcKeyB64);
  rawDb.prepare("INSERT INTO smc_credentials (user_id, ciphertext, iv) VALUES ('u1', ?, ?)").run(ciphertext, iv);

  // Pre-seed existing sessions (201 PT already has detail, 202 group class has no detail)
  rawDb.prepare(
    "INSERT INTO sessions (training_id, user_id, start_time, date, month, training_type, training_type_label, order_type, has_detail) VALUES (201, 'u1', '2026-12-01 10:00:00', '2026-12-01', '2026-12', 3, '私教', 20, 1)",
  ).run();
  rawDb.prepare(
    "INSERT INTO sessions (training_id, user_id, start_time, date, month, training_type, training_type_label, order_type, has_detail) VALUES (202, 'u1', '2026-12-02 10:00:00', '2026-12-02', '2026-12', 1, '团体课', 4, 0)",
  ).run();
  // Seed analytics cache to verify sync invalidates it
  rawDb.prepare(
    "INSERT INTO user_analytics_cache (user_id, cache_key, payload_json, computed_date) VALUES ('u1', 'stats_overview_v2', '{}', ?)",
  ).run(todayBjt());

  const env = createTestEnv(db, smcKeyB64);
  const started = await startSync(env, "u1", "incremental");
  assert.equal("tids_pending" in started.progress, false);
  assert.equal("months_pending" in started.progress, false);

  const origFetch = globalThis.fetch;
  const queryListCalls: string[] = [];
  const detailCalls: number[] = [];

  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
    const reqBody = init?.body ? JSON.parse(String(init.body)) : {};
    if (url.endsWith("/training-records/queryList")) {
      queryListCalls.push(reqBody.date);
      if (queryListCalls.length === 1) {
        return Response.json({
          code: 0,
          data: {
            list: [
              { trainingId: 201, orderType: 20, trainingType: 3, startTime: "2026-12-01 10:00:00" },
              { trainingId: 202, orderType: 4, trainingType: 1, startTime: "2026-12-02 10:00:00", className: "BodyCombat" },
            ],
          },
        });
      }
      return Response.json({
        code: 0,
        data: {
          list: [
            { trainingId: 203, orderType: 20, trainingType: 3, startTime: "2026-12-03 10:00:00", trainerStageName: "教练Z" },
            { trainingId: 204, orderType: 4, trainingType: 1, startTime: "2026-12-04 10:00:00", className: "Yoga" },
          ],
        },
      });
    }
    if (url.endsWith("/training-records/queryPersonalDetail")) {
      detailCalls.push(reqBody.trainingId);
      return Response.json({
        code: 0,
        data: {
          plan: { planId: 9, title: "肌肉发展：增肌-胸-经典组", trainingStage: 3 },
          bodyPartMap: { 胸大肌: "high" },
          moduleList: [
            {
              dataOrder: 0,
              moduleName: "主要练习",
              loadList: [
                {
                  dataOrder: 0,
                  groupName: "抗阻力元素",
                  actionMotionList: [
                    {
                      dataOrder: 0,
                      motion: { motionId: 101, motionName: "杠铃卧推" },
                      actionList: [
                        { dataOrder: 0, required: 1, rm: 70, times: 8, interval: "90" },
                        { dataOrder: 1, required: 1, rm: 70, times: 8, interval: "90" },
                      ],
                    },
                  ],
                },
              ],
            },
          ],
        },
      });
    }
    throw new Error(`unexpected fetch: ${url}`);
  }) as typeof fetch;

  try {
    const stepRes = await stepSync(env, "u1", started.job_id);
    assert.equal(stepRes.done, true);
    assert.equal(stepRes.status, "success");
    assert.equal(queryListCalls.length, 2);
    // Crucial: skipped queryPersonalDetail for already-synced 201! Only fetched 203!
    assert.deepEqual(detailCalls, [203]);
    assert.equal(stepRes.progress.new_sessions, 2);
    assert.equal(stepRes.progress.updated_sessions, 0);
    assert.equal(stepRes.progress.tids_done, 4);
    assert.equal(stepRes.progress.tids_total, 4);
    assert.equal("tids_pending" in stepRes.progress, false);
    assert.equal("months_pending" in stepRes.progress, false);

    // Cache invalidated
    const cacheCount = rawDb.prepare("SELECT COUNT(*) AS n FROM user_analytics_cache WHERE user_id='u1'").get() as { n: number };
    assert.equal(cacheCount.n, 0);

    // Verify 203 & 204 inserted properly
    const s203Sets = rawDb.prepare(
      `SELECT act.rm_kg, act.times
       FROM action_motions am JOIN action_sets act ON act.action_motion_id = am.id
       WHERE am.user_id='u1' AND am.training_id=203 ORDER BY act.data_order`,
    ).all().map((r) => ({ ...r })) as { rm_kg: number; times: number }[];
    assert.deepEqual(s203Sets, [{ rm_kg: 70, times: 8 }, { rm_kg: 70, times: 8 }]);
  } finally {
    globalThis.fetch = origFetch;
  }

  // Test insertSessionsBatch directly with 5 multi-module PT sessions (120 sets total)
  const batchInputs = Array.from({ length: 5 }, (_, idx) => {
    const tid = 900 + idx;
    const makeModule = (modOrder: number, name: string) => ({
      dataOrder: modOrder,
      moduleName: name,
      loadList: [0, 1].map((lgOrder) => ({
        dataOrder: lgOrder,
        groupName: `组-${lgOrder}`,
        actionMotionList: [0, 1].map((amOrder) => ({
          dataOrder: amOrder,
          motion: { motionId: 101 + ((modOrder + lgOrder + amOrder) % 3), motionName: "动作" },
          actionList: [0, 1, 2].map((sOrder) => ({
            dataOrder: sOrder,
            required: 1,
            rm: 50 + sOrder * 5,
            times: 10,
            interval: "60",
          })),
        })),
      })),
    });
    return {
      rec: {
        trainingId: tid,
        trainingType: 3,
        orderType: 20,
        startTime: `2026-11-0${idx + 1} 10:00:00`,
      },
      detail: {
        plan: { title: "肌肉发展：增肌-胸-经典组" },
        bodyPartMap: { 胸大肌: "high" },
        moduleList: [makeModule(0, "神经肌肉激活"), makeModule(1, "主要练习")],
      },
    };
  });

  resetCounters();
  const batchRes = await insertSessionsBatch({ DB: db }, "u1", batchInputs);
  assert.equal(batchRes.insertedNew, 5);
  assert.equal(counters.singleExecs, 0);
  // Level 0 (1) + Level 1 (1) + Level 2 (1) + Level 3 (1) + Level 4 (120 sets / 100 chunk = 2) = 6
  assert.ok(counters.batchCalls <= 6, `expected <= 6 batch calls, got ${counters.batchCalls}`);

  const amCount = rawDb.prepare("SELECT COUNT(*) AS n FROM action_motions WHERE user_id='u1' AND training_id >= 900").get() as { n: number };
  const setCount = rawDb.prepare(
    "SELECT COUNT(*) AS n FROM action_sets WHERE action_motion_id IN (SELECT id FROM action_motions WHERE user_id='u1' AND training_id >= 900)",
  ).get() as { n: number };
  assert.equal(amCount.n, 40);
  assert.equal(setCount.n, 120);

  rawDb.close();
});

test("createSelfTraining writes multi-module workout in <= 6 batch calls and invalidates cache", async () => {
  const { rawDb, db, counters, resetCounters } = createSqliteD1();
  seedBaseUsersAndExercises(rawDb);
  rawDb.prepare(
    "INSERT INTO user_analytics_cache (user_id, cache_key, payload_json, computed_date) VALUES ('u1', 'cc_overview_v2', '{}', ?)",
  ).run(todayBjt());

  resetCounters();
  const resp = await createSelfTraining(
    { DB: db },
    "u1",
    {
      name: "三模块自训",
      date: todayBjt(),
      modules: [
        {
          name: "激活",
          items: [
            { motion_id: 104, sets: [{ second: 30, interval_s: 30 }, { second: 30, interval_s: 30 }] },
          ],
        },
        {
          name: "主练",
          items: [
            { motion_id: 101, sets: [{ rm_kg: 60, times: 10 }, { rm_kg: 65, times: 8 }, { rm_kg: 70, times: 6 }] },
            { motion_id: 102, sets: [{ rm_kg: 80, times: 8 }, { rm_kg: 85, times: 6 }, { rm_kg: 90, times: 5 }] },
          ],
        },
        {
          name: "辅助",
          items: [
            { motion_id: 103, sets: [{ rm_kg: 40, times: 12 }, { rm_kg: 40, times: 12 }, { rm_kg: 45, times: 10 }, { rm_kg: 45, times: 10 }] },
          ],
        },
      ],
    },
    "self-manual",
  );
  assert.equal(resp.status, 200);
  const body = (await resp.json()) as any;
  assert.equal(body.ok, true);
  assert.equal(body.modules_count, 3);
  assert.equal(body.actions_count, 4);
  assert.ok(counters.batchCalls <= 6, `expected <= 6 batch calls, got ${counters.batchCalls}`);

  const totalSets = rawDb.prepare("SELECT COUNT(*) AS n FROM action_sets WHERE user_id='u1'").get() as { n: number };
  assert.equal(totalSets.n, 12);
  const cacheLeft = rawDb.prepare("SELECT COUNT(*) AS n FROM user_analytics_cache WHERE user_id='u1'").get() as { n: number };
  assert.equal(cacheLeft.n, 0);

  rawDb.close();
});
