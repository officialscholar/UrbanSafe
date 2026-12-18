-- UrbanSafe schema v6
-- 新增「作业班组」台账：安全日志里的「作业人数」「班前教育」「交底对象」都要落到具体班组，
-- 因此把班组提升为底座级数据，与单位、人员、部位并列。
-- 设计要点：
--   * 班组挂在工程下，可归属某个参建单位（劳务/专业分包），单位删除时班组保留、org_id 置空；
--   * 一个班组一条记录，负责人、负责人电话、当前总人数是安全检查最常用的三个字段，单独成列；
--   * headcount 存「当前在场人数」，人员进退场后在这里改数字，不必逐人重算。

CREATE TABLE IF NOT EXISTS crew (
  id          TEXT PRIMARY KEY,
  project_id  TEXT NOT NULL REFERENCES project(id) ON DELETE CASCADE,
  name        TEXT NOT NULL,                     -- 班组名称：木工一班、钢筋班、架子班…
  trade       TEXT NOT NULL DEFAULT '',          -- 班组类别/工种：木工、钢筋工、混凝土工…
  org_id      TEXT REFERENCES org(id) ON DELETE SET NULL,  -- 所属单位（劳务/专业分包）
  leader      TEXT NOT NULL DEFAULT '',          -- 班组负责人
  phone       TEXT NOT NULL DEFAULT '',          -- 负责人电话
  headcount   INTEGER NOT NULL DEFAULT 0,        -- 当前总人数（在场）
  entry_date  TEXT NOT NULL DEFAULT '',          -- 进场日期 YYYY-MM-DD
  status      TEXT NOT NULL DEFAULT '在场',      -- 在场 / 退场
  created_at  TEXT NOT NULL DEFAULT (datetime('now', 'localtime'))
);

CREATE INDEX IF NOT EXISTS idx_crew_project_trade ON crew(project_id, trade);
CREATE INDEX IF NOT EXISTS idx_crew_org ON crew(org_id);