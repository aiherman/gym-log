-- ============================================================
-- Migration 002: 性能优化索引与用户统计快照缓存表
-- ============================================================

-- 1. 补齐线上已有但 schema_v2.sql 漏掉的索引
CREATE INDEX IF NOT EXISTS idx_as_am        ON action_sets(action_motion_id, data_order);
CREATE INDEX IF NOT EXISTS idx_as_user_date ON action_sets(user_id, date);

-- 2. 新增高频查询复合索引（消除全表/全用户扫描及临时排序）
CREATE INDEX IF NOT EXISTS idx_lg_user_train      ON load_groups(user_id, training_id, data_order);
CREATE INDEX IF NOT EXISTS idx_am_user_train      ON action_motions(user_id, training_id, data_order);
CREATE INDEX IF NOT EXISTS idx_am_user_motion_date ON action_motions(user_id, motion_id, date DESC);
CREATE INDEX IF NOT EXISTS idx_sess_user_start    ON sessions(user_id, start_time DESC);

-- 3. 用户维度统计与战况室快照缓存（写时失效 + 跨日自动过期）
CREATE TABLE IF NOT EXISTS user_analytics_cache (
  user_id             TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  cache_key           TEXT NOT NULL,
  payload_json        TEXT NOT NULL,
  computed_date       TEXT NOT NULL,
  updated_at          TEXT NOT NULL DEFAULT (datetime('now')),
  PRIMARY KEY (user_id, cache_key)
);
