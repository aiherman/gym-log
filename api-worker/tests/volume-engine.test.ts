import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import {
  VOLUME_POOL_MUSCLES,
  isNonWorkingExercise,
  isSupermonkeyWorkingModule,
  resolveVolumePoolMuscles,
} from "../src/lib/domain";
import {
  type CycleImportPayload,
  classifyEffectiveSetType,
  computeVolumePools,
  diagnoseCycleMuscle,
  diagnoseCycleReview,
  normalizeActionWorkingSets,
  summarizeGroupClassCardio,
  validateCyclePlan,
} from "../src/lib/volume-engine";

const REPO_ROOT = resolve(__dirname, "../../..");
const SCHEMA_V2_SQL = readFileSync(resolve(REPO_ROOT, "schema_v2.sql"), "utf8");
const MIGRATION_004_SQL = readFileSync(resolve(REPO_ROOT, "migrations/004_volume_split.sql"), "utf8");
const AI_PLAN_SRC = readFileSync(resolve(REPO_ROOT, "api-worker/src/services/ai-plan.ts"), "utf8");

// ==================== 1. D1 Migration 004 & schema_v2.sql 一致性 ====================

test("schema_v2.sql and migrations/004_volume_split.sql produce 100% synced DDL in SQLite", () => {
  // 1) 新库直接执行 schema_v2.sql
  const freshDb = new DatabaseSync(":memory:");
  freshDb.exec("PRAGMA foreign_keys = ON;");
  freshDb.exec(SCHEMA_V2_SQL);

  // 2) 存量库（004 之前结构）执行 migrations/004_volume_split.sql
  const migratedDb = new DatabaseSync(":memory:");
  migratedDb.exec("PRAGMA foreign_keys = ON;");
  migratedDb.exec(`
    CREATE TABLE users (
      id TEXT PRIMARY KEY,
      email TEXT NOT NULL UNIQUE,
      password_hash TEXT NOT NULL,
      password_salt TEXT NOT NULL
    );
    CREATE TABLE exercises (
      motion_id INTEGER PRIMARY KEY,
      name TEXT NOT NULL,
      image_origin TEXT,
      image TEXT,
      unit TEXT,
      root_id INTEGER,
      first_seen_date TEXT,
      last_seen_date TEXT,
      total_occurrences INTEGER NOT NULL DEFAULT 0,
      primary_muscles TEXT,
      secondary_muscles TEXT,
      equipment TEXT,
      movement_pattern TEXT,
      category TEXT,
      difficulty INTEGER,
      unilateral INTEGER DEFAULT 0,
      labeled_at TEXT,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
    CREATE TABLE sessions (
      training_id INTEGER NOT NULL,
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      start_time TEXT NOT NULL,
      end_time TEXT,
      date TEXT NOT NULL,
      month TEXT NOT NULL,
      box_name TEXT,
      class_name TEXT,
      trainer TEXT,
      training_type INTEGER,
      training_type_label TEXT,
      order_type INTEGER,
      order_id TEXT,
      checkin INTEGER,
      has_detail INTEGER NOT NULL DEFAULT 0,
      plan_id INTEGER,
      plan_title TEXT,
      plan_image TEXT,
      plan_series TEXT,
      plan_goal TEXT,
      plan_part TEXT,
      plan_load_type TEXT,
      plan_training_stage INTEGER,
      plan_training_total INTEGER,
      plan_finish_count INTEGER,
      detail_photo TEXT,
      raw_detail_json TEXT,
      source TEXT NOT NULL DEFAULT 'smc-api',
      synced_at TEXT NOT NULL DEFAULT (datetime('now')),
      PRIMARY KEY (user_id, training_id)
    );
    CREATE TABLE action_motions (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id TEXT NOT NULL,
      training_id INTEGER NOT NULL,
      module_id INTEGER NOT NULL,
      load_group_id INTEGER NOT NULL,
      motion_id INTEGER NOT NULL REFERENCES exercises(motion_id),
      data_order INTEGER NOT NULL,
      date TEXT NOT NULL
    );
    CREATE TABLE action_sets (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id TEXT NOT NULL,
      action_motion_id INTEGER NOT NULL REFERENCES action_motions(id) ON DELETE CASCADE,
      motion_id INTEGER NOT NULL,
      data_order INTEGER NOT NULL,
      required INTEGER,
      alternate INTEGER,
      rm_kg REAL,
      times INTEGER,
      second INTEGER,
      interval_raw TEXT,
      interval_min_s INTEGER,
      interval_max_s INTEGER,
      date TEXT NOT NULL
    );
    CREATE TABLE workout_plans (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      name TEXT NOT NULL,
      modules_json TEXT NOT NULL
    );
  `);
  migratedDb.exec(MIGRATION_004_SQL);

  const readCols = (db: DatabaseSync, table: string) =>
    (db.prepare(`PRAGMA table_info(${table})`).all() as Array<{ name: string; type: string; notnull: number; dflt_value: string | null }>)
      .map((c) => `${c.name}:${c.type}:${c.notnull}:${c.dflt_value ?? "NULL"}`)
      .sort();

  const tablesToCompare = [
    "exercises",
    "action_sets",
    "sessions",
    "user_training_profiles",
    "user_exercise_prefs",
    "training_cycles",
    "cycle_days",
    "recovery_logs",
    "cycle_adjustment_logs",
  ];

  for (const tbl of tablesToCompare) {
    assert.deepEqual(
      readCols(migratedDb, tbl),
      readCols(freshDb, tbl),
      `Column mismatch between schema_v2.sql and 004_volume_split.sql on table ${tbl}`,
    );
  }

  // 验证外键级联与默认值行为
  freshDb.prepare("INSERT INTO users (id, email, password_hash, password_salt) VALUES ('u1', 'a@b.com', 'h', 's')").run();
  freshDb.prepare("INSERT INTO exercises (motion_id, name) VALUES (101, '高位下拉')").run();
  const exRow = freshDb
    .prepare("SELECT profile_estimated, is_custom FROM exercises WHERE motion_id=101")
    .get() as { profile_estimated: number; is_custom: number };
  assert.equal(exRow.profile_estimated, 1);
  assert.equal(exRow.is_custom, 0);

  freshDb
    .prepare("INSERT INTO training_cycles (user_id, name) VALUES ('u1', '测试周期')")
    .run();
  const cyc = freshDb
    .prepare("SELECT id, train_days, rest_days, round_count, status, source FROM training_cycles WHERE user_id='u1'")
    .get() as { id: number; train_days: number; rest_days: number; round_count: number; status: string; source: string };
  assert.equal(cyc.train_days, 4);
  assert.equal(cyc.rest_days, 1);
  assert.equal(cyc.round_count, 0);
  assert.equal(cyc.status, "active");
  assert.equal(cyc.source, "external_ai");

  freshDb
    .prepare("INSERT INTO cycle_days (cycle_id, day_index, title) VALUES (?, 1, 'D1')")
    .run(cyc.id);
  assert.throws(() => {
    freshDb.prepare("INSERT INTO cycle_days (cycle_id, day_index, title) VALUES (?, 1, 'D1-dup')").run(cyc.id);
  }, /UNIQUE/);

  freshDb.close();
  migratedDb.close();
});

