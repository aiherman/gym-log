-- ============================================================
-- Migration 001: 对齐 schema_v2.sql 与线上代码实际使用的表/列
-- 注意：若线上库已手动执行过 ALTER TABLE users ADD COLUMN ...，
--       执行本文件时请跳过已存在的列变更（SQLite 不支持 ADD COLUMN IF NOT EXISTS）。
-- ============================================================

-- 1. users 表补充自动同步字段（线上若已存在请跳过对应语句）
ALTER TABLE users ADD COLUMN auto_sync_enabled INTEGER NOT NULL DEFAULT 0;
ALTER TABLE users ADD COLUMN last_auto_sync_at TEXT;

-- 2. 同步任务进度表（原由代码运行时 CREATE TABLE IF NOT EXISTS 兜底）
CREATE TABLE IF NOT EXISTS sync_job_progress (
  job_id              INTEGER PRIMARY KEY REFERENCES sync_jobs(id) ON DELETE CASCADE,
  data                TEXT NOT NULL
);

-- 3. 训练计划表
CREATE TABLE IF NOT EXISTS workout_plans (
  id                  INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id             TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  name                TEXT NOT NULL,
  stage               TEXT,
  stage_name          TEXT,
  goal_parts          TEXT,
  duration_min        INTEGER,
  source              TEXT NOT NULL DEFAULT 'ai',
  reasoning           TEXT,
  modules_json        TEXT NOT NULL,
  favorite            INTEGER NOT NULL DEFAULT 0,
  last_used_at        TEXT,
  use_count           INTEGER NOT NULL DEFAULT 0,
  created_at          TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at          TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_plans_user ON workout_plans(user_id, favorite DESC, updated_at DESC);
