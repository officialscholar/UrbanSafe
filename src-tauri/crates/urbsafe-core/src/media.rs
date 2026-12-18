//! 照片文件化。
//!
//! 背景：v10 之前照片是 base64 data URL 直接写进 SQLite 的 TEXT 列，一张 400KB
//! 的 JPEG 落库就是 530KB，库体积和 WAL 一起膨胀。v11 起改成：
//!
//!   * 库里只存相对路径 `photos/<hash>.<ext>`，字节落在 `data\photos\`；
//!   * 写侧 `store()` 把前端传来的 data URL 落盘后只留路径（落盘失败则原样保留
//!     data URL，宁可大一点也不能丢图）；
//!   * 读侧 `load_bytes()` 同时吃 data URL 和相对路径，老备份恢复回来照样能导出；
//!   * `migrate_photos()` 在 v11 迁移里把存量 data URL 一次性搬成文件。
//!
//! 照片目录由 `init()` 在启动时绑定（跟着 db 文件走，便携版拷走整个 data 目录
//! 即可）。没有初始化时（单测的内存库）所有函数退化为「原样返回 / 直接解码
//! data URL」，行为与改造前一致。

use std::path::{Path, PathBuf};
use std::sync::OnceLock;

use rusqlite::{params, Connection};

use crate::db::{AppError, Result};

/// 照片目录名（相对 db 文件所在目录）
pub const DIR_NAME: &str = "photos";
/// 库里存的前缀，同时也是自定义协议要服务的目录
pub const PREFIX: &str = "photos/";

static PHOTO_DIR: OnceLock<PathBuf> = OnceLock::new();

/// 绑定照片目录：`<db 所在目录>/photos`
pub fn init(db_path: &Path) {
    let dir = match db_path.parent() {
        Some(p) if !p.as_os_str().is_empty() => p.join(DIR_NAME),
        _ => PathBuf::from(DIR_NAME),
    };
    let _ = std::fs::create_dir_all(&dir);
    let _ = PHOTO_DIR.set(dir);
}

pub fn dir() -> Option<&'static Path> {
    PHOTO_DIR.get().map(|p| p.as_path())
}

pub fn is_data_url(v: &str) -> bool {
    let v = v.trim_start();
    v.starts_with("data:image/") && v.contains(";base64,")
}

/// 库里的相对路径是否可信：只认 `photos/` 开头、不含上跳和盘符
pub fn is_stored(v: &str) -> bool {
    let v = v.trim();
    v.starts_with(PREFIX)
        && v.len() > PREFIX.len()
        && !v.contains("..")
        && !v.contains('\\')
        && !v.contains(':')
}

/// 合法照片值：要么 data URL（老数据 / 落盘失败兜底），要么相对路径
pub fn is_photo(v: &str) -> bool {
    is_data_url(v) || is_stored(v)
}

/// data URL → 相对路径；已是路径、或照片目录未初始化时原样返回
pub fn store(value: &str) -> String {
    let v = value.trim();
    if !is_data_url(v) {
        return v.to_string();
    }
    let Some(dir) = dir() else {
        return v.to_string();
    };
    let Ok(bytes) = crate::penaltydoc::decode_data_url(v) else {
        return v.to_string();
    };
    let name = format!("p{:016x}-{}.{}", hash(&bytes), bytes.len(), ext_of(v));
    let path = dir.join(&name);
    if !path.exists() && std::fs::write(&path, &bytes).is_err() {
        return v.to_string();
    }
    format!("{PREFIX}{name}")
}

/// 读照片字节：data URL 直接解码，相对路径读 `data\photos\`
pub fn load_bytes(value: &str) -> std::result::Result<Vec<u8>, String> {
    let v = value.trim();
    if v.is_empty() {
        return Err("照片为空".into());
    }
    if is_data_url(v) {
        return crate::penaltydoc::decode_data_url(v);
    }
    if is_stored(v) {
        let Some(dir) = dir() else {
            return Err("照片目录未初始化".into());
        };
        let path = dir.join(v.trim_start_matches(PREFIX));
        return std::fs::read(&path).map_err(|e| format!("照片文件读不到：{}（{e}）", path.display()));
    }
    Err("照片地址不认识（既不是 data URL 也不是 photos/ 相对路径）".into())
}

