-- UrbanSafe schema v2
-- 目标：把「基础数据」补齐到安全管理真正要用的字段，让后续所有工具都能直接引用。
--   1. 工程档案：建筑面积、工程造价、施工许可证号（危大工程、验收、文书都要引用）
--   2. 参建单位：资质等级、安全生产许可证号与有效期（分包资质审核是刚需）
--   3. 人员台账：证书类型（三类人员 / 特种作业）、工种、进场日期、在场状态
-- 说明：一律用 ALTER TABLE ADD COLUMN + NOT NULL DEFAULT，旧库可原地升级。

ALTER TABLE project ADD COLUMN build_area INTEGER NOT NULL DEFAULT 0;   -- 建筑面积，平方米
ALTER TABLE project ADD COLUMN invest_wan INTEGER NOT NULL DEFAULT 0;   -- 工程造价，万元
ALTER TABLE project ADD COLUMN permit_no  TEXT    NOT NULL DEFAULT '';  -- 施工许可证号

ALTER TABLE org ADD COLUMN qualification  TEXT NOT NULL DEFAULT '';     -- 资质等级/类别
ALTER TABLE org ADD COLUMN license_no     TEXT NOT NULL DEFAULT '';     -- 安全生产许可证号
ALTER TABLE org ADD COLUMN license_expire TEXT NOT NULL DEFAULT '';     -- 安许证有效期

ALTER TABLE person ADD COLUMN cert_type  TEXT NOT NULL DEFAULT '';      -- 证书类型：A/B/C 证、特种作业操作证…
ALTER TABLE person ADD COLUMN trade      TEXT NOT NULL DEFAULT '';      -- 工种/专业
ALTER TABLE person ADD COLUMN entry_date TEXT NOT NULL DEFAULT '';      -- 进场日期
ALTER TABLE person ADD COLUMN status     TEXT NOT NULL DEFAULT '在场';  -- 在场 / 退场

CREATE INDEX IF NOT EXISTS idx_org_project   ON org(project_id);
CREATE INDEX IF NOT EXISTS idx_person_project ON person(project_id);
CREATE INDEX IF NOT EXISTS idx_location_project ON location(project_id);