// ==================== 2. 16 解剖容量池与领域分类工具 ====================

test("VOLUME_POOL_MUSCLES defines exact 16 anatomical pools and resolveVolumePoolMuscles maps all aliases cleanly", () => {
  assert.equal(VOLUME_POOL_MUSCLES.length, 16);
  assert.deepEqual([...VOLUME_POOL_MUSCLES], [
    "胸肌",
    "三角肌前束",
    "三角肌中束",
    "肱三头肌",
    "背阔肌",
    "上背肌群",
    "竖脊肌",
    "三角肌后束",
    "肱二头肌",
    "股四头肌",
    "腘绳肌",
    "臀大肌",
    "臀中小肌",
    "大腿内收肌",
    "小腿",
    "腹肌",
  ]);

  assert.deepEqual(resolveVolumePoolMuscles(["胸大肌", "上胸"]), ["胸肌"]);
  assert.deepEqual(resolveVolumePoolMuscles(["背阔肌", "大圆肌"]), ["背阔肌"]);
  assert.deepEqual(resolveVolumePoolMuscles(["菱形肌", "斜方肌上束", "斜方肌下束"]), ["上背肌群"]);
  assert.deepEqual(resolveVolumePoolMuscles(["竖脊肌"]), ["竖脊肌"]);
  assert.deepEqual(resolveVolumePoolMuscles(["臀中肌", "臀小肌", "髋外展"]), ["臀中小肌"]);
  assert.deepEqual(resolveVolumePoolMuscles(["内收肌群", "髋内收"]), ["大腿内收肌"]);
  assert.deepEqual(resolveVolumePoolMuscles(["小腿后侧肌群", "胫骨前肌"]), ["小腿"]);
  assert.deepEqual(resolveVolumePoolMuscles(["腹直肌", "腹内外斜肌", "深层肌群"]), ["腹肌"]);
  assert.deepEqual(resolveVolumePoolMuscles(["三角肌前中后束"]), ["三角肌前束", "三角肌中束", "三角肌后束"]);

  // 非 16 容量池泛称不污染统计
  assert.deepEqual(resolveVolumePoolMuscles(["前臂肌群", "颈部肌群", "髂腰肌", "肩袖", "全身"]), []);
});

test("isSupermonkeyWorkingModule and isNonWorkingExercise follow PRD §4.1 rules", () => {
  assert.equal(isSupermonkeyWorkingModule("主要练习", "抗阻力元素"), true);
  assert.equal(isSupermonkeyWorkingModule("辅助练习", null), true);
  assert.equal(isSupermonkeyWorkingModule("自定义模块", "抗阻力元素"), true);
  assert.equal(isSupermonkeyWorkingModule("训练准备", null), false);
  assert.equal(isSupermonkeyWorkingModule("神经肌肉激活", "抗阻力组"), false);
  assert.equal(isSupermonkeyWorkingModule("训练恢复", null), false);
  assert.equal(isSupermonkeyWorkingModule("主要练习", "柔韧性-SMR"), false);
  assert.equal(isSupermonkeyWorkingModule("热身", null), false);
  assert.equal(isSupermonkeyWorkingModule("放松", null), false);

  assert.equal(isNonWorkingExercise("SMR-胸大肌", "strength"), true);
  assert.equal(isNonWorkingExercise("静态拉伸-腘绳肌", null), true);
  assert.equal(isNonWorkingExercise("胸椎灵活性动态拉伸", null), true);
  assert.equal(isNonWorkingExercise("死虫式", "activation"), true);
  assert.equal(isNonWorkingExercise("肩关节灵活性", "mobility"), true);
  assert.equal(isNonWorkingExercise("体态评估", "assessment"), true);
  assert.equal(isNonWorkingExercise("高位下拉", "hypertrophy"), false);
  assert.equal(isNonWorkingExercise("绳索面拉", "hypertrophy"), false);
});

