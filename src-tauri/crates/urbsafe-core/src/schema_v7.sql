-- UrbanSafe schema v7
-- 电子签名：安全日志底部的「专职安全员签名」不再只是姓名，可以打印一张手写签名图片。
-- 设计要点：
--   * 一个工程下每位安全员一张签名，按姓名与 safety_log.signer 对应；
--   * 图片存 PNG data URL（前端已经去底色、缩到 500–600px 宽），60KB 左右，直接进库，
--     不占 attachment 目录，导出 PDF 时也不用再找文件；
--   * 工程删除时级联清掉签名。

CREATE TABLE IF NOT EXISTS signature (
  id          TEXT PRIMARY KEY,
  project_id  TEXT NOT NULL REFERENCES project(id) ON DELETE CASCADE,
  name        TEXT NOT NULL,              -- 签名人姓名，对应 safety_log.signer
  image       TEXT NOT NULL,              -- data:image/png;base64,...
  created_at  TEXT NOT NULL DEFAULT (datetime('now', 'localtime')),
  updated_at  TEXT NOT NULL DEFAULT (datetime('now', 'localtime')),
  UNIQUE (project_id, name)
);

CREATE INDEX IF NOT EXISTS idx_signature_project ON signature(project_id);