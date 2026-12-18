-- v9：单证抬头允许自定义
-- 空字符串 = 用内置的「中国五冶  项目管理表格」，导出时由 get_config 兜底，
-- 所以老库升级后行为不变，用户改过才落库。

ALTER TABLE penalty_config ADD COLUMN header TEXT NOT NULL DEFAULT '';