// ==================== 3. classifyEffectiveSetType & normalizeActionWorkingSets ====================

test("classifyEffectiveSetType separates Supermonkey warmups, explicit techniques, and manual overrides", () => {
  // 超猩数据库默认 DEFAULT 'working' 下仍自动剥离热身/激活/恢复模块
  assert.equal(
    classifyEffectiveSetType({
      explicitSetType: "working",
      source: "smc-api",
      moduleName: "神经肌肉激活",
      groupName: "核心激活",
      exerciseName: "死虫式",
      category: "stability",
    }),
    "warmup",
  );
  assert.equal(
    classifyEffectiveSetType({
      explicitSetType: "working",
      source: "smc-api",
      moduleName: "主要练习",
      groupName: "抗阻力元素",
      exerciseName: "杠铃卧推",
      category: "hypertrophy",
    }),
    "working",
  );
  // 显式递减组 / 超级组 / 热身组优先
  assert.equal(
    classifyEffectiveSetType({
      explicitSetType: "dropset",
      source: "smc-api",
      moduleName: "主要练习",
      exerciseName: "哑铃侧平举",
      category: "hypertrophy",
    }),
    "dropset",
  );
  assert.equal(
    classifyEffectiveSetType({
      explicitSetType: "warmup",
      source: "self-runner",
      moduleName: "主要练习",
      exerciseName: "杠铃卧推",
      category: "strength",
    }),
    "warmup",
  );
  // 人工显式覆写为 working
  assert.equal(
    classifyEffectiveSetType({
      explicitSetType: "working",
      manualOverride: true,
      source: "smc-api",
      moduleName: "神经肌肉激活",
      exerciseName: "平板支撑",
      category: "activation",
    }),
    "working",
  );
});

test("normalizeActionWorkingSets handles disabled groups, required=1 fallback, warmup stripping, and unilateral 1:1 rules", () => {
  // 1) disabled load_group 整组剔除
  const disabledRes = normalizeActionWorkingSets(
    [{ required: 1, rm_kg: 60, times: 10 }, { required: 1, rm_kg: 60, times: 10 }],
    { loadGroupDisabled: 1, source: "smc-api", moduleName: "主要练习", exerciseName: "杠铃卧推" },
  );
  assert.equal(disabledRes.effectiveWorkingSets, 0);

  // 2) required=1 过滤 + 全部 required=0 时回退全量
  const reqFiltered = normalizeActionWorkingSets(
    [
      { required: 1, rm_kg: 60, times: 10 },
      { required: 1, rm_kg: 60, times: 10 },
      { required: 0, rm_kg: 50, times: 12 },
    ],
    { source: "smc-api", moduleName: "主要练习", exerciseName: "杠铃卧推" },
  );
  assert.equal(reqFiltered.effectiveWorkingSets, 2);

  const reqFallback = normalizeActionWorkingSets(
    [
      { required: 0, rm_kg: 60, times: 10 },
      { required: 0, rm_kg: 60, times: 10 },
      { required: 0, rm_kg: 60, times: 10 },
    ],
    { source: "smc-api", moduleName: "主要练习", exerciseName: "杠铃卧推" },
  );
  assert.equal(reqFallback.effectiveWorkingSets, 3);

  // 3) 剥离热身组 + 保留正式与递减组
  const mixedRes = normalizeActionWorkingSets(
    [
      { required: 1, rm_kg: 20, times: 15, set_type: "warmup" },
      { required: 1, rm_kg: 60, times: 10, set_type: "working" },
      { required: 1, rm_kg: 60, times: 10, set_type: "working" },
      { required: 1, rm_kg: 45, times: 12, set_type: "dropset" },
    ],
    { source: "self-runner", moduleName: "主要练习", exerciseName: "哑铃卧推" },
  );
  assert.equal(mixedRes.warmupSets, 1);
  assert.equal(mixedRes.effectiveWorkingSets, 3);
  assert.equal(mixedRes.dropsetSets, 1);
  assert.equal(mixedRes.estimatedTimeMultiplier, 1.0);

  // 4) 超猩单侧 alternate=1 偶数配对行（6 行 → 3 组，耗时系数 1.8）
  const smcUni = normalizeActionWorkingSets(
    Array.from({ length: 6 }, (_, i) => ({
      data_order: i,
      required: 1,
      alternate: 1,
      rm_kg: 16,
      times: 10,
    })),
    { unilateral: 1, source: "smc-api", moduleName: "主要练习", exerciseName: "单臂哑铃划船" },
  );
  assert.equal(smcUni.effectiveWorkingSets, 3);
  assert.equal(smcUni.unilateralPairedNormalized, true);
  assert.equal(smcUni.estimatedTimeMultiplier, 1.8);

  // 5) 超猩单侧 alternate=1 奇数行（3 行 → 已按轮记录，不折半）
  const smcUniOdd = normalizeActionWorkingSets(
    Array.from({ length: 3 }, (_, i) => ({ data_order: i, required: 1, alternate: 1, rm_kg: 16, times: 10 })),
    { unilateral: 1, source: "smc-api", moduleName: "主要练习", exerciseName: "单臂哑铃划船" },
  );
  assert.equal(smcUniOdd.effectiveWorkingSets, 3);
  assert.equal(smcUniOdd.unilateralPairedNormalized, false);
  assert.equal(smcUniOdd.estimatedTimeMultiplier, 1.8);

  // 6) 旧版自训双倍写入格式（无 alternate，6 行成对匹配 → 归并为 3 组）
  const legacyDoubled = normalizeActionWorkingSets(
    [
      { data_order: 0, required: 1, rm_kg: 12, times: 12 },
      { data_order: 1, required: 1, rm_kg: 12, times: 12 },
      { data_order: 2, required: 1, rm_kg: 14, times: 10 },
      { data_order: 3, required: 1, rm_kg: 14, times: 10 },
      { data_order: 4, required: 1, rm_kg: 16, times: 8 },
      { data_order: 5, required: 1, rm_kg: 16, times: 8 },
    ],
    { unilateral: 1, source: "self-runner", moduleName: "主要练习", exerciseName: "保加利亚分腿蹲" },
  );
  assert.equal(legacyDoubled.effectiveWorkingSets, 3);
  assert.equal(legacyDoubled.unilateralPairedNormalized, true);
  assert.equal(legacyDoubled.estimatedTimeMultiplier, 1.8);

  // 7) 新版带 RIR 的单侧 4 组记录（1:1 录入 → 不被误折半）
  const newUni = normalizeActionWorkingSets(
    Array.from({ length: 4 }, (_, i) => ({ data_order: i, required: 1, rm_kg: 16, times: 10, rir: 2 })),
    { unilateral: 1, source: "self-runner", moduleName: "主要练习", exerciseName: "单臂绳索下拉" },
  );
  assert.equal(newUni.effectiveWorkingSets, 4);
  assert.equal(newUni.unilateralPairedNormalized, false);
  assert.equal(newUni.estimatedTimeMultiplier, 1.8);
});