/// 同 `load_bytes`，但返回底座统一错误，供命令层直接用
pub fn load(value: &str) -> Result<Vec<u8>> {
    load_bytes(value).map_err(AppError::Invalid)
}

/// 给 HTML 渲染（PDF 走浏览器内核）用：不管存的是哪种形式，都还原成 data URL
pub fn to_data_url(value: &str) -> String {
    let v = value.trim();
    if v.is_empty() {
        return String::new();
    }
    if is_data_url(v) {
        return v.to_string();
    }
    match load_bytes(v) {
        Ok(bytes) => {
            let mime = match ext_of(v) {
                "png" => "image/png",
                "webp" => "image/webp",
                "gif" => "image/gif",
                "bmp" => "image/bmp",
                _ => "image/jpeg",
            };
            format!("data:{mime};base64,{}", crate::penaltydoc::base64_encode(&bytes))
        }
        Err(_) => String::new(),
    }
}

/// JSON 字符串数组（photos_json）里的每张图都搬成文件
pub fn store_json_array(json: &str) -> String {
    let Ok(list) = serde_json::from_str::<Vec<String>>(json) else {
        return json.to_string();
    };
    let mut changed = false;
    let out: Vec<String> = list
        .into_iter()
        .map(|item| {
            let s = store(&item);
            if s != item {
                changed = true;
            }
            s
        })
        .collect();
    if !changed {
        return json.to_string();
    }
    serde_json::to_string(&out).unwrap_or_else(|_| json.to_string())
}

/* ============================ v11 / v12 存量迁移 ============================ */

/// v11：把老库里所有 data URL 照片搬成文件，返回改动的行数。
/// 照片目录未初始化（内存库 / 单测）时直接跳过，保证老测试口径不变。
pub fn migrate_photos(conn: &Connection) -> Result<usize> {
    if dir().is_none() {
        return Ok(0);
    }
    let mut moved = 0;
    moved += remap_json_column(conn, "inspection", "photos_json")?;
    moved += remap_json_column(conn, "penalty", "photos_json")?;
    // v11 时表名还是 inspection_hazard；v16 之后同一批行搬到 hazard，
    // 两个名字都试一遍（不存在的表直接跳过），老库与新库都不漏。
    moved += remap_text_columns(conn, "inspection_hazard", "id", &["before_photo", "after_photo"])?;
    moved += remap_text_columns(conn, "hazard", "id", &["before_photo", "after_photo"])?;
    Ok(moved)
}

/// v12：电子签名（`signature.image`）与处罚单企业 Logo（`penalty_config.logo`）
/// 也从 base64 搬成文件——它们同样是几百 KB 的图，留在 TEXT 列里会一直撑库。
pub fn migrate_images(conn: &Connection) -> Result<usize> {
    if dir().is_none() {
        return Ok(0);
    }
    let mut moved = 0;
    moved += remap_text_columns(conn, "signature", "id", &["image"])?;
    // penalty_config 主键是 project_id，没有 id 列
    moved += remap_text_columns(conn, "penalty_config", "project_id", &["logo"])?;
    Ok(moved)
}

fn table_exists(conn: &Connection, table: &str) -> bool {
    conn.query_row(
        "SELECT COUNT(*) FROM sqlite_master WHERE type='table' AND name = ?1",
        params![table],
        |r| r.get::<_, i64>(0),
    )
    .map(|n| n > 0)
    .unwrap_or(false)
}

fn remap_json_column(conn: &Connection, table: &str, col: &str) -> Result<usize> {
    if !table_exists(conn, table) {
        return Ok(0);
    }
    let mut rows: Vec<(String, String)> = Vec::new();
    {
        let sql = format!("SELECT id, {col} FROM {table} WHERE {col} LIKE '%data:image/%'");
        let mut st = conn.prepare(&sql)?;
        let mut q = st.query([])?;
        while let Some(r) = q.next()? {
            rows.push((r.get(0)?, r.get(1)?));
        }
    }
    let mut n = 0;
    for (id, old) in rows {
        let new = store_json_array(&old);
        if new != old {
            conn.execute(
                &format!("UPDATE {table} SET {col} = ?1 WHERE id = ?2"),
                params![new, id],
            )?;
            n += 1;
        }
    }
    Ok(n)
}

