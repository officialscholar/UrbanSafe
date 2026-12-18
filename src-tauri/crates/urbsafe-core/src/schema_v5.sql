-- UrbanSafe schema v5
-- 目标：
--   1. 隐患排查工具整体下线，hazard 表连同索引一起删除（用户要求「彻底删除隐患排查功能」）。
--   2. 新增「专职安全生产管理人员安全日志」（中国五冶集团表格）：
--      一天一条记录，字段与纸质表一一对应，隐患条目按 JSON 存在同一条记录里，
--      导出 PDF 时再展开成表格行。
-- 说明：DROP 只影响隐患数据（该模块已下线）；其余表原地不动，旧库可平滑升级。

DROP TABLE IF EXISTS hazard;

CREATE TABLE IF NOT EXISTS safety_log (
  id              TEXT PRIMARY KEY,
  project_id      TEXT NOT NULL REFERENCES project(id) ON DELETE CASCADE,
  log_date        TEXT NOT NULL,                    -- 日志日期 YYYY-MM-DD，同工程同一天唯一
  weather         TEXT NOT NULL DEFAULT '',         -- 天气状况
  work_content    TEXT NOT NULL DEFAULT '',         -- 当日施工主要部位、施工内容和作业人数
  main_risk       TEXT NOT NULL DEFAULT '',         -- 当日主要安全生产风险
  activity        TEXT NOT NULL DEFAULT '',         -- 当日安全活动情况
  check_site      TEXT NOT NULL DEFAULT '',         -- 施工现场安全生产检查情况
  check_major     TEXT NOT NULL DEFAULT '',         -- 危险性较大工程安全专项施工方案实施情况
  check_machine   TEXT NOT NULL DEFAULT '',         -- 机械设备、临时施工用电、消防安全检查情况
  check_violation TEXT NOT NULL DEFAULT '',         -- 现场作业人员违规违章行为纠正或查处情况
  check_hazard    TEXT NOT NULL DEFAULT '',         -- 重大事故隐患排查治理情况
  signer          TEXT NOT NULL DEFAULT '',         -- 专职安全员签名
  items_json      TEXT NOT NULL DEFAULT '[]',       -- 当日检查需限期整改的安全隐患一览表
  created_at      TEXT NOT NULL DEFAULT (datetime('now', 'localtime')),
  updated_at      TEXT NOT NULL DEFAULT (datetime('now', 'localtime')),
  UNIQUE (project_id, log_date)
);

CREATE INDEX IF NOT EXISTS idx_safety_log_project_date ON safety_log(project_id, log_date);