// ==================== 4. computeVolumePools（16 肌群 + 7 条容量铁律） ====================

test("computeVolumePools enforces all 7 invariants including Rule 1 warmup strip, Rule 3 unilateral, Rule 4/5 indirect override, and Rule 6 single-counted total", () => {
  const rows = [
    // 1) 超猩热身模块 2 组 SMR（应剥离到 total_warmup_sets）
    {
      set_id: 1,
      action_motion_id: 10,
      training_id: 1001,
      date: "2026-12-01",
      source: "smc-api",
      module_name: "神经肌肉激活",
      group_name: "柔韧性-SMR",
      exercise_name: "SMR-胸大肌",
      category: "recovery",
      primary_muscles: ["胸大肌"],
      required: 1,
      set_type: "working",
    },
    {
      set_id: 2,
      action_motion_id: 10,
      training_id: 1001,
      date: "2026-12-01",
      source: "smc-api",
      module_name: "神经肌肉激活",
      group_name: "柔韧性-SMR",
      exercise_name: "SMR-胸大肌",
      category: "recovery",
      primary_muscles: ["胸大肌"],
      required: 1,
      set_type: "working",
    },
    // 2) 卧推 4 组：主肌群 胸大肌，协同 三角肌前束 + 肱三头肌，自定义间接权重覆盖三头肌为 0.75
    ...Array.from({ length: 4 }, (_, i) => ({
      set_id: 10 + i,
      action_motion_id: 11,
      training_id: 1001,
      date: "2026-12-01",
      source: "smc-api",
      module_name: "主要练习",
      group_name: "抗阻力元素",
      exercise_name: "杠铃卧推",
      category: "hypertrophy",
      primary_muscles: '["胸大肌"]',
      secondary_muscles: '["三角肌前束","肱三头肌"]',
      indirect_weights_json: '{"肱三头肌":0.75}',
      required: 1,
      set_type: "working",
    })),
    // 重复 set_id=10（模拟错误连接），应被 Rule 6 去重忽略
    {
      set_id: 10,
      action_motion_id: 11,
      training_id: 1001,
      date: "2026-12-01",
      source: "smc-api",
      module_name: "主要练习",
      group_name: "抗阻力元素",
      exercise_name: "杠铃卧推",
      category: "hypertrophy",
      primary_muscles: '["胸大肌"]',
      required: 1,
      set_type: "working",
    },
    // 3) 复合双主肌群动作（腿举：主肌群 股四头肌 + 臀大肌，协同 腘绳肌），3 组（全身总量只加 3！）
    ...Array.from({ length: 3 }, (_, i) => ({
      set_id: 20 + i,
      action_motion_id: 12,
      training_id: 1002,
      date: "2026-12-03",
      source: "self-runner",
      module_name: "主要练习",
      exercise_name: "倒蹬机腿举",
      category: "hypertrophy",
      primary_muscles: ["股四头肌", "臀大肌"],
      secondary_muscles: ["腘绳肌", "臀大肌"], // 臀大肌已是主肌群，不得再记间接
      required: 1,
      set_type: "working",
    })),
    // 4) 单侧单臂划船（alternate=1，6 行 → 3 组，含 2 行递减组 → 1 有效递减组）
    ...Array.from({ length: 6 }, (_, i) => ({
      set_id: 30 + i,
      action_motion_id: 13,
      training_id: 1002,
      date: "2026-12-03",
      source: "smc-api",
      module_name: "主要练习",
      group_name: "抗阻力元素",
      exercise_name: "单臂哑铃划船",
      category: "hypertrophy",
      unilateral: 1,
      primary_muscles: ["背阔肌"],
      secondary_muscles: ["肱二头肌", "菱形肌"],
      required: 1,
      alternate: 1,
      set_type: i >= 4 ? "dropset" : "working",
    })),
  ];

  const summary = computeVolumePools(rows, { days: 14 });
  assert.equal(summary.pools.length, 16);
  assert.equal(summary.weeks, 2);

  // Rule 1: 热身单独统计
  assert.equal(summary.total_warmup_sets, 2);

  // Rule 6: 4(卧推) + 3(腿举, 双主肌群不翻倍!) + 3(单侧划船 6→3) = 10 组！
  assert.equal(summary.total_working_sets, 10);
  assert.equal(summary.weekly_avg_working_sets, 5);
  assert.equal(summary.daily_working_sets["2026-12-01"], 4);
  assert.equal(summary.daily_working_sets["2026-12-03"], 6);
  assert.equal(summary.training_days, 2);

  // Rule 2 & 4 & 5: 各肌群直接与间接组数
  assert.equal(summary.by_muscle["胸肌"].direct_sets, 4);
  assert.equal(summary.by_muscle["胸肌"].weekly_avg_direct, 2);
  assert.equal(summary.by_muscle["胸肌"].frequency_days, 1);

  assert.equal(summary.by_muscle["三角肌前束"].direct_sets, 0);
  assert.equal(summary.by_muscle["三角肌前束"].indirect_sets, 2); // 4 * 0.5
  assert.equal(summary.by_muscle["三角肌前束"].weekly_avg_indirect, 1);

  assert.equal(summary.by_muscle["肱三头肌"].indirect_sets, 3); // 4 * 0.75 自定义权重覆写

  assert.equal(summary.by_muscle["股四头肌"].direct_sets, 3);
  assert.equal(summary.by_muscle["臀大肌"].direct_sets, 3);
  assert.equal(summary.by_muscle["臀大肌"].indirect_sets, 0); // 已是主肌群，不重复记间接
  assert.equal(summary.by_muscle["腘绳肌"].indirect_sets, 1.5); // 3 * 0.5

  assert.equal(summary.by_muscle["背阔肌"].direct_sets, 3);
  assert.equal(summary.by_muscle["背阔肌"].dropset_sets, 1);
  assert.equal(summary.by_muscle["肱二头肌"].indirect_sets, 1.5);
  assert.equal(summary.by_muscle["上背肌群"].indirect_sets, 1.5); // 菱形肌 → 上背肌群
  assert.equal(summary.total_dropset_sets, 1);
});

