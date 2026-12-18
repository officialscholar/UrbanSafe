-- UrbanSafe schema v10
-- 检查记录：一次安全检查一条记录，按公司三张表出文书
--   ① 安全检查记录表 ② 施工（生产）现场隐患整改通知书 ③ 整改回复
-- 设计要点：
--   * 主表存这次检查的全部要素（检查类型、内容、人员、记录、处理意见、整改情况），
--     单位名称 / 工程名称 / 人员都存文本快照，基础数据改名不影响历史文书；
--   * 隐患明细单独一张表，一条隐患一行（部位 + 情况 + 整改前/后照片），
--     通知书与回复单都按它逐条出；
--   * 照片一律 data URL 存库，不依赖外部文件。

CREATE TABLE IF NOT EXISTS inspection (
  id             TEXT PRIMARY KEY,
  project_id     TEXT NOT NULL REFERENCES project(id) ON DELETE CASCADE,
  serial         TEXT NOT NULL DEFAULT '',          -- 编号 JC-AQ-20261204-01
  check_date     TEXT NOT NULL,                     -- 检查日期 YYYY-MM-DD
  check_time     TEXT NOT NULL DEFAULT '',          -- 检查时间 HH:MM
  check_types    TEXT NOT NULL DEFAULT '[]',        -- 检查类型，字符串数组
  contents       TEXT NOT NULL DEFAULT '[]',        -- 检查内容勾选项，字符串数组
  content_other  TEXT NOT NULL DEFAULT '',          -- 检查内容「其他」的自填文字
  org_name       TEXT NOT NULL DEFAULT '',          -- 单位名称（受检/施工单位）
  project_name   TEXT NOT NULL DEFAULT '',          -- 工程名称快照
  persons        TEXT NOT NULL DEFAULT '[]',        -- 参加检查人员，字符串数组
  record_text    TEXT NOT NULL DEFAULT '',          -- 检查记录，一行一条
  opinion        TEXT NOT NULL DEFAULT '',          -- 处理意见
  rectify        TEXT NOT NULL DEFAULT '',          -- 隐患整改情况
  photos_json    TEXT NOT NULL DEFAULT '[]',        -- 检查过程照片 data URL（最多 2 张）
  resp_unit      TEXT NOT NULL DEFAULT '',          -- 通知书「受检单位」
  issue_dept     TEXT NOT NULL DEFAULT '',          -- 签发部门
  issuer         TEXT NOT NULL DEFAULT '',          -- 签发人
  rectify_days   INTEGER NOT NULL DEFAULT 2,        -- 整改期限（天）
  fine_per_item  INTEGER NOT NULL DEFAULT 500,      -- 逾期罚款（元/条）
  verifier       TEXT NOT NULL DEFAULT '',          -- 验证人
  rectifier      TEXT NOT NULL DEFAULT '',          -- 整改责任人
  supervisor     TEXT NOT NULL DEFAULT '',          -- 督办人
  manager        TEXT NOT NULL DEFAULT '',          -- 项目经理
  created_at     TEXT NOT NULL DEFAULT (datetime('now', 'localtime')),
  updated_at     TEXT NOT NULL DEFAULT (datetime('now', 'localtime')),
  UNIQUE (project_id, serial)
);

CREATE INDEX IF NOT EXISTS idx_inspection_project_date ON inspection(project_id, check_date);

CREATE TABLE IF NOT EXISTS inspection_hazard (
  id             TEXT PRIMARY KEY,
  inspection_id  TEXT NOT NULL REFERENCES inspection(id) ON DELETE CASCADE,
  sort           INTEGER NOT NULL DEFAULT 0,        -- 序号，导出按它排
  location       TEXT NOT NULL DEFAULT '',          -- 部位
  detail         TEXT NOT NULL DEFAULT '',          -- 隐患情况
  before_photo   TEXT NOT NULL DEFAULT '',          -- 整改前照片 data URL
  after_photo    TEXT NOT NULL DEFAULT ''           -- 整改后照片 data URL
);

CREATE INDEX IF NOT EXISTS idx_inspection_hazard ON inspection_hazard(inspection_id, sort);