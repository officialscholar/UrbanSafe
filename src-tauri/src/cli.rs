//! GUI 侧的导出落盘封装。
//!
//! 命令行入口不在这里：agent / 脚本请用独立的无界面程序
//! `src-tauri\crates\urbsafe-cli`（urbsafe-cli.exe），它只链数据底座，
//! 不带 WebView2，启动快、不依赖界面。用法见 docs\基础数据导入格式.md。

use std::path::{Path, PathBuf};

use urbsafe_core::{pack, Connection};

/// 把整库基础数据导出到 `exports\basic-<时间>.json`，返回 (路径, JSON 文本)
pub fn write_export(
    conn: &Connection,
    db_path: &Path,
) -> std::result::Result<(PathBuf, String), String> {
    let json = pack::export_json(conn).map_err(|e| e.to_string())?;
    let dir = pack::exports_dir(db_path);
    std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    let target = dir.join(format!("basic-{}.json", pack::stamp()));
    std::fs::write(&target, &json).map_err(|e| e.to_string())?;
    Ok((target, json))
}