// ==================== 5. summarizeGroupClassCardio（PRD §4.3） ====================

test("summarizeGroupClassCardio classifies Supermonkey group classes without adding fake hypertrophy sets", () => {
  const res = summarizeGroupClassCardio(
    [
      { training_id: 1, date: "2026-11-10", class_name: "BODYCOMBAT 搏击", training_type: 1, has_detail: 0 },
      { training_id: 2, date: "2026-11-14", class_name: "BODYCOMBAT 搏击", training_type: 1, has_detail: 0 },
      { training_id: 3, date: "2026-11-18", class_name: "动感单车 RPM", training_type: 1, has_detail: 0 },
      { training_id: 4, date: "2026-11-22", class_name: "BODYPUMP 杠铃塑形", training_type: 1, has_detail: 0 },
      { training_id: 5, date: "2026-11-25", class_name: "流瑜伽与深度拉伸", training_type: 1, has_detail: 0 },
      // 私教课（has_detail=1）与自训课必须忽略
      { training_id: 6, date: "2026-11-26", class_name: "超猩私教", training_type: 3, has_detail: 1 },
      { training_id: 7, date: "2026-11-27", class_name: "自训", training_type: "self", has_detail: 1 },
    ],
    { days: 28 },
  );

  assert.equal(res.total_sessions, 5);
  assert.equal(res.weekly_avg_sessions, 1.3);
  assert.equal(res.high_fatigue_sessions, 3);
  assert.equal(res.moderate_fatigue_sessions, 1);
  assert.equal(res.low_fatigue_sessions, 1);
  assert.equal(res.hypertrophy_sets_added, 0);
  assert.equal(res.overall_cardio_load, "moderate");
  assert.match(res.prompt_summary, /BODYCOMBAT 搏击 2 次/);
  assert.match(res.prompt_summary, /不虚构肌肥大组数/);
});

// ==================== 6. validateCyclePlan（Prompt §11 全部 6 项确定性校验） ====================

