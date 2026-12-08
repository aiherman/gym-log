-- ============================================================
-- gym-log v2 schema：多租户 + 原生 API 字段结构
-- 迁移目标：D1 (gym-log)
--
-- 设计原则：
--   1. 动作库 exercises 全局共享（motionId 主键）
--   2. 训练数据按 user_id 分区
--   3. 完全对齐超猩 API 原生 4 层结构：
--      session -> module -> load_group -> action_motion -> action_set
--   4. rm/times/second/interval 保留原生字段，不再字符串解析
-- ============================================================

-- ========== 用户系统 ==========

CREATE TABLE IF NOT EXISTS users (
  id                  TEXT PRIMARY KEY,            -- uuid
  email               TEXT NOT NULL UNIQUE,
  display_name        TEXT,
  password_hash       TEXT NOT NULL,               -- PBKDF2/Argon2id
  password_salt       TEXT NOT NULL,
  role                TEXT NOT NULL DEFAULT 'user', -- 'admin' | 'user'
  smc_user_id         INTEGER,                     -- 超猩内部 user id（whoami 返回）
  smc_avatar_url      TEXT,
  created_at          TEXT NOT NULL DEFAULT (datetime('now')),
  last_login_at       TEXT,
  is_active           INTEGER NOT NULL DEFAULT 1,
  invited_by          TEXT REFERENCES users(id),
  plan                TEXT NOT NULL DEFAULT 'free', -- free / pro（预留）
  invite_quota        INTEGER NOT NULL DEFAULT 1,   -- 普通用户可发的邀请码总额度（admin 走无限逻辑）
  auto_sync_enabled   INTEGER NOT NULL DEFAULT 0,   -- 0=关闭 1=开启每日自动同步
  last_auto_sync_at   TEXT
);
CREATE INDEX IF NOT EXISTS idx_users_email ON users(email);
CREATE INDEX IF NOT EXISTS idx_users_smc   ON users(smc_user_id);
CREATE INDEX IF NOT EXISTS idx_users_role  ON users(role);

