-- v20：危大台账自定义参数的单位
--
-- 内置判据（A-01…H-11）的单位写在 hazardwork.rs 的 ParamSpec 里，不入库；
-- 用户在录入框里临时加的 x_ 参数没有 spec，单位只能自己填，于是单独存一列：
-- 键与 params 一致（如 "x_提升重量" → "t"），没填单位就不出现。
ALTER TABLE hw_entry ADD COLUMN units TEXT NOT NULL DEFAULT '{}';