function makeCleanCycle(): CycleImportPayload {
  return {
    schema_version: "1.0",
    cycle: {
      name: "自然增肌4练1休 · 试运行v1",
      split_label: "4练1休",
      train_days: 4,
      rest_days: 1,
      target_weekly_working_sets: 36,
      target_daily_avg_sets: 9,
    },
    muscle_pools: [
      { muscle: "胸肌", priority: 1, weekly_direct_sets: 10 },
      { muscle: "背阔肌", priority: 1, weekly_direct_sets: 10 },
      { muscle: "三角肌中束", priority: 1, weekly_direct_sets: 8 },
      { muscle: "股四头肌", priority: 2, weekly_direct_sets: 8 },
    ],
    days: [
      {
        day_index: 1,
        day_type: "train",
        title: "D1 · 胸+中束",
        estimated_duration_min: 50,
        modules: [
          {
            name: "热身与激活",
            items: [{ name: "胸椎灵活性动态拉伸", set_type: "warmup", sets: 1, duration_s: 45, rest_s: 30 }],
          },
          {
            name: "主要练习",
            items: [
              {
                name: "坐姿器械推胸",
                motion_id: 201,
                set_type: "working",
                target_muscle: "胸肌",
                sets: 5,
                rest_s: 90,
                equipment: ["坐姿推胸机"],
                muscle_length_bias: "lengthened",
                resistance_profile: "descending",
                recovery_cost: "medium",
              },
              {
                name: "绳索侧平举",
                motion_id: 202,
                set_type: "working",
                target_muscle: "三角肌中束",
                sets: 4,
                rest_s: 60,
                equipment: ["绳索"],
                muscle_length_bias: "lengthened",
                resistance_profile: "constant",
                recovery_cost: "low",
              },
            ],
          },
        ],
      },
      {
        day_index: 2,
        day_type: "train",
        title: "D2 · 背+腿",
        estimated_duration_min: 55,
        modules: [
          {
            name: "主要练习",
            items: [
              {
                name: "高位下拉",
                motion_id: 203,
                set_type: "working",
                target_muscle: "背阔肌",
                sets: 5,
                rest_s: 90,
                equipment: ["高位下拉机"],
                muscle_length_bias: "lengthened",
                resistance_profile: "descending",
                recovery_cost: "medium",
              },
              {
                name: "倒蹬机腿举",
                motion_id: 204,
                set_type: "working",
                target_muscle: "股四头肌",
                sets: 4,
                rest_s: 120,
                equipment: ["腿举机"],
                muscle_length_bias: "lengthened",
                resistance_profile: "ascending",
                recovery_cost: "medium",
              },
            ],
          },
        ],
      },
      {
        day_index: 3,
        day_type: "train",
        title: "D3 · 胸+中束（长度/阻力互补）",
        estimated_duration_min: 50,
        modules: [
          {
            name: "主要练习",
            items: [
              {
                name: "蝴蝶机夹胸",
                motion_id: 205,
                set_type: "working",
                target_muscle: "胸肌",
                sets: 5,
                rest_s: 90,
                equipment: ["坐姿推胸机"],
                muscle_length_bias: "shortened",
                resistance_profile: "constant",
                recovery_cost: "low",
              },
              {
                name: "哑铃侧平举",
                motion_id: 206,
                set_type: "working",
                target_muscle: "三角肌中束",
                sets: 4,
                rest_s: 60,
                equipment: ["哑铃"],
                muscle_length_bias: "shortened",
                resistance_profile: "ascending",
                recovery_cost: "low",
              },
            ],
          },
        ],
      },
      {
        day_index: 4,
        day_type: "train",
        title: "D4 · 背+腿（长度/阻力互补）",
        estimated_duration_min: 55,
        modules: [
          {
            name: "主要练习",
            items: [
              {
                name: "坐姿划船机划船",
                motion_id: 207,
                set_type: "working",
                target_muscle: "背阔肌",
                sets: 5,
                rest_s: 90,
                equipment: ["坐姿划船机"],
                muscle_length_bias: "mid",
                resistance_profile: "ascending",
                recovery_cost: "medium",
              },
              {
                name: "坐姿腿屈伸",
                motion_id: 208,
                set_type: "working",
                target_muscle: "股四头肌",
                sets: 4,
                rest_s: 90,
                equipment: ["腿举机"],
                muscle_length_bias: "shortened",
                resistance_profile: "constant",
                recovery_cost: "low",
              },
            ],
          },
        ],
      },
      {
        day_index: 5,
        day_type: "rest",
        title: "D5 · 主动恢复与休息日",
        modules: [],
      },
    ],
  };
}

test("validateCyclePlan passes all 6 deterministic checks on a balanced, diverse cycle", () => {
  const report = validateCyclePlan(makeCleanCycle(), {
    excludedExercises: [{ name: "杠铃深蹲", exclude_variants: 1 }, { name: "硬拉", exclude_variants: 1 }],
    availableEquipment: ["坐姿推胸机", "绳索", "高位下拉机", "腿举机", "哑铃", "坐姿划船机"],
    maxSessionDurationMin: 60,
  });

  assert.equal(report.valid, true);
  assert.equal(report.status, "pass");
  assert.equal(report.error_count, 0);
  assert.equal(report.warning_count, 0);
  assert.equal(report.checks.length, 6);
  assert.equal(report.summary.weekly_working_sets, 36);
  assert.equal(report.summary.weekly_warmup_sets, 1);
});

test("validateCyclePlan catches Check 1 (weekly-daily mismatch) and Check 2 (duplicate total sets)", () => {
  const payload = makeCleanCycle();
  // Check 1: 胸肌声明 12 组，但 D1(5) + D3(5) = 10 组
  payload.muscle_pools![0].weekly_direct_sets = 12;
  // Check 2: 声明总正式组 37（错把 1 组热身也加进了正式总组）
  payload.cycle.target_weekly_working_sets = 37;

  const report = validateCyclePlan(payload);
  assert.equal(report.valid, false);
  const c1 = report.checks.find((c) => c.id === "weekly_daily_consistency")!;
  const c2 = report.checks.find((c) => c.id === "no_duplicate_total_sets")!;
  assert.equal(c1.status, "error");
  assert.ok(c1.issues.some((i) => i.code === "weekly_daily_sum_mismatch" && i.muscle === "胸肌"));
  assert.equal(c2.status, "error");
  assert.ok(c2.issues.some((i) => i.code === "duplicate_total_sets_detected"));
});

