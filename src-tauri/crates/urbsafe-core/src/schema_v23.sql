-- v23：岗位层级细分为「正职 / 副职 / 班子成员 / 部门内」，并给岗位加「部门负责人」标记
ALTER TABLE org_post ADD COLUMN leader INTEGER NOT NULL DEFAULT 0;