-- v26：组织架构「已种」标记。
-- 以前 ensure_seed 每次读结构都按名字补齐出厂部门 / 岗位，用户删掉的会在下一次刷新时复活，
-- 等于删不掉。现在只在项目第一次读结构时种一次，种完记一行，之后完全以表里为准。
CREATE TABLE IF NOT EXISTS org_meta (
  project_id TEXT PRIMARY KEY,
  seeded     INTEGER NOT NULL DEFAULT 0
);