test("validateCyclePlan catches Check 3 (excluded exercises + variants, equipment, and duration limits)", () => {
  const payload = makeCleanCycle();
  // 混入被排除动作的变式（史密斯深蹲命中排除的「杠铃深蹲」、罗马尼亚硬拉命中「硬拉」）+ 不可用器械 + 超时
  payload.days[1].estimated_duration_min = 75;
  payload.days[1].modules[0].items[1] = {
    name: "史密斯深蹲",
    set_type: "working",
    target_muscle: "股四头肌",
    sets: 4,
    equipment: ["史密斯"],
    muscle_length_bias: "lengthened",
    resistance_profile: "descending",
  };
  payload.days[3].modules[0].items[1] = {
    name: "罗马尼亚硬拉",
    set_type: "working",
    target_muscle: "股四头肌",
    sets: 4,
    equipment: ["杠铃"],
    muscle_length_bias: "lengthened",
    resistance_profile: "descending",
  };

  const report = validateCyclePlan(payload, {
    excludedExercises: [
      { name: "杠铃深蹲", exclude_variants: 1 },
      { name: "硬拉", exclude_variants: 1 },
    ],
    availableEquipment: ["坐姿推胸机", "绳索", "高位下拉机", "腿举机", "哑铃", "坐姿划船机"],
    maxSessionDurationMin: 60,
  });

  const c3 = report.checks.find((c) => c.id === "personal_constraints")!;
  assert.equal(c3.status, "error");
  assert.ok(c3.issues.some((i) => i.code === "excluded_exercise_variant" && i.exercise_name === "史密斯深蹲"));
  assert.ok(c3.issues.some((i) => i.code === "excluded_exercise_variant" && i.exercise_name === "罗马尼亚硬拉"));
  assert.ok(c3.issues.some((i) => i.code === "unavailable_equipment"));
  assert.ok(c3.issues.some((i) => i.code === "session_duration_exceeded" && i.day_index === 2));

  // 当 exclude_variants = 0 时，仅阻止精确名称，不拦截变式
  const allowVariants = validateCyclePlan(payload, {
    excludedExercises: [{ name: "杠铃深蹲", exclude_variants: 0 }],
  });
  const c3Relaxed = allowVariants.checks.find((c) => c.id === "personal_constraints")!;
  assert.equal(c3Relaxed.issues.some((i) => i.exercise_name === "史密斯深蹲"), false);
});

test("validateCyclePlan catches Check 4 (consecutive fatigue), Check 5 (monotonous biomechanics), and Check 6 (diminishing returns)", () => {
  const badCycle: CycleImportPayload = {
    cycle: {
      name: "问题方案测试",
      train_days: 2,
      rest_days: 0,
      target_weekly_working_sets: 33,
    },
    muscle_pools: [
      { muscle: "胸肌", weekly_direct_sets: 19 },
      { muscle: "三角肌前束", weekly_direct_sets: 4 },
      { muscle: "背阔肌", weekly_direct_sets: 10 },
    ],
    days: [
      {
        day_index: 1,
        day_type: "train",
        title: "D1 · 过度堆量胸+背",
        modules: [
          {
            name: "主要练习",
            items: [
              // 单肌群单次 12 组（>10 边际收益递减）+ 高恢复成本
              {
                name: "平板杠铃卧推",
                target_muscle: "胸肌",
                sets: 12,
                muscle_length_bias: "lengthened",
                resistance_profile: "descending",
                recovery_cost: "high",
              },
              // 当日总正式组 12 + 10 = 22（>20 预警）
              {
                name: "俯身杠铃划船",
                target_muscle: "背阔肌",
                sets: 10,
                muscle_length_bias: "lengthened",
                resistance_profile: "descending",
                recovery_cost: "high",
              },
            ],
          },
        ],
      },
      {
        day_index: 2,
        day_type: "train",
        title: "D2 · 次日继续胸+前束（连续刺激+生物力学单一）",
        modules: [
          {
            name: "主要练习",
            items: [
              {
                name: "上斜杠铃卧推",
                target_muscle: "胸肌",
                sets: 7,
                muscle_length_bias: "lengthened",
                resistance_profile: "descending",
                recovery_cost: "high",
              },
              {
                name: "坐姿杠铃推举",
                target_muscle: "三角肌前束",
                sets: 4,
                muscle_length_bias: "lengthened",
                resistance_profile: "descending",
                recovery_cost: "high",
              },
            ],
          },
        ],
      },
    ],
  };

  const report = validateCyclePlan(badCycle);
  const c4 = report.checks.find((c) => c.id === "consecutive_fatigue")!;
  const c5 = report.checks.find((c) => c.id === "biomechanical_diversity")!;
  const c6 = report.checks.find((c) => c.id === "diminishing_returns")!;

  assert.equal(c4.status, "warning");
  assert.ok(c4.issues.some((i) => i.code === "consecutive_same_muscle" && i.muscle === "胸肌"));
  assert.ok(c4.issues.some((i) => i.code === "adjacent_synergist_fatigue" && i.muscle === "三角肌前束"));
  assert.ok(c4.issues.some((i) => i.code === "consecutive_high_recovery_cost"));

  assert.equal(c5.status, "warning");
  assert.ok(c5.issues.some((i) => i.code === "monotonous_biomechanics_across_days" && i.muscle === "胸肌"));

  assert.equal(c6.status, "warning");
  assert.ok(c6.issues.some((i) => i.code === "muscle_session_volume_excessive" && i.muscle === "胸肌"));
  assert.ok(c6.issues.some((i) => i.code === "daily_session_volume_excessive" && i.day_index === 1));
});

// ==================== 7. 3-4 周期动态调容诊断（Case A/B/C/D/E + 防抖护栏） ====================

