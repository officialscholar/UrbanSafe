-- v27：工程档案补齐「工程概况表」要用的字段。
-- 五方责任主体原来只有建设 / 施工 / 监理三家，补勘察与设计；其余是概况表上的常规项。
ALTER TABLE project ADD COLUMN survey_org   TEXT    NOT NULL DEFAULT '';  -- 勘察单位
ALTER TABLE project ADD COLUMN design_org   TEXT    NOT NULL DEFAULT '';  -- 设计单位
ALTER TABLE project ADD COLUMN unit_count   INTEGER NOT NULL DEFAULT 0;   -- 单体数量（栋）
ALTER TABLE project ADD COLUMN structure_types TEXT NOT NULL DEFAULT '';  -- 结构形式，逗号分隔，可多选可自定义
ALTER TABLE project ADD COLUMN site_area    INTEGER NOT NULL DEFAULT 0;   -- 占地面积（㎡）
ALTER TABLE project ADD COLUMN safety_cost  INTEGER NOT NULL DEFAULT 0;   -- 安全文明施工费（元）
ALTER TABLE project ADD COLUMN contract_scope TEXT  NOT NULL DEFAULT '';  -- 承包范围
ALTER TABLE project ADD COLUMN floors_above INTEGER NOT NULL DEFAULT 0;   -- 地上层数
ALTER TABLE project ADD COLUMN floors_below INTEGER NOT NULL DEFAULT 0;   -- 地下层数