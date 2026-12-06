-- 为 action_sets 补充高频查询索引，避免按 action_motion_id 或 (user_id, date) 查询时触发全表扫描
CREATE INDEX IF NOT EXISTS idx_as_am ON action_sets(action_motion_id, data_order);
CREATE INDEX IF NOT EXISTS idx_as_user_date ON action_sets(user_id, date);
