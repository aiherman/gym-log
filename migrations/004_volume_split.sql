-- ============================================================
-- Migration 004: 自然健身容量切割、16 肌群容量池、恢复日志与训练周期模型
-- 注意：SQLite / D1 不支持 ALTER TABLE ... ADD COLUMN IF NOT EXISTS，
--       若目标库已通过最新 schema_v2.sql 初始化，请勿重复执行本迁移中的 ALTER 语句。
-- ============================================================

-- 1. exercises 扩展生物力学、恢复成本、间接刺激权重与自定义动作字段
ALTER TABLE exercises ADD COLUMN muscle_length_bias TEXT;
ALTER TABLE exercises ADD COLUMN resistance_profile TEXT;
ALTER TABLE exercises ADD COLUMN profile_estimated INTEGER NOT NULL DEFAULT 1;
ALTER TABLE exercises ADD COLUMN recovery_cost_tier TEXT;
ALTER TABLE exercises ADD COLUMN fatigue_factors_json TEXT;
ALTER TABLE exercises ADD COLUMN indirect_weights_json TEXT;
ALTER TABLE exercises ADD COLUMN is_custom INTEGER NOT NULL DEFAULT 0;
ALTER TABLE exercises ADD COLUMN created_by_user_id TEXT;

CREATE INDEX IF NOT EXISTS idx_ex_custom_user   ON exercises(is_custom, created_by_user_id);
CREATE INDEX IF NOT EXISTS idx_ex_recovery_tier ON exercises(recovery_cost_tier);

-- 2. action_sets 扩展组类型（正式/热身/递减/超级组）、RIR 与特殊技术标签
ALTER TABLE action_sets ADD COLUMN set_type TEXT NOT NULL DEFAULT 'working';
ALTER TABLE action_sets ADD COLUMN rir REAL;
ALTER TABLE action_sets ADD COLUMN technique_tag TEXT;

CREATE INDEX IF NOT EXISTS idx_as_user_type_date ON action_sets(user_id, set_type, date);

-- 3. sessions 扩展训练周期关联、训前就绪度与完训体感反馈
ALTER TABLE sessions ADD COLUMN cycle_id INTEGER;
ALTER TABLE sessions ADD COLUMN cycle_day_index INTEGER;
ALTER TABLE sessions ADD COLUMN cycle_round INTEGER;
ALTER TABLE sessions ADD COLUMN readiness_json TEXT;
ALTER TABLE sessions ADD COLUMN post_feedback_json TEXT;

CREATE INDEX IF NOT EXISTS idx_sess_user_cycle ON sessions(user_id, cycle_id, cycle_round, cycle_day_index);

-- 4. 个人训练画像与 16 肌群优先级配置
CREATE TABLE IF NOT EXISTS user_training_profiles (
  user_id                TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  basics_json            TEXT,
  stage_json             TEXT,
  schedule_json          TEXT,
  muscle_priorities_json TEXT,
  updated_at             TEXT NOT NULL DEFAULT (datetime('now'))
);

-- 5. 个人动作偏好（核心追踪 / 熟悉高 SFR / 硬排除 / 关节警示）
CREATE TABLE IF NOT EXISTS user_exercise_prefs (
  user_id                TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  motion_id              INTEGER NOT NULL REFERENCES exercises(motion_id) ON DELETE CASCADE,
  pref_status            TEXT NOT NULL,               -- 'core' | 'favorite' | 'excluded' | 'caution'
  exclude_variants       INTEGER NOT NULL DEFAULT 1,
  caution_joints_json    TEXT,
  note                   TEXT,
  updated_at             TEXT NOT NULL DEFAULT (datetime('now')),
  PRIMARY KEY (user_id, motion_id)
);
CREATE INDEX IF NOT EXISTS idx_uep_user_status ON user_exercise_prefs(user_id, pref_status);

-- 6. 训练周期（Training Cycles）与容量切割矩阵
CREATE TABLE IF NOT EXISTS training_cycles (
  id                     INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id                TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  name                   TEXT NOT NULL,
  split_label            TEXT,
  train_days             INTEGER NOT NULL DEFAULT 4,
  rest_days              INTEGER NOT NULL DEFAULT 1,
  target_weekly_sets     INTEGER,
  round_count            INTEGER NOT NULL DEFAULT 0,
  status                 TEXT NOT NULL DEFAULT 'active', -- 'active' | 'archived'
  matrix_json            TEXT,
  validation_json        TEXT,
  source                 TEXT NOT NULL DEFAULT 'external_ai', -- 'external_ai' | 'manual'
  notes                  TEXT,
  created_at             TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at             TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_cycles_user_status ON training_cycles(user_id, status, updated_at DESC);

-- 7. 训练周期每日安排（D1..Dn + 休息日）
CREATE TABLE IF NOT EXISTS cycle_days (
  id                     INTEGER PRIMARY KEY AUTOINCREMENT,
  cycle_id               INTEGER NOT NULL REFERENCES training_cycles(id) ON DELETE CASCADE,
  day_index              INTEGER NOT NULL,
  day_type               TEXT NOT NULL DEFAULT 'train',  -- 'train' | 'rest'
  title                  TEXT NOT NULL,
  priority_muscles_json  TEXT,
  estimated_duration_min INTEGER,
  workout_plan_id        INTEGER REFERENCES workout_plans(id) ON DELETE SET NULL,
  UNIQUE(cycle_id, day_index)
);
CREATE INDEX IF NOT EXISTS idx_cycle_days_cycle ON cycle_days(cycle_id, day_index);
CREATE INDEX IF NOT EXISTS idx_cycle_days_plan  ON cycle_days(workout_plan_id);

-- 8. 每日恢复打卡日志（睡眠 / 压力 / 疲劳 / 酸痛 / 关节不适 / 额外有氧）
CREATE TABLE IF NOT EXISTS recovery_logs (
  user_id                TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  date                   TEXT NOT NULL,
  sleep_hours            REAL,
  sleep_quality          INTEGER,
  stress_level           INTEGER,
  fatigue_level          INTEGER,
  bodyweight_kg          REAL,
  soreness_json          TEXT,
  joint_discomfort_json  TEXT,
  cardio_note            TEXT,
  updated_at             TEXT NOT NULL DEFAULT (datetime('now')),
  PRIMARY KEY (user_id, date)
);
CREATE INDEX IF NOT EXISTS idx_recovery_user_date ON recovery_logs(user_id, date DESC);

-- 9. 3-4 周期动态调容日志（Case A/B/C/D/E）
CREATE TABLE IF NOT EXISTS cycle_adjustment_logs (
  id                     INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id                TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  cycle_id               INTEGER NOT NULL REFERENCES training_cycles(id) ON DELETE CASCADE,
  round_from             INTEGER,
  round_to               INTEGER,
  diagnosis_case         TEXT NOT NULL,               -- 'A' | 'B' | 'C' | 'D' | 'E'
  muscle                 TEXT NOT NULL,
  old_weekly_sets        INTEGER,
  new_weekly_sets        INTEGER,
  rationale              TEXT,
  created_at             TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_cal_user_cycle   ON cycle_adjustment_logs(user_id, cycle_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_cal_cycle_muscle ON cycle_adjustment_logs(cycle_id, muscle);