test("diagnoseCycleMuscle accurately maps Case A, B, C, D, and E with safety priority", () => {
  // Case A: 持续进步 + 恢复良好 → 维持
  const caseA = diagnoseCycleMuscle({
    muscle: "胸肌",
    current_weekly_sets: 12,
    rounds_completed: 4,
    e1rm_change_pct: 4.5,
    local_recovery: "good",
    systemic_recovery: "good",
  });
  assert.equal(caseA.diagnosis_case, "A");
  assert.equal(caseA.recommended_delta_sets, 0);
  assert.equal(caseA.new_weekly_sets, 12);

  // Case B: 停滞 + 恢复充分 + 满 3-4 轮 → +1~2 组 + 5 项自检清单
  const caseB = diagnoseCycleMuscle({
    muscle: "三角肌中束",
    current_weekly_sets: 10,
    rounds_completed: 3,
    performance_trend: "stalled",
    local_recovery: "good",
    systemic_recovery: "good",
  });
  assert.equal(caseB.diagnosis_case, "B");
  assert.equal(caseB.recommended_delta_sets, 2);
  assert.equal(caseB.new_weekly_sets, 12);
  assert.equal(caseB.ready_for_adjustment, true);
  assert.equal(caseB.checklist.length, 5);

  // Case B 未满 3 轮 → 暂不加组
  const caseBEarly = diagnoseCycleMuscle({
    muscle: "三角肌中束",
    current_weekly_sets: 10,
    rounds_completed: 2,
    performance_trend: "stalled",
    local_recovery: "good",
    systemic_recovery: "good",
  });
  assert.equal(caseBEarly.diagnosis_case, "B");
  assert.equal(caseBEarly.ready_for_adjustment, false);
  assert.equal(caseBEarly.recommended_delta_sets, 0);

  // Case C: 局部恢复不足 → -1~2 组
  const caseC = diagnoseCycleMuscle({
    muscle: "股四头肌",
    current_weekly_sets: 14,
    rounds_completed: 3,
    performance_trend: "regressing",
    local_recovery: "poor",
    systemic_recovery: "good",
  });
  assert.equal(caseC.diagnosis_case, "C");
  assert.equal(caseC.recommended_delta_sets, -2);
  assert.equal(caseC.new_weekly_sets, 12);

  // Case D: 全身恢复不足（睡眠 < 6h + 高疲劳）→ 减量周（降 40-50%），覆盖局部停滞
  const caseD = diagnoseCycleMuscle({
    muscle: "背阔肌",
    current_weekly_sets: 12,
    rounds_completed: 3,
    performance_trend: "stalled",
    local_recovery: "adequate",
    avg_sleep_hours: 5.5,
    avg_fatigue_level: 4.5,
  });
  assert.equal(caseD.diagnosis_case, "D");
  assert.equal(caseD.deload_recommended, true);
  assert.ok((caseD.deload_reduction_pct ?? 0) >= 40 && (caseD.deload_reduction_pct ?? 0) <= 50);
  assert.ok(caseD.new_weekly_sets < caseD.old_weekly_sets);

  // Case E: 关节/肌腱连续 2 轮不适 → 最高优先级，降容 + 提醒专业评估
  const caseE = diagnoseCycleMuscle({
    muscle: "肱三头肌",
    current_weekly_sets: 10,
    rounds_completed: 2,
    performance_trend: "progressing",
    joint_discomfort: "mild",
    joint_discomfort_rounds: 2,
    affected_joints: ["肘关节"],
    avg_sleep_hours: 5.5, // 即使全身也疲惫，关节安全优先触发 Case E
  });
  assert.equal(caseE.diagnosis_case, "E");
  assert.equal(caseE.seek_professional_eval, true);
  assert.equal(caseE.recommended_delta_sets, -2);
  assert.equal(caseE.new_weekly_sets, 8);
});

test("diagnoseCycleReview enforces 1-2 muscle adjustment guardrail for non-deload reviews", () => {
  const batch = diagnoseCycleReview([
    { muscle: "胸肌", current_weekly_sets: 10, rounds_completed: 4, performance_trend: "stalled", local_recovery: "good", systemic_recovery: "good" },
    { muscle: "三角肌中束", current_weekly_sets: 10, rounds_completed: 4, performance_trend: "stalled", local_recovery: "good", systemic_recovery: "good" },
    { muscle: "背阔肌", current_weekly_sets: 14, rounds_completed: 4, performance_trend: "regressing", local_recovery: "poor", systemic_recovery: "good" },
    { muscle: "肱三头肌", current_weekly_sets: 10, rounds_completed: 4, joint_discomfort: "moderate", joint_discomfort_rounds: 2, affected_joints: ["肘"] },
  ]);

  assert.equal(batch.deload_recommended, false);
  assert.equal(batch.priority_adjustments.length, 2);
  assert.equal(batch.deferred_adjustments.length, 2);
  // 按安全优先级排序：Case E（肘关节）→ Case C（背阔肌局部恢复不足）优先于 Case B 加组
  assert.equal(batch.priority_adjustments[0].diagnosis_case, "E");
  assert.equal(batch.priority_adjustments[1].diagnosis_case, "C");
});

// ==================== 8. ai-plan.ts 单侧组数 1:1 修复校验 ====================

test("ai-plan.ts prompt counts unilateral sets 1:1 per muscle instead of doubling (x2)", () => {
  assert.equal(AI_PLAN_SRC.includes("sets 字段填左右总组数"), false);
  assert.equal(AI_PLAN_SRC.includes("如需 3 组 → 填 6"), false);
  assert.match(AI_PLAN_SRC, /单侧动作 unilateral=1.*1:1/);
});