fn remap_text_columns(
    conn: &Connection,
    table: &str,
    key: &str,
    cols: &[&str],
) -> Result<usize> {
    if !table_exists(conn, table) {
        return Ok(0);
    }
    let mut moved = 0;
    for col in cols {
        let mut rows: Vec<(String, String)> = Vec::new();
        {
            let sql = format!("SELECT {key}, {col} FROM {table} WHERE {col} LIKE 'data:image/%'");
            let mut st = conn.prepare(&sql)?;
            let mut q = st.query([])?;
            while let Some(r) = q.next()? {
                rows.push((r.get(0)?, r.get(1)?));
            }
        }
        for (id, old) in rows {
            let new = store(&old);
            if new != old {
                conn.execute(
                    &format!("UPDATE {table} SET {col} = ?1 WHERE {key} = ?2"),
                    params![new, id],
                )?;
                moved += 1;
            }
        }
    }
    Ok(moved)
}

/* ============================ 孤儿照片清理 ============================ */

/// 清掉库里已不再引用的照片文件（删记录、换图之后留下的），返回删除张数。
/// 只在启动时调用，避免和正在保存的记录抢文件。
pub fn gc(conn: &Connection) -> usize {
    let Some(dir) = dir() else {
        return 0;
    };
    let mut keep: std::collections::HashSet<String> = std::collections::HashSet::new();
    collect_json(conn, "SELECT photos_json FROM inspection", &mut keep);
    collect_json(conn, "SELECT photos_json FROM penalty", &mut keep);
    collect_any(
        conn,
        "SELECT before_photo, after_photo FROM hazard",
        2,
        &mut keep,
    );
    // 签名图与企业 Logo 跟照片共用一个目录，漏掉它们会被当成孤儿删掉
    collect_any(conn, "SELECT image FROM signature", 1, &mut keep);
    collect_any(conn, "SELECT logo FROM penalty_config", 1, &mut keep);

    let Ok(rd) = std::fs::read_dir(dir) else {
        return 0;
    };
    let mut removed = 0;
    for entry in rd.flatten() {
        let path = entry.path();
        let Some(name) = path.file_name().map(|s| s.to_string_lossy().to_string()) else {
            continue;
        };
        if !looks_like_photo_name(&name) {
            continue;
        }
        if keep.contains(&format!("{PREFIX}{name}")) {
            continue;
        }
        if std::fs::remove_file(&path).is_ok() {
            removed += 1;
        }
    }
    removed
}

/// 收一列 JSON 数组里的相对路径
fn collect_json(conn: &Connection, sql: &str, keep: &mut std::collections::HashSet<String>) {
    let Ok(mut st) = conn.prepare(sql) else {
        return;
    };
    let Ok(mut q) = st.query([]) else {
        return;
    };
    while let Ok(Some(row)) = q.next() {
        let Ok(json) = row.get::<_, String>(0) else {
            continue;
        };
        if let Ok(list) = serde_json::from_str::<Vec<String>>(&json) {
            for item in list {
                if is_stored(&item) {
                    keep.insert(item.trim().to_string());
                }
            }
        }
    }
}

/// 收前 n 列纯文本里的相对路径
fn collect_any(
    conn: &Connection,
    sql: &str,
    cols: usize,
    keep: &mut std::collections::HashSet<String>,
) {
    let Ok(mut st) = conn.prepare(sql) else {
        return;
    };
    let Ok(mut q) = st.query([]) else {
        return;
    };
    while let Ok(Some(row)) = q.next() {
        for i in 0..cols {
            if let Ok(v) = row.get::<_, String>(i) {
                if is_stored(&v) {
                    keep.insert(v.trim().to_string());
                }
            }
        }
    }
}

