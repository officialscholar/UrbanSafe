-- UrbanSafe schema v8
-- 安全违约处罚单：按公司标准表《中国五冶 项目管理表格 · 安全违约处罚单》开具，
-- 一件违约一条记录，导出 Word / PDF 两版，版式与纸质表一致。
-- 设计要点：
--   * 一张单一行的快照数据（项目名称、责任单位、项目经理、检查人员都存文本），
--     这样基础数据以后改名，历史单据仍是当时那张纸上的样子；
--   * 事由是多条编号条款，照片最多两张，都存 JSON 文本，进库不再找文件；
--   * 收款账户做成预设表，一次维护、开单时点一下带入，也可以只改这一张；
--   * 企业 Logo 是按工程存的配置项，换单位不用改程序。

CREATE TABLE IF NOT EXISTS penalty (
  id            TEXT PRIMARY KEY,
  project_id    TEXT NOT NULL REFERENCES project(id) ON DELETE CASCADE,
  serial        TEXT NOT NULL,                    -- 表格编号 WY-AQ-20261210-01
  occur_date    TEXT NOT NULL,                    -- 违约日期 YYYY-MM-DD
  occur_time    TEXT NOT NULL DEFAULT '',         -- 违约时间 HH:MM
  project_name  TEXT NOT NULL DEFAULT '',         -- 项目名称快照
  unit          TEXT NOT NULL DEFAULT '',         -- 责任单位（班组/分包）
  manager       TEXT NOT NULL DEFAULT '',         -- 项目经理
  inspector     TEXT NOT NULL DEFAULT '',         -- 检查人员
  amount        INTEGER NOT NULL DEFAULT 0,       -- 罚款金额（元）
  reasons_json  TEXT NOT NULL DEFAULT '[]',       -- 罚款事由，字符串数组，导出自动编号
  photos_json   TEXT NOT NULL DEFAULT '[]',       -- 现场照片 data URL 数组（最多 2 张）
  account_name  TEXT NOT NULL DEFAULT '',         -- 收款账户名称
  account_no    TEXT NOT NULL DEFAULT '',         -- 账户信息（账号）
  account_bank  TEXT NOT NULL DEFAULT '',         -- 开户行
  created_at    TEXT NOT NULL DEFAULT (datetime('now', 'localtime')),
  updated_at    TEXT NOT NULL DEFAULT (datetime('now', 'localtime')),
  UNIQUE (project_id, serial)
);

CREATE INDEX IF NOT EXISTS idx_penalty_project_date ON penalty(project_id, occur_date);

CREATE TABLE IF NOT EXISTS penalty_account (
  id            TEXT PRIMARY KEY,
  project_id    TEXT NOT NULL REFERENCES project(id) ON DELETE CASCADE,
  account_name  TEXT NOT NULL DEFAULT '',
  account_no    TEXT NOT NULL DEFAULT '',
  bank          TEXT NOT NULL DEFAULT '',
  sort          INTEGER NOT NULL DEFAULT 0,
  created_at    TEXT NOT NULL DEFAULT (datetime('now', 'localtime'))
);

CREATE INDEX IF NOT EXISTS idx_penalty_account_project ON penalty_account(project_id, sort);

CREATE TABLE IF NOT EXISTS penalty_config (
  project_id  TEXT PRIMARY KEY REFERENCES project(id) ON DELETE CASCADE,
  logo        TEXT NOT NULL DEFAULT '',           -- PNG data URL，空 = 用内置默认 Logo
  updated_at  TEXT NOT NULL DEFAULT (datetime('now', 'localtime'))
);