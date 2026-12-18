-- UrbanSafe schema v4
-- 目标：人员台账按实名制管理补齐身份信息——身份证号、身份证地址、年龄、民族；
--       同时给 person.org_id 建索引，支持「按业主 → 监理 → 施工单位」归堆排序。
-- 说明：仍然只用 ALTER TABLE ADD COLUMN + NOT NULL DEFAULT，旧库原地升级，不丢数据。

ALTER TABLE person ADD COLUMN id_card_no TEXT    NOT NULL DEFAULT '';  -- 身份证号码（15/18 位）
ALTER TABLE person ADD COLUMN id_address TEXT    NOT NULL DEFAULT '';  -- 身份证地址
ALTER TABLE person ADD COLUMN age        INTEGER NOT NULL DEFAULT 0;   -- 年龄（0 表示未登记）
ALTER TABLE person ADD COLUMN ethnicity  TEXT    NOT NULL DEFAULT '';  -- 民族

CREATE INDEX IF NOT EXISTS idx_person_org ON person(org_id);