CREATE TABLE IF NOT EXISTS invite_codes (
  code                TEXT PRIMARY KEY,
  created_by          TEXT REFERENCES users(id),
  used_by             TEXT REFERENCES users(id),
  used_at             TEXT,
  expires_at          TEXT,
  note                TEXT,
  created_at          TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_invite_used ON invite_codes(used_by);

CREATE TABLE IF NOT EXISTS auth_sessions (
  token               TEXT PRIMARY KEY,            -- random 32 bytes hex
  user_id             TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at          TEXT NOT NULL DEFAULT (datetime('now')),
  expires_at          TEXT NOT NULL,
  user_agent          TEXT,
  ip                  TEXT
);
CREATE INDEX IF NOT EXISTS idx_authsess_user ON auth_sessions(user_id);
CREATE INDEX IF NOT EXISTS idx_authsess_exp  ON auth_sessions(expires_at);

-- 超猩 token 加密存储
CREATE TABLE IF NOT EXISTS smc_credentials (
  user_id             TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  ciphertext          TEXT NOT NULL,               -- base64(AES-GCM(token))
  iv                  TEXT NOT NULL,               -- base64(iv)
  key_version         INTEGER NOT NULL DEFAULT 1,
  smc_user_id         INTEGER,                     -- 冗余，便于校验
  scopes              TEXT,                        -- JSON: whoami 返回的 authScopes
  authorized_at       INTEGER,                     -- 超猩授权时间戳
  last_used_at        INTEGER,                     -- 冗余
  updated_at          TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS sync_jobs (
  id                  INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id             TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  kind                TEXT NOT NULL,               -- 'full' | 'incremental'
  status              TEXT NOT NULL DEFAULT 'running', -- running/success/failed
  started_at          TEXT NOT NULL DEFAULT (datetime('now')),
  finished_at         TEXT,
  error               TEXT,
  months_scanned      INTEGER DEFAULT 0,
  new_sessions        INTEGER DEFAULT 0,
  updated_sessions    INTEGER DEFAULT 0,
  new_exercises       INTEGER DEFAULT 0
);
CREATE INDEX IF NOT EXISTS idx_syncjobs_user ON sync_jobs(user_id, started_at DESC);

CREATE TABLE IF NOT EXISTS sync_job_progress (
  job_id              INTEGER PRIMARY KEY REFERENCES sync_jobs(id) ON DELETE CASCADE,
  data                TEXT NOT NULL
);


-- ========== 动作库（全局共享）==========

CREATE TABLE IF NOT EXISTS exercises (
  motion_id           INTEGER PRIMARY KEY,         -- 来自超猩 motionId
  name                TEXT NOT NULL,
  image_origin        TEXT,                        -- 超猩原图 URL
  image               TEXT,                        -- 代理后 URL (img-worker)
  unit                TEXT,                        -- 'SECOND' | 'TIMES'
  root_id             INTEGER,                     -- 超猩内部分类
  -- 统计（全局，跨用户）
  first_seen_date     TEXT,
  last_seen_date      TEXT,
  total_occurrences   INTEGER NOT NULL DEFAULT 0,
  -- LLM 打标
  primary_muscles     TEXT,                        -- JSON array
  secondary_muscles   TEXT,                        -- JSON array
  equipment           TEXT,                        -- JSON array
  movement_pattern    TEXT,
  category            TEXT,
  difficulty          INTEGER,
  unilateral          INTEGER DEFAULT 0,
  labeled_at          TEXT,
  -- 生物力学 / 恢复成本 / 自定义动作扩展
  muscle_length_bias    TEXT,                        -- 'lengthened' | 'mid' | 'shortened' | 'mixed'
  resistance_profile    TEXT,                        -- 'descending' | 'constant' | 'ascending' | 'nonlinear'
  profile_estimated     INTEGER NOT NULL DEFAULT 1,  -- 缺具体器械结构时为估计值
  recovery_cost_tier    TEXT,                        -- 'low' | 'medium' | 'high'
  fatigue_factors_json  TEXT,                        -- JSON: 轴向负荷/关节负担/稳定性/局部损伤
  indirect_weights_json TEXT,                        -- JSON: 覆盖默认 0.5 间接刺激权重
  is_custom             INTEGER NOT NULL DEFAULT 0,  -- 0=系统/超猩动作 1=用户自建动作
  created_by_user_id    TEXT,
  -- 元数据
  created_at          TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at          TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_ex_name          ON exercises(name);
CREATE INDEX IF NOT EXISTS idx_ex_labeled       ON exercises(labeled_at);
CREATE INDEX IF NOT EXISTS idx_ex_category      ON exercises(category);
CREATE INDEX IF NOT EXISTS idx_ex_pattern       ON exercises(movement_pattern);
CREATE INDEX IF NOT EXISTS idx_ex_custom_user   ON exercises(is_custom, created_by_user_id);
CREATE INDEX IF NOT EXISTS idx_ex_recovery_tier ON exercises(recovery_cost_tier);


-- ========== 训练记录（按 user 分区）==========

CREATE TABLE IF NOT EXISTS sessions (
  -- 联合主键：不同用户可能有相同 training_id（保险起见）
  training_id         INTEGER NOT NULL,
  user_id             TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  -- list 字段
  start_time          TEXT NOT NULL,
  end_time            TEXT,
  date                TEXT NOT NULL,               -- YYYY-MM-DD
  month               TEXT NOT NULL,               -- YYYY-MM
  box_name            TEXT,
  class_name          TEXT,
  trainer             TEXT,                        -- trainerStageName
  training_type       INTEGER,                     -- 1=团课 3=私教（保留数字）
  training_type_label TEXT,                        -- '团体课' / '私教'
  order_type          INTEGER,                     -- 4=团课 20=私教
  order_id            TEXT,
  checkin             INTEGER,                     -- 0=未签到 1=已签到
  -- detail 字段（仅私教有）
  has_detail          INTEGER NOT NULL DEFAULT 0,
  plan_id             INTEGER,
  plan_title          TEXT,
  plan_image          TEXT,
  plan_series         TEXT,                        -- 从 title 解析
  plan_goal           TEXT,
  plan_part           TEXT,
  plan_load_type      TEXT,
  plan_training_stage INTEGER,
  plan_training_total INTEGER,
  plan_finish_count   INTEGER,
  detail_photo        TEXT,
  -- 训练周期与体感反馈扩展
  cycle_id            INTEGER,
  cycle_day_index     INTEGER,
  cycle_round         INTEGER,
  readiness_json      TEXT,
  post_feedback_json  TEXT,
  -- 元数据
  raw_detail_json     TEXT,                        -- 原始 detail 备份（可查错）
  source              TEXT NOT NULL DEFAULT 'smc-api', -- 'smc-api' | 'self-runner' | 'self-manual' | 'manual' | 'legacy'
  synced_at           TEXT NOT NULL DEFAULT (datetime('now')),
  PRIMARY KEY (user_id, training_id)
);
CREATE INDEX IF NOT EXISTS idx_sess_user_date  ON sessions(user_id, date DESC);
CREATE INDEX IF NOT EXISTS idx_sess_user_start ON sessions(user_id, start_time DESC);
CREATE INDEX IF NOT EXISTS idx_sess_user_month ON sessions(user_id, month);
CREATE INDEX IF NOT EXISTS idx_sess_type       ON sessions(user_id, training_type);
CREATE INDEX IF NOT EXISTS idx_sess_user_cycle ON sessions(user_id, cycle_id, cycle_round, cycle_day_index);

CREATE TABLE IF NOT EXISTS session_body_load (
  user_id             TEXT NOT NULL,
  training_id         INTEGER NOT NULL,
  body_part           TEXT NOT NULL,
  level               TEXT NOT NULL,               -- high / mid / low
  PRIMARY KEY (user_id, training_id, body_part),
  FOREIGN KEY (user_id, training_id) REFERENCES sessions(user_id, training_id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS idx_bl_user_part ON session_body_load(user_id, body_part);

-- 模块层
CREATE TABLE IF NOT EXISTS modules (
  id                  INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id             TEXT NOT NULL,
  training_id         INTEGER NOT NULL,
  data_order          INTEGER NOT NULL,
  module_name         TEXT NOT NULL,               -- '训练准备' / '神经肌肉激活' / ...
  required            INTEGER,
  training_total_num  INTEGER,
  FOREIGN KEY (user_id, training_id) REFERENCES sessions(user_id, training_id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS idx_mod_user_train ON modules(user_id, training_id, data_order);

-- Load 分组层（原生 loadList）
CREATE TABLE IF NOT EXISTS load_groups (
  id                  INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id             TEXT NOT NULL,
  training_id         INTEGER NOT NULL,
  module_id           INTEGER NOT NULL REFERENCES modules(id) ON DELETE CASCADE,
  data_order          INTEGER NOT NULL,
  show_order          INTEGER,
  load_type           TEXT,                        -- 'Horizontal' 等
  org_type            TEXT,
  group_name          TEXT,                        -- '柔韧性-SMR' / '抗阻力元素' 等
  required            INTEGER,
  disabled            INTEGER
);
CREATE INDEX IF NOT EXISTS idx_lg_module     ON load_groups(module_id, data_order);
CREATE INDEX IF NOT EXISTS idx_lg_user_train ON load_groups(user_id, training_id, data_order);

-- 动作实例层（原生 actionMotionList）
CREATE TABLE IF NOT EXISTS action_motions (
  id                  INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id             TEXT NOT NULL,
  training_id         INTEGER NOT NULL,
  module_id           INTEGER NOT NULL,
  load_group_id       INTEGER NOT NULL REFERENCES load_groups(id) ON DELETE CASCADE,
  motion_id           INTEGER NOT NULL REFERENCES exercises(motion_id),
  data_order          INTEGER NOT NULL,
  show_order          INTEGER,
  required            INTEGER,
  description         TEXT,
  -- 冗余：便于筛选/统计
  date                TEXT NOT NULL,
  -- 汇总：便于查询"该动作本次最大重量"
  max_rm_kg           REAL,
  max_reps            INTEGER,
  first_set_interval  TEXT
);
CREATE INDEX IF NOT EXISTS idx_am_load             ON action_motions(load_group_id, data_order);
CREATE INDEX IF NOT EXISTS idx_am_motion           ON action_motions(user_id, motion_id);
CREATE INDEX IF NOT EXISTS idx_am_user_motion_date ON action_motions(user_id, motion_id, date DESC);
CREATE INDEX IF NOT EXISTS idx_am_user_train       ON action_motions(user_id, training_id, data_order);
CREATE INDEX IF NOT EXISTS idx_am_date             ON action_motions(user_id, date);

-- 组次层（原生 actionList）
CREATE TABLE IF NOT EXISTS action_sets (
  id                  INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id             TEXT NOT NULL,
  action_motion_id    INTEGER NOT NULL REFERENCES action_motions(id) ON DELETE CASCADE,
  motion_id           INTEGER NOT NULL,            -- 冗余，便于跨 session 聚合
  data_order          INTEGER NOT NULL,
  required            INTEGER,
  alternate           INTEGER,                     -- 是否左右轮换
  rm_kg               REAL,                        -- rm 字段，nullable
  times               INTEGER,                     -- times 字段，nullable
  second              INTEGER,                     -- second 字段，nullable（保持类）
  interval_raw        TEXT,                        -- '60-90'
  interval_min_s      INTEGER,
  interval_max_s      INTEGER,
  date                TEXT NOT NULL,               -- 冗余便于按天聚合
  set_type            TEXT NOT NULL DEFAULT 'working', -- 'working' | 'warmup' | 'dropset' | 'superset' | 'other'
  rir                 REAL,
  technique_tag       TEXT
);
CREATE INDEX IF NOT EXISTS idx_as_am             ON action_sets(action_motion_id, data_order);
CREATE INDEX IF NOT EXISTS idx_as_motion         ON action_sets(motion_id, date);
CREATE INDEX IF NOT EXISTS idx_as_user_date      ON action_sets(user_id, date);
CREATE INDEX IF NOT EXISTS idx_as_user_motion    ON action_sets(user_id, motion_id, date);
CREATE INDEX IF NOT EXISTS idx_as_user_type_date ON action_sets(user_id, set_type, date);


-- ========== 训练计划 ==========

CREATE TABLE IF NOT EXISTS workout_plans (
  id                  INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id             TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  name                TEXT NOT NULL,
  stage               TEXT,
  stage_name          TEXT,
  goal_parts          TEXT,                        -- JSON array
  duration_min        INTEGER,
  source              TEXT NOT NULL DEFAULT 'ai',  -- 'ai' | 'from_session' | 'from_share'
  reasoning           TEXT,
  modules_json        TEXT NOT NULL,               -- JSON array
  favorite            INTEGER NOT NULL DEFAULT 0,
  last_used_at        TEXT,
  use_count           INTEGER NOT NULL DEFAULT 0,
  created_at          TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at          TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_plans_user ON workout_plans(user_id, favorite DESC, updated_at DESC);


-- ========== 分享（跨用户可见） ==========

CREATE TABLE IF NOT EXISTS shared_items (
  id                  INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id             TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE, -- 发布者
  kind                TEXT NOT NULL,                                        -- 'pt_session' | 'self_training' | 'group_class'
  training_id         INTEGER,                                              -- 关联 session（可为 null）
  title               TEXT NOT NULL,
  description         TEXT,                                                 -- 用户推荐语
  -- 快照字段（避免 session 被删后失效）
  class_name          TEXT,
  trainer             TEXT,
  box_name            TEXT,
  plan_title          TEXT,
  plan_series         TEXT,
  plan_part           TEXT,
  session_date        TEXT,
  -- 统计
  view_count          INTEGER NOT NULL DEFAULT 0,
  save_count          INTEGER NOT NULL DEFAULT 0,
  is_deleted          INTEGER NOT NULL DEFAULT 0,
  created_at          TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at          TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_shared_kind ON shared_items(kind, is_deleted, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_shared_user ON shared_items(user_id, is_deleted, created_at DESC);


-- ========== 用户统计与战况室快照缓存 ==========

CREATE TABLE IF NOT EXISTS user_analytics_cache (
  user_id             TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  cache_key           TEXT NOT NULL,
  payload_json        TEXT NOT NULL,
  computed_date       TEXT NOT NULL,
  updated_at          TEXT NOT NULL DEFAULT (datetime('now')),
  PRIMARY KEY (user_id, cache_key)
);


-- ========== 自然健身容量切割：训练者画像、动作偏好、周期与恢复 ==========

CREATE TABLE IF NOT EXISTS user_training_profiles (
  user_id                TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  basics_json            TEXT,
  stage_json             TEXT,
  schedule_json          TEXT,
  muscle_priorities_json TEXT,
  updated_at             TEXT NOT NULL DEFAULT (datetime('now'))
);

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


-- ========== 视图：常用聚合 ==========

CREATE VIEW IF NOT EXISTS v_user_exercise_pr AS
SELECT
  user_id,
  motion_id,
  MAX(rm_kg) AS max_rm_kg,
  COUNT(DISTINCT date) AS practiced_days,
  MAX(date) AS last_practiced_date
FROM action_sets
WHERE rm_kg IS NOT NULL
GROUP BY user_id, motion_id;
