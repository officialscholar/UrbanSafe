-- UrbanSafe schema v15
-- 隐患台账合并：安全日志里的「需限期整改的隐患」也能立账，和检查记录来的隐患并成一张清单。
--
-- 设计取舍（重要）：
--   * `inspection_hazard` 一个字段都不动 —— 检查记录三份文书（记录表/通知书/回复单）
--     的读写路径、字段顺序、导出产物完全不受影响；台账页用 UNION 把两张表并起来看。
--   * `log_hazard` 是日志隐患「立账」后的正式行：状态、复核日期、复核说明、罚单号都挂在
--     它自己身上，安全检查那边的 saves 不会碰它。
--   * 立账是一次单向动作：转进台账后以台账为准，之后改日志原文不会删掉台账行，
--     避免「已经报给集团的隐患」被悄悄改没。
--   * `penalty.hazard_ids` 记这张罚单对应哪几条隐患（两张表的 id 前缀不同：haz / lhz）。

CREATE TABLE IF NOT EXISTS log_hazard (
  id           TEXT PRIMARY KEY,
  project_id   TEXT NOT NULL REFERENCES project(id) ON DELETE CASCADE,
  log_id       TEXT NOT NULL DEFAULT '',     -- 来源安全日志 id（safety_log.id）
  log_date     TEXT NOT NULL DEFAULT '',     -- 日志日期，台账按它排序
  item_index   INTEGER NOT NULL DEFAULT 0,   -- 原日志 items 中的序号，只用于去重
  location     TEXT NOT NULL DEFAULT '',     -- 部位
  detail       TEXT NOT NULL DEFAULT '',     -- 隐患情况
  measure      TEXT NOT NULL DEFAULT '',     -- 处置措施
  owner        TEXT NOT NULL DEFAULT '',      -- 整改责任人
  deadline     TEXT NOT NULL DEFAULT '',     -- 整改期限（日志本来就填了）
  status       TEXT NOT NULL DEFAULT '',     -- '' 视同未整改；未整改 / 已整改 / 已复核
  review_date  TEXT NOT NULL DEFAULT '',
  review_note  TEXT NOT NULL DEFAULT '',
  penalty_id   TEXT NOT NULL DEFAULT '',     -- 已开的处罚单 id，空表示还没开
  created_at   TEXT NOT NULL DEFAULT (datetime('now', 'localtime'))
);

CREATE INDEX IF NOT EXISTS idx_log_hazard_project ON log_hazard(project_id, log_date);
CREATE INDEX IF NOT EXISTS idx_log_hazard_log ON log_hazard(log_id);

-- 检查记录里的隐患也要记「已开过哪张罚单」；只是加一个空列，
-- 三份文书都是按显式列名读写，导出产物不受影响。
ALTER TABLE inspection_hazard ADD COLUMN penalty_id TEXT NOT NULL DEFAULT '';

ALTER TABLE penalty ADD COLUMN hazard_ids TEXT NOT NULL DEFAULT '';