-- v22：部门与岗位改成可维护的表（机构图与人员台账共用同一套口径）
CREATE TABLE IF NOT EXISTS org_dept (
    id         TEXT PRIMARY KEY,
    project_id TEXT NOT NULL,
    name       TEXT NOT NULL,
    sort_no    INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS idx_org_dept_prj ON org_dept(project_id, sort_no);

CREATE TABLE IF NOT EXISTS org_post (
    id         TEXT PRIMARY KEY,
    project_id TEXT NOT NULL,
    name       TEXT NOT NULL,
    -- 岗位层级：1 = 班子正职（图第一层）2 = 班子副职（图第二层）3 = 部门内岗位（图第三层）
    level      INTEGER NOT NULL DEFAULT 3,
    dept_id    TEXT,
    sort_no    INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS idx_org_post_prj ON org_post(project_id, level, sort_no);

-- 人员的归口部门改成按 id 关联（旧的 person.dept 名字列保留不动，只当兼容读）
ALTER TABLE person ADD COLUMN dept_id TEXT NOT NULL DEFAULT '';