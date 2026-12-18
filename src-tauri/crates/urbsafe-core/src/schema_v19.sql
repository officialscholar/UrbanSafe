-- v19：危大工程台账（基础数据 → 危大工程）
--
-- 内置 8 类 32 条判定标准写在 urbsafe-core::hazardwork 里，不入库：
-- 条文跟着版本走，导出的台账才不会出现"同一个编号两套门槛"。
-- 两张表只装项目自己的东西：
--   hw_def   自建分部分项（国标里没有的，名称 + 自己的参数项）
--   hw_entry 台账行（内置条目用 code，自建条目用 def_id；判定结论存快照，
--            参数改了重存一次就会按新参数重算，不在读的时候现算）
CREATE TABLE IF NOT EXISTS hw_def (
  id         TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES project(id) ON DELETE CASCADE,
  cat        TEXT NOT NULL,
  name       TEXT NOT NULL,
  params     TEXT NOT NULL DEFAULT '[]',
  note       TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL DEFAULT ''
);
CREATE INDEX IF NOT EXISTS idx_hw_def_project ON hw_def(project_id, cat);

CREATE TABLE IF NOT EXISTS hw_entry (
  id         TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES project(id) ON DELETE CASCADE,
  cat        TEXT NOT NULL,
  code       TEXT NOT NULL DEFAULT '',
  def_id     TEXT NOT NULL DEFAULT '',
  name       TEXT NOT NULL,
  part       TEXT NOT NULL DEFAULT '',
  params     TEXT NOT NULL DEFAULT '{}',
  level      TEXT NOT NULL DEFAULT 'none',
  reasons    TEXT NOT NULL DEFAULT '[]',
  basis      TEXT NOT NULL DEFAULT '',
  manual     INTEGER NOT NULL DEFAULT 0,
  note       TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL DEFAULT '',
  updated_at TEXT NOT NULL DEFAULT ''
);
CREATE INDEX IF NOT EXISTS idx_hw_entry_project ON hw_entry(project_id, cat);
CREATE INDEX IF NOT EXISTS idx_hw_entry_def ON hw_entry(def_id);
