-- UrbanSafe schema v16
-- 两件事：
--   1) 隐患合成一张 `hazard` 表（P1-1）：检查记录来的（source='inspection'）与安全日志立账来的
--      （source='log'）共用一套 id、状态、复核、罚单号，台账页不再 UNION 两张表。
--   2) 工程档案的三家单位引用基础数据（P1-3）：加三个单位 id 列，原文本列继续当快照用。
--
-- 硬约束：检查记录三份文书、违约处罚单、隐患台账 CSV 的导出产物不许变。
--   * hazard 的列名与旧 inspection_hazard 完全一致（id / inspection_id / sort / location /
--     detail / before_photo / after_photo / status / review_date / review_note / penalty_id），
--     旧代码按下标读也读得出来；新增列只在后面追加。
--   * 迁移只是「复制行 + 删旧表」，不改任何一行业务字段。

CREATE TABLE IF NOT EXISTS hazard (
  id           TEXT PRIMARY KEY,
  project_id   TEXT NOT NULL REFERENCES project(id) ON DELETE CASCADE,
  inspection_id TEXT REFERENCES inspection(id) ON DELETE CASCADE, -- 日志来源为空
  source       TEXT NOT NULL DEFAULT 'inspection',                -- inspection | log
  source_id    TEXT NOT NULL DEFAULT '',                          -- 日志来源记 safety_log.id
  source_date  TEXT NOT NULL DEFAULT '',                          -- 检查日期 / 日志日期，台账排序用
  sort         INTEGER NOT NULL DEFAULT 0,
  location     TEXT NOT NULL DEFAULT '',
  detail       TEXT NOT NULL DEFAULT '',
  before_photo TEXT NOT NULL DEFAULT '',
  after_photo  TEXT NOT NULL DEFAULT '',
  status       TEXT NOT NULL DEFAULT '',     -- '' 视同未整改；未整改 / 已整改 / 已复核
  review_date  TEXT NOT NULL DEFAULT '',
  review_note  TEXT NOT NULL DEFAULT '',
  penalty_id   TEXT NOT NULL DEFAULT '',     -- 已开的处罚单 id，空表示还没开
  owner        TEXT NOT NULL DEFAULT '',     -- 整改责任人（日志来源才有）
  measure      TEXT NOT NULL DEFAULT '',     -- 处置措施（日志来源才有）
  deadline     TEXT NOT NULL DEFAULT '',     -- 整改期限（日志来源自带；检查来源按日期+天数算）
  created_at   TEXT NOT NULL DEFAULT (datetime('now', 'localtime'))
);

-- 检查记录来的隐患：id 与状态原样搬过来，复核状态不能丢
INSERT INTO hazard (id, project_id, inspection_id, source, source_id, source_date, sort,
                    location, detail, before_photo, after_photo,
                    status, review_date, review_note, penalty_id, owner, measure, deadline)
SELECT h.id, i.project_id, h.inspection_id, 'inspection', '', i.check_date, h.sort,
       h.location, h.detail, h.before_photo, h.after_photo,
       COALESCE(h.status, ''), COALESCE(h.review_date, ''), COALESCE(h.review_note, ''),
       COALESCE(h.penalty_id, ''), '', '', ''
FROM inspection_hazard h
LEFT JOIN inspection i ON i.id = h.inspection_id;

-- 日志立过账的隐患（v15 才有这张表）
INSERT INTO hazard (id, project_id, inspection_id, source, source_id, source_date, sort,
                    location, detail, before_photo, after_photo,
                    status, review_date, review_note, penalty_id, owner, measure, deadline)
SELECT l.id, l.project_id, NULL, 'log', l.log_id, l.log_date, l.item_index,
       l.location, l.detail, '', '',
       COALESCE(l.status, ''), COALESCE(l.review_date, ''), COALESCE(l.review_note, ''),
       COALESCE(l.penalty_id, ''), COALESCE(l.owner, ''), COALESCE(l.measure, ''),
       COALESCE(l.deadline, '')
FROM log_hazard l;

DROP TABLE inspection_hazard;
DROP TABLE log_hazard;

CREATE INDEX IF NOT EXISTS idx_hazard_project ON hazard(project_id, source_date);
CREATE INDEX IF NOT EXISTS idx_hazard_inspection ON hazard(inspection_id);
CREATE INDEX IF NOT EXISTS idx_hazard_log ON hazard(source_id);

-- 工程档案：建设单位 / 施工单位 / 监理单位改成引用参建单位，
-- 原文列（owner / contractor / supervisor）保留为快照，表单一律写 id + 名称。
ALTER TABLE project ADD COLUMN owner_org_id TEXT NOT NULL DEFAULT '';
ALTER TABLE project ADD COLUMN contractor_org_id TEXT NOT NULL DEFAULT '';
ALTER TABLE project ADD COLUMN supervisor_org_id TEXT NOT NULL DEFAULT '';