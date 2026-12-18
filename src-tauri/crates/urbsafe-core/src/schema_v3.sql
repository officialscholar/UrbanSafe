-- UrbanSafe schema v3
-- 目标：工程生命周期管理——竣工/停工的工程归档收起，不再出现在切换列表的常用区；
--       废弃工程可直接删除（级联清掉单位/人员/部位/隐患）。
-- 说明：仍然只用 ALTER TABLE ADD COLUMN，旧库原地升级。

ALTER TABLE project ADD COLUMN archived INTEGER NOT NULL DEFAULT 0;   -- 0 在用 / 1 已归档

CREATE INDEX IF NOT EXISTS idx_project_archived ON project(archived);