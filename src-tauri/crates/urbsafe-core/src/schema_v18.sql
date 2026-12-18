-- v18：插件自己的键值存储
--
-- 插件（plugins\<id>\ 下的工具）不许碰底座的表：检查记录、处罚单、日志 CSV 的口径
-- 是锁死的，插件写坏一行就等于把导出产物改坏。所以每个插件只拿自己名下的行：
-- (plugin_id, key) 唯一，value 存一段 JSON / 文本，单值上限 256 KB（在 Rust 侧拦）。
-- 不给插件建表，是因为建表要迁移，插件就又得跟着宿主版本走，失去「放进去就能用」的意义。
CREATE TABLE IF NOT EXISTS plugin_kv (
  plugin_id  TEXT NOT NULL,
  key        TEXT NOT NULL,
  value      TEXT NOT NULL,
  updated_at TEXT NOT NULL DEFAULT '',
  PRIMARY KEY (plugin_id, key)
);