/// 只认本模块生成的名字：`p<16 位十六进制>-<字节数>.<ext>`
fn looks_like_photo_name(name: &str) -> bool {
    let Some(rest) = name.strip_prefix('p') else {
        return false;
    };
    let Some((hash, tail)) = rest.split_once('-') else {
        return false;
    };
    hash.len() == 16
        && hash.chars().all(|c| c.is_ascii_hexdigit())
        && tail
            .split_once('.')
            .map(|(n, ext)| {
                n.chars().all(|c| c.is_ascii_digit())
                    && matches!(ext, "jpg" | "png" | "webp" | "gif" | "bmp")
            })
            .unwrap_or(false)
}

/* ============================ 工具函数 ============================ */

/// FNV-1a 64：只用来给照片起文件名，够了，不引依赖
fn hash(data: &[u8]) -> u64 {
    let mut h: u64 = 0xcbf2_9ce4_8422_2325;
    for b in data {
        h ^= *b as u64;
        h = h.wrapping_mul(0x0000_0100_0000_01b3);
    }
    h
}

fn ext_of(data_url: &str) -> &'static str {
    let lower = data_url[..data_url.len().min(40)].to_ascii_lowercase();
    if lower.contains("image/png") {
        "png"
    } else if lower.contains("image/webp") {
        "webp"
    } else if lower.contains("image/gif") {
        "gif"
    } else if lower.contains("image/bmp") {
        "bmp"
    } else {
        "jpg"
    }
}

/// 给自定义协议用：把 `photos/xxx.jpg` 拼成磁盘路径，越界一律拒绝
pub fn resolve(rel: &str) -> Option<PathBuf> {
    let rel = rel.trim_start_matches('/');
    if !is_stored(rel) {
        return None;
    }
    dir().map(|d| d.join(rel.trim_start_matches(PREFIX)))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::penaltydoc::{base64_encode, png_data_url};

    #[test]
    fn recognizes_data_url_and_stored_path() {
        assert!(is_data_url("data:image/jpeg;base64,AAAA"));
        assert!(is_photo("photos/p00ff-12.jpg"));
        assert!(is_photo("data:image/png;base64,AAAA"));
        assert!(!is_photo("photos/../../urbsafe.db"));
        assert!(!is_photo("C:/Windows/system32/a.jpg"));
        assert!(!is_photo("http://x/y.png"));
        assert!(!is_photo(""));
    }

    #[test]
    fn load_bytes_decodes_data_url_without_photo_dir() {
        let url = png_data_url(b"hello");
        assert_eq!(load_bytes(&url).unwrap(), b"hello".to_vec());
        assert!(load_bytes("photos/nope.jpg").is_err());
    }

    #[test]
    fn store_is_noop_when_dir_not_initialized() {
        let url = format!("data:image/jpeg;base64,{}", base64_encode(b"abc"));
        assert_eq!(store(&url), url);
    }

    #[test]
    fn hash_is_stable_and_content_addressed() {
        assert_eq!(hash(b"abc"), hash(b"abc"));
        assert_ne!(hash(b"abc"), hash(b"abd"));
    }

    #[test]
    fn photo_file_names_are_recognized() {
        assert!(looks_like_photo_name("p00ff1e2d3c4b5a69-375650.jpg"));
        assert!(looks_like_photo_name("p00ff1e2d3c4b5a69-1.png"));
        assert!(!looks_like_photo_name("urbsafe.db"));
        assert!(!looks_like_photo_name("p00ff1e2d3c4b5a69-1.txt"));
        assert!(!looks_like_photo_name("q00ff1e2d3c4b5a69-1.jpg"));
        assert!(!looks_like_photo_name("pzzzzzzzzzzzzzzzz-1.jpg"));
    }

    #[test]
    fn ext_follows_mime() {
        assert_eq!(ext_of("data:image/png;base64,AA"), "png");
        assert_eq!(ext_of("data:image/jpeg;base64,AA"), "jpg");
        assert_eq!(ext_of("data:image/webp;base64,AA"), "webp");
    }
}
