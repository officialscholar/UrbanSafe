-- UrbanSafe 数据底座 schema v1
-- 约定：
--   * 主键统一 TEXT（应用层生成，便于离线合并与跨设备同步）
--   * 日期统一 TEXT（ISO 8601，YYYY-MM-DD 或带时间）
--   * 金额统一 INTEGER（分），避免浮点误差
--   * 所有工具共享 project / org / person / location / attachment 五张基础表

CREATE TABLE IF NOT EXISTS project (
  id              TEXT PRIMARY KEY,
  name            TEXT NOT NULL,
  code            TEXT NOT NULL UNIQUE,
  category        TEXT NOT NULL DEFAULT '',
  address         TEXT NOT NULL DEFAULT '',
  owner_org       TEXT NOT NULL DEFAULT '',
  contractor_org  TEXT NOT NULL DEFAULT '',
  supervisor_org  TEXT NOT NULL DEFAULT '',
  start_date      TEXT NOT NULL DEFAULT '',
  end_date        TEXT NOT NULL DEFAULT '',
  status          TEXT NOT NULL DEFAULT '在建',
  created_at      TEXT NOT NULL DEFAULT (datetime('now', 'localtime'))
);

CREATE TABLE IF NOT EXISTS org (
  id          TEXT PRIMARY KEY,
  project_id  TEXT NOT NULL REFERENCES project(id) ON DELETE CASCADE,
  name        TEXT NOT NULL,
  kind        TEXT NOT NULL DEFAULT '',      -- 建设/施工/监理/分包/租赁
  contact     TEXT NOT NULL DEFAULT '',
  phone       TEXT NOT NULL DEFAULT ''
);

CREATE TABLE IF NOT EXISTS person (
  id            TEXT PRIMARY KEY,
  project_id    TEXT NOT NULL REFERENCES project(id) ON DELETE CASCADE,
  org_id        TEXT REFERENCES org(id) ON DELETE SET NULL,
  name          TEXT NOT NULL,
  role          TEXT NOT NULL DEFAULT '',
  phone         TEXT NOT NULL DEFAULT '',
  cert_no       TEXT NOT NULL DEFAULT '',
  cert_expire   TEXT NOT NULL DEFAULT ''
);

CREATE TABLE IF NOT EXISTS location (
  id          TEXT PRIMARY KEY,
  project_id  TEXT NOT NULL REFERENCES project(id) ON DELETE CASCADE,
  parent_id   TEXT REFERENCES location(id) ON DELETE CASCADE,
  name        TEXT NOT NULL,
  kind        TEXT NOT NULL DEFAULT ''       -- 单体/楼层/部位/区域
);

CREATE TABLE IF NOT EXISTS attachment (
  id          TEXT PRIMARY KEY,
  project_id  TEXT NOT NULL REFERENCES project(id) ON DELETE CASCADE,
  owner_type  TEXT NOT NULL,                 -- hazard / inspection / document ...
  owner_id    TEXT NOT NULL,
  file_name   TEXT NOT NULL,
  rel_path    TEXT NOT NULL,
  mime        TEXT NOT NULL DEFAULT '',
  size        INTEGER NOT NULL DEFAULT 0,
  sha256      TEXT NOT NULL DEFAULT '',
  created_at  TEXT NOT NULL DEFAULT (datetime('now', 'localtime'))
);

CREATE INDEX IF NOT EXISTS idx_attachment_owner ON attachment(owner_type, owner_id);

-- 工具级 KV：各工具自己的界面状态（筛选条件、列宽、上次打开的页签）
CREATE TABLE IF NOT EXISTS tool_state (
  tool_id     TEXT NOT NULL,
  key         TEXT NOT NULL,
  value       TEXT NOT NULL DEFAULT '',
  updated_at  TEXT NOT NULL DEFAULT (datetime('now', 'localtime')),
  PRIMARY KEY (tool_id, key)
);

-- ===== 工具：隐患排查 =====
CREATE TABLE IF NOT EXISTS hazard (
  id                TEXT PRIMARY KEY,
  project_id        TEXT NOT NULL REFERENCES project(id) ON DELETE CASCADE,
  code              TEXT NOT NULL,
  found_at          TEXT NOT NULL,
  location          TEXT NOT NULL,
  location_id       TEXT REFERENCES location(id) ON DELETE SET NULL,
  category          TEXT NOT NULL,
  level             TEXT NOT NULL,            -- 一般 / 较大 / 重大
  description       TEXT NOT NULL,
  measure           TEXT NOT NULL DEFAULT '',
  responsible_org   TEXT NOT NULL DEFAULT '',
  responsible_oid   TEXT REFERENCES org(id) ON DELETE SET NULL,
  responsible_person TEXT NOT NULL DEFAULT '',
  deadline          TEXT NOT NULL,
  status            TEXT NOT NULL,            -- 待整改 / 整改中 / 已整改 / 已复查
  created_at        TEXT NOT NULL DEFAULT (datetime('now', 'localtime')),
  updated_at        TEXT NOT NULL DEFAULT (datetime('now', 'localtime')),
  UNIQUE (project_id, code)
);

CREATE INDEX IF NOT EXISTS idx_hazard_project_status ON hazard(project_id, status);
CREATE INDEX IF NOT EXISTS idx_hazard_deadline ON hazard(deadline);
CREATE INDEX IF NOT EXISTS idx_hazard_location ON hazard(location_id);

-- 初始化示例工程（首次启动即有可用上下文）
INSERT INTO project (id, name, code, category, address, owner_org, contractor_org, supervisor_org, start_date, end_date, status)
VALUES ('prj-001', '示例：市政道路及安置房工程', 'DZ-2026-017', '房屋建筑 + 市政', '四川省示例市通川区', '示例建设单位', '示例施工单位', '示例监理单位', '2026-03-01', '2027-10-30', '在建')
ON CONFLICT(id) DO NOTHING;