//! 备份 / 恢复 / 压缩。
//!
//! 所有备份都放在 `<db 所在目录>\backups\`，和业务数据同盘同目录，拷走整个
//! data 目录就等于连备份一起搬走。
//!
//! 恢复的做法：不热替换正在使用的连接（Windows 上文件被占用根本换不掉），
//! 而是先把选中的备份抄成 `urbsafe.restore-pending.db`，再由界面触发重启；
//! 下次启动时 `apply_pending()` 先把当前库留一份、再换上去。这样任何一步失败
//! 都还能拿回原库。

use std::path::{Path, PathBuf};
use std::time::UNIX_EPOCH;

use rusqlite::{params, Connection, OpenFlags};
use serde::Serialize;

use crate::db::{now_ms, AppError, Result};

/// 手动备份保留份数（超出后删最旧的）
pub const KEEP: usize = 20;
/// 每日自动备份保留份数（一天一份，一周的量够回溯了）
pub const KEEP_DAILY: usize = 7;
/// 每日自动备份文件名前缀：`urbsafe-daily-YYYYMMDD.db`，一天只留一份
pub const DAILY_PREFIX: &str = "urbsafe-daily-";
/// 恢复待生效文件名
pub const PENDING_NAME: &str = "urbsafe.restore-pending.db";
/// 照片仓库目录名：所有备份共用一份，按内容哈希增量同步
pub const MEDIA_DIR: &str = "_media";

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct BackupEntry {
    /// 文件名（恢复时按它选）
    pub name: String,
    /// 字节数
    pub bytes: u64,
    /// 生成时间（毫秒时间戳，界面按本地时区显示）
    pub created_ms: i64,
    /// 来源：`manual` / `daily` / `beforeRestore` / `preMigrate`
    pub kind: String,
}

/// 清掉系统临时目录里的 `urbsafe-bak-*`（单测跑出来的库副本，一份 5～6 MB）。
///
/// 这些目录是 `cargo test` 每次跑完留下的，跟业务数据无关，删了不影响任何备份。
/// 只删 6 小时以前的，避免误删另一个正在跑的测试或调试会话。
pub fn prune_temp_artifacts() {
    let temp = std::env::temp_dir();
    let Ok(rd) = std::fs::read_dir(&temp) else {
        return;
    };
    let now = std::time::SystemTime::now();
    for entry in rd.flatten() {
        let name = entry.file_name().to_string_lossy().to_string();
        if !name.starts_with("urbsafe-bak-") {
            continue;
        }
        let old = entry
            .metadata()
            .and_then(|m| m.modified())
            .ok()
            .and_then(|t| now.duration_since(t).ok())
            .map(|d| d.as_secs() > 6 * 3600)
            .unwrap_or(false);
        if old {
            let _ = std::fs::remove_dir_all(entry.path());
        }
    }
}

/// 文档里的备份文件夹名
pub const DOCS_DIR_NAME: &str = "UrbanSafe备份";

#[cfg(test)]
std::thread_local! {
    /// 单测专用：把「文档」指到临时目录。
    /// 不这么做的话 `cargo test` 会把测试备份写进用户真实的「文档\UrbanSafe备份」。
    pub(crate) static TEST_DOCS: std::cell::RefCell<Option<PathBuf>> =
        std::cell::RefCell::new(None);
}

/// 「文档」文件夹：备份放这里，与程序和库分开——
/// 删掉程序文件夹、库所在目录被误动，备份都还在。
/// 中文系统的物理路径仍是 `%USERPROFILE%\Documents`；文档被重定向到 OneDrive 时走第二个候选。
fn documents_dir() -> Option<PathBuf> {
    // 单测一律走注入的临时目录；没注入就当没有文档目录（回退到库旁 backups），
    // 免得 `cargo test` 往用户真实的「文档」里写测试备份
    #[cfg(test)]
    {
        return TEST_DOCS.with(|c| c.borrow().clone());
    }
    #[cfg(not(test))]
    {
        let home = std::env::var_os("USERPROFILE").map(PathBuf::from)?;
        [
            home.join("Documents"),
            home.join("OneDrive").join("Documents"),
            home.join("文档"),
        ]
        .into_iter()
        .find(|p| p.is_dir())
    }
}

/// 库旁边的旧备份目录（第三十一轮以前的位置）
pub fn legacy_dir(db_path: &Path) -> PathBuf {
    let base = db_path
        .parent()
        .filter(|p| !p.as_os_str().is_empty())
        .map(|p| p.to_path_buf())
        .unwrap_or_else(|| PathBuf::from("."));
    base.join("backups")
}

/// 备份目录：默认在「文档\UrbanSafe备份」；解析不到文档目录才退回库旁边的 `backups\`。
pub fn dir(db_path: &Path) -> PathBuf {
    match documents_dir() {
        Some(docs) => docs.join(DOCS_DIR_NAME),
        None => legacy_dir(db_path),
    }
}

/// 把库旁边的旧 `backups\` 整份搬到文档里，只搬一次。
///
/// 逐文件补缺（目标已有同名文件就跳过，绝不覆盖更新的备份）；校验每个 .db 都在
/// 新目录里之后，旧目录直接删掉——内容已经完整存在文档里，留着只是白占一份空间。
/// 任何一步失败都留在原处继续用，不删旧目录。
pub fn migrate_legacy_dir(db_path: &Path) -> Option<String> {
    let docs = documents_dir()?;
    let target = docs.join(DOCS_DIR_NAME);
    let legacy = legacy_dir(db_path);
    if !legacy.is_dir() || legacy == target {
        return None;
    }
    if let Err(e) = std::fs::create_dir_all(&target) {
        return Some(format!("备份目录创建失败（{e}），备份仍在 data\\backups\\。"));
    }
    if let Err(e) = copy_missing(&legacy, &target) {
        return Some(format!("备份搬迁失败（{e}），备份仍在 data\\backups\\。"));
    }
    // 校验：旧目录里每个 .db 都能在新目录找到，缺一个就不动旧目录
    let mut missing = false;
    if let Ok(rd) = std::fs::read_dir(&legacy) {
        for e in rd.flatten() {
            let p = e.path();
            if p.extension().map(|x| x == "db").unwrap_or(false)
                && !target.join(e.file_name()).is_file()
            {
                missing = true;
            }
        }
    }
    if missing {
        return Some("备份搬迁后校验缺文件，已保留原目录，未做切换。".into());
    }
    // 内容已双份，旧目录能删就删；删不掉（被别的程序占用）就提示手工删
    let cleaned = std::fs::remove_dir_all(&legacy).is_ok();
    Some(if cleaned {
        format!(
            "备份已挪到「{}」，程序目录里的旧副本已删除。以后删程序文件夹、换新版都不影响备份。",
            target.display()
        )
    } else {
        format!(
            "备份已复制到「{}」；程序目录里的旧 data\\backups\\ 正被占用、没删掉，确认后手工删掉即可（内容已全在文档里）。",
            target.display()
        )
    })
}

/// 递归复制，目标已存在的文件跳过（不覆盖）
fn copy_missing(from: &Path, to: &Path) -> std::io::Result<()> {
    std::fs::create_dir_all(to)?;
    for entry in std::fs::read_dir(from)? {
        let entry = entry?;
        let src = entry.path();
        let dst = to.join(entry.file_name());
        if src.is_dir() {
            copy_missing(&src, &dst)?;
        } else if !dst.exists() {
            std::fs::copy(&src, &dst)?;
        }
    }
    Ok(())
}

pub fn pending_path(db_path: &Path) -> PathBuf {
    db_path.with_file_name(PENDING_NAME)
}

/// 造一份备份。`stamp` 由界面给（本地时间 `YYYYMMDD-HHMMSS`），
/// `tag` 为空时文件名叫 `urbsafe-<stamp>.db`。
///
/// 备份不只是那个 .db：照片、电子签名、企业 Logo 都以文件形式存在 `data\photos\`，
/// 库里只存相对路径，**拷库不拷照片，恢复后所有照片都会变成空白**。
/// 所以每次备份都把新照片增量补进 `backups\_media\`（照片按内容哈希命名，
/// 同名必同内容，增量同步天然安全），恢复时再补回 `data\photos\`。
pub fn create(conn: &Connection, db_path: &Path, stamp: &str, tag: &str) -> Result<BackupEntry> {
    let dir = dir(db_path);
    std::fs::create_dir_all(&dir)
        .map_err(|e| AppError::Invalid(format!("创建备份目录失败：{e}")))?;
    // 先把 WAL 落回主库，否则拷出来的 .db 会缺最近的写入
    let _ = conn.execute_batch("PRAGMA wal_checkpoint(TRUNCATE);");

    let stamp = sanitize(stamp);
    let name = if tag.is_empty() {
        format!("urbsafe-{stamp}.db")
    } else {
        format!("urbsafe-{}-{stamp}.db", sanitize(tag))
    };
    let target = dir.join(&name);
    std::fs::copy(db_path, &target)
        .map_err(|e| AppError::Invalid(format!("备份失败：{e}")))?;
    // 照片进共享仓库；失败不拦备份（库已经存下来了，只提示照片没跟上）
    let (added, bytes) = sync_media(db_path);
    if added > 0 {
        eprintln!("备份附带照片 {added} 张（{bytes} 字节）");
    }
    prune_all(&dir, Some(&target));
    entry_of(&target)
}

fn photos_dir(db_path: &Path) -> PathBuf {
    db_path
        .parent()
        .filter(|p| !p.as_os_str().is_empty())
        .map(|p| p.to_path_buf())
        .unwrap_or_else(|| PathBuf::from("."))
        .join(crate::media::DIR_NAME)
}

pub fn media_store(db_path: &Path) -> PathBuf {
    dir(db_path).join(MEDIA_DIR)
}

/// `data\photos\*` → `backups\_media\*`，已存在的跳过。返回（新增张数, 新增字节）
pub fn sync_media(db_path: &Path) -> (usize, u64) {
    let src = photos_dir(db_path);
    let Ok(rd) = std::fs::read_dir(&src) else {
        return (0, 0);
    };
    let dst = media_store(db_path);
    if std::fs::create_dir_all(&dst).is_err() {
        return (0, 0);
    }
    let mut added = 0;
    let mut bytes = 0u64;
    for entry in rd.flatten() {
        let path = entry.path();
        if !path.is_file() {
            continue;
        }
        let Some(file_name) = path.file_name() else {
            continue;
        };
        let target = dst.join(file_name);
        if target.is_file() {
            continue;
        }
        if std::fs::copy(&path, &target).is_ok() {
            added += 1;
            bytes += entry.metadata().map(|m| m.len()).unwrap_or(0);
        }
    }
    (added, bytes)
}

/// `backups\_media\*` → `data\photos\*`，只补缺的，不动已有的。返回补回张数
pub fn restore_media(db_path: &Path) -> usize {
    let src = media_store(db_path);
    let Ok(rd) = std::fs::read_dir(&src) else {
        return 0;
    };
    let dst = photos_dir(db_path);
    if std::fs::create_dir_all(&dst).is_err() {
        return 0;
    }
    let mut back = 0;
    for entry in rd.flatten() {
        let path = entry.path();
        if !path.is_file() {
            continue;
        }
        let Some(file_name) = path.file_name() else {
            continue;
        };
        let target = dst.join(file_name);
        if target.is_file() {
            continue;
        }
        if std::fs::copy(&path, &target).is_ok() {
            back += 1;
        }
    }
    back
}

/// 照片仓库占用（字节数, 张数）
pub fn media_store_size(db_path: &Path) -> (u64, usize) {
    let dir = media_store(db_path);
    let Ok(rd) = std::fs::read_dir(&dir) else {
        return (0, 0);
    };
    let mut bytes = 0;
    let mut count = 0;
    for e in rd.flatten() {
        let p = e.path();
        if p.is_file() {
            bytes += e.metadata().map(|m| m.len()).unwrap_or(0);
            count += 1;
        }
    }
    (bytes, count)
}

/// 每日首次启动的自动备份：`urbsafe-daily-<YYYYMMDD>.db`，当天已有就跳过。
/// `date` 由界面按本地时区给（`YYYYMMDD`），后端不猜时区。
pub fn create_daily(
    conn: &Connection,
    db_path: &Path,
    date: &str,
) -> Result<Option<BackupEntry>> {
    let date = sanitize(date);
    let dir = dir(db_path);
    let target = dir.join(format!("{DAILY_PREFIX}{date}.db"));
    if target.is_file() {
        return Ok(None);
    }
    let entry = create(conn, db_path, &date, "daily")?;
    Ok(Some(entry))
}

pub fn list(db_path: &Path) -> Vec<BackupEntry> {
    let dir = dir(db_path);
    let Ok(rd) = std::fs::read_dir(&dir) else {
        return Vec::new();
    };
    let mut out: Vec<BackupEntry> = rd
        .filter_map(|e| e.ok())
        .map(|e| e.path())
        .filter(|p| p.extension().map(|x| x == "db").unwrap_or(false))
        .filter_map(|p| entry_of(&p).ok())
        .collect();
    out.sort_by(|a, b| b.created_ms.cmp(&a.created_ms));
    out
}

/// 最近一次备份的时间戳（没有备份返回 0）
pub fn last_created_ms(db_path: &Path) -> i64 {
    list(db_path).first().map(|b| b.created_ms).unwrap_or(0)
}

/// 清掉只读校验留下的 -wal/-shm（SQLite 打开 WAL 库时会顺手建这两只）
fn clean_sidecars(path: &Path) {
    for suffix in ["-wal", "-shm"] {
        let extra = PathBuf::from(format!("{}{suffix}", path.display()));
        let _ = std::fs::remove_file(extra);
    }
}

/// 校验备份可用：只读打开 + quick_check + 关键表在
fn validate(path: &Path) -> Result<()> {
    let conn = Connection::open_with_flags(path, OpenFlags::SQLITE_OPEN_READ_ONLY)
        .map_err(|e| AppError::Invalid(format!("备份文件打不开：{e}")))?;
    let check: String = conn
        .query_row("PRAGMA quick_check(3)", params![], |r| r.get(0))
        .map_err(|e| AppError::Invalid(format!("备份文件校验失败：{e}")))?;
    if check != "ok" {
        clean_sidecars(path);
        return Err(AppError::Invalid(format!(
            "备份文件已损坏（{check}），换一个备份再试"
        )));
    }
    let tables: i64 = conn
        .query_row(
            "SELECT COUNT(*) FROM sqlite_master WHERE type='table' \
             AND name IN ('project','person','safety_log')",
            params![],
            |r| r.get(0),
        )
        .map_err(|e| AppError::Invalid(format!("备份文件读不出表结构：{e}")))?;
    clean_sidecars(path);
    if tables < 3 {
        return Err(AppError::Invalid(
            "这个文件不像 UrbanSafe 的数据库备份".into(),
        ));
    }
    Ok(())
}

/// 准备恢复：校验后抄到 pending，重启时生效
pub fn prepare_restore(db_path: &Path, name: &str) -> Result<()> {
    let name = name.trim();
    if name.is_empty() || name.contains('/') || name.contains('\\') || name.contains("..") {
        return Err(AppError::Invalid("备份文件名不合法".into()));
    }
    let src = dir(db_path).join(name);
    if !src.is_file() {
        return Err(AppError::NotFound(format!("找不到备份：{name}")));
    }
    validate(&src)?;
    std::fs::copy(&src, pending_path(db_path))
        .map_err(|e| AppError::Invalid(format!("写入待恢复文件失败：{e}")))?;
    Ok(())
}

/// 直接在主库位置恢复最新一份可用备份（启动时库坏了才用，此时没人占用文件）
pub fn restore_latest_in_place(db_path: &Path) -> Result<Option<String>> {
    for entry in list(db_path) {
        let src = dir(db_path).join(&entry.name);
        if validate(&src).is_err() {
            continue;
        }
        for suffix in ["-wal", "-shm"] {
            let extra = PathBuf::from(format!("{}{suffix}", db_path.display()));
            let _ = std::fs::remove_file(extra);
        }
        std::fs::copy(&src, db_path)
            .map_err(|e| AppError::Invalid(format!("从备份恢复失败：{e}")))?;
        restore_media(db_path);
        return Ok(Some(entry.name));
    }
    Ok(None)
}

/// 启动时调用：有待恢复文件就替换主库。返回被替换进来的备份名（无则 None）
pub fn apply_pending(db_path: &Path) -> Result<Option<String>> {
    let pending = pending_path(db_path);
    if !pending.is_file() {
        return Ok(None);
    }
    validate(&pending)?;
    if db_path.is_file() {
        let dir = dir(db_path);
        std::fs::create_dir_all(&dir)
            .map_err(|e| AppError::Invalid(format!("创建备份目录失败：{e}")))?;
        let keep = dir.join(format!("urbsafe-before-restore-{}.db", now_ms()));
        std::fs::copy(db_path, &keep)
            .map_err(|e| AppError::Invalid(format!("恢复前备份当前库失败：{e}")))?;
    }
    // 旧库的 -wal/-shm 留着会把过期的页盖到新库上
    for suffix in ["-wal", "-shm"] {
        let extra = PathBuf::from(format!("{}{suffix}", db_path.display()));
        let _ = std::fs::remove_file(extra);
    }
    std::fs::rename(&pending, db_path).or_else(|_| {
        std::fs::copy(&pending, db_path).and_then(|_| std::fs::remove_file(&pending))
    })
    .map_err(|e| AppError::Invalid(format!("替换数据库失败：{e}")))?;
    // 库换回旧时间点后，被引用但已不存在的照片从共享仓库补回来
    let back = restore_media(db_path);
    if back > 0 {
        eprintln!("恢复备份后补回照片 {back} 张");
    }
    Ok(Some(PENDING_NAME.to_string()))
}

/// 照片目录占用（字节数, 张数）
pub fn photos_size(db_path: &Path) -> (u64, usize) {
    let Some(base) = db_path.parent() else {
        return (0, 0);
    };
    let dir = base.join(crate::media::DIR_NAME);
    let Ok(rd) = std::fs::read_dir(&dir) else {
        return (0, 0);
    };
    let mut bytes = 0;
    let mut count = 0;
    for e in rd.flatten() {
        let p = e.path();
        if p.is_file() {
            bytes += e.metadata().map(|m| m.len()).unwrap_or(0);
            count += 1;
        }
    }
    (bytes, count)
}

pub fn file_len(path: &Path) -> u64 {
    std::fs::metadata(path).map(|m| m.len()).unwrap_or(0)
}

/// 手动备份与每日备份分开计数：手动留 `KEEP` 份、每日留 `KEEP_DAILY` 份，
/// 免得每日备份把手动留底挤掉。`before-restore-*` / `before-del-project-*` /
/// `pre-migrate-*` 永不清理，那些是出问题时的最后一道保险。
fn prune_all(dir: &Path, protect: Option<&Path>) {
    prune_where(
        dir,
        KEEP,
        protect,
        |name| {
            name.starts_with("urbsafe-")
                && !name.starts_with(DAILY_PREFIX)
                && !name.contains("before-restore")
                && !name.contains("before-del-project")
        },
    );
    prune_where(dir, KEEP_DAILY, protect, |name| name.starts_with(DAILY_PREFIX));
    // 备份目录里的库不该带 -wal/-shm（只读校验偶尔会留下），顺手清掉
    if let Ok(rd) = std::fs::read_dir(dir) {
        for e in rd.flatten() {
            let p = e.path();
            if p.extension().map(|x| x == "db").unwrap_or(false) {
                clean_sidecars(&p);
            }
        }
    }
}

/// `protect` 是刚写出来的那一份：连续备份落在同一毫秒时按 mtime 排序分不出先后，
/// 必须显式排除，否则会把刚做好的备份删掉。
fn prune_where(dir: &Path, keep: usize, protect: Option<&Path>, matched: impl Fn(&str) -> bool) {
    let Ok(rd) = std::fs::read_dir(dir) else {
        return;
    };
    let mut items: Vec<(i64, PathBuf)> = rd
        .flatten()
        .map(|e| e.path())
        .filter(|p| p.extension().map(|x| x == "db").unwrap_or(false))
        .filter(|p| {
            let name = p
                .file_name()
                .map(|s| s.to_string_lossy().to_string())
                .unwrap_or_default();
            matched(&name)
        })
        .filter_map(|p| {
            let ms = std::fs::metadata(&p)
                .ok()
                .and_then(|m| m.modified().ok())
                .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
                .map(|d| d.as_millis() as i64)?;
            Some((ms, p))
        })
        .collect();
    items.sort_by(|a, b| b.0.cmp(&a.0));
    for (_, path) in items.into_iter().skip(keep) {
        if protect.map(|p| p == path.as_path()).unwrap_or(false) {
            continue;
        }
        let _ = std::fs::remove_file(path);
    }
}

fn entry_of(path: &Path) -> Result<BackupEntry> {
    let meta = std::fs::metadata(path)
        .map_err(|e| AppError::Invalid(format!("读备份信息失败：{e}")))?;
    let created = meta
        .modified()
        .ok()
        .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
        .map(|d| d.as_millis() as i64)
        .unwrap_or(0);
    let name = path
        .file_name()
        .map(|s| s.to_string_lossy().to_string())
        .unwrap_or_default();
    Ok(BackupEntry {
        kind: kind_of(&name).to_string(),
        name,
        bytes: meta.len(),
        created_ms: created,
    })
}

fn kind_of(name: &str) -> &'static str {
    if name.starts_with(DAILY_PREFIX) {
        "daily"
    } else if name.contains("before-restore") {
        "beforeRestore"
    } else if name.starts_with("pre-migrate") {
        "preMigrate"
    } else {
        "manual"
    }
}

fn sanitize(s: &str) -> String {
    let cleaned: String = s
        .trim()
        .chars()
        .filter(|c| c.is_ascii_alphanumeric() || *c == '-' || *c == '_')
        .collect();
    if cleaned.is_empty() {
        now_ms().to_string()
    } else {
        cleaned
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::db::open;

    /// 单测用的临时库目录：作用域结束时连目录一起删掉。
    ///
    /// 以前只建不删，`cargo test` 每跑一次就在 `%TEMP%` 里留 3～4 个 5 MB 的
    /// `urbsafe-bak-*` 目录，机器上堆了几十个、上百 MB。
    struct TempDir(PathBuf);

    impl Drop for TempDir {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.0);
        }
    }

    fn temp_db(tag: &str) -> (TempDir, PathBuf) {
        let dir = std::env::temp_dir().join(format!("urbsafe-bak-{tag}-{}", now_ms()));
        std::fs::create_dir_all(&dir).unwrap();
        // 备份目录跟着测试目录走，别写进真实的「文档」
        TEST_DOCS.with(|c| *c.borrow_mut() = Some(dir.clone()));
        let path = dir.join("urbsafe.db");
        (TempDir(dir), path)
    }

    #[test]
    fn legacy_backup_dir_moves_into_docs_and_is_removed() {
        let (_tmp, path) = temp_db("migrate");
        let docs = std::env::temp_dir().join(format!("urbsafe-docsmig-{}", now_ms()));
        std::fs::create_dir_all(&docs).unwrap();
        TEST_DOCS.with(|c| *c.borrow_mut() = Some(docs.clone()));

        // 旧位置：库旁边的 backups\（含照片仓库子目录）
        let legacy = legacy_dir(&path);
        std::fs::create_dir_all(legacy.join("_media")).unwrap();
        std::fs::write(legacy.join("urbsafe-20260101-000000.db"), b"db").unwrap();
        std::fs::write(legacy.join("_media").join("p1-1.jpg"), b"img").unwrap();

        let msg = migrate_legacy_dir(&path).expect("应该搬");
        assert!(msg.contains("已删除"), "{msg}");
        assert!(!legacy.exists(), "旧目录应删掉");
        let target = docs.join(DOCS_DIR_NAME);
        assert!(target.join("urbsafe-20260101-000000.db").is_file());
        assert!(target.join("_media").join("p1-1.jpg").is_file());

        // 搬过之后再调不再动作
        assert!(migrate_legacy_dir(&path).is_none());
        let _ = std::fs::remove_dir_all(&docs);
    }

    #[test]
    fn create_list_and_restore_roundtrip() {
        let (_tmp, path) = temp_db("roundtrip");
        let conn = open(&path).unwrap();
        let e = create(&conn, &path, "20260101-010203", "").unwrap();
        assert_eq!(e.name, "urbsafe-20260101-010203.db");
        assert!(e.bytes > 0);
        assert_eq!(list(&path).len(), 1);

        // pending 写入 + 应用
        prepare_restore(&path, &e.name).unwrap();
        assert!(pending_path(&path).is_file());
        assert!(apply_pending(&path).unwrap().is_some());
        assert!(!pending_path(&path).exists());
        // 恢复后还能正常打开
        let again = open(&path).unwrap();
        let n: i64 = again
            .query_row("SELECT COUNT(*) FROM sqlite_master", params![], |r| r.get(0))
            .unwrap();
        assert!(n > 0);
    }

    #[test]
    fn restore_rejects_traversal_and_foreign_files() {
        let (_tmp, path) = temp_db("reject");
        let _conn = open(&path).unwrap();
        assert!(prepare_restore(&path, "../urbsafe.db").is_err());
        assert!(prepare_restore(&path, "nope.db").is_err());

        // 放一个非数据库文件冒充备份
        let dir = dir(&path);
        std::fs::create_dir_all(&dir).unwrap();
        std::fs::write(dir.join("junk.db"), b"not a database").unwrap();
        assert!(prepare_restore(&path, "junk.db").is_err());
    }

    #[test]
    fn daily_backup_runs_once_per_day_and_keeps_own_quota() {
        let (_tmp, path) = temp_db("daily");
        let conn = open(&path).unwrap();

        let first = create_daily(&conn, &path, "20260101").unwrap().unwrap();
        assert_eq!(first.name, "urbsafe-daily-20260101.db");
        assert_eq!(first.kind, "daily");
        // 同一天再启动不应重复备份
        assert!(create_daily(&conn, &path, "20260101").unwrap().is_none());
        assert!(create_daily(&conn, &path, "20260102").unwrap().is_some());

        // 手动备份超过配额时，只清理手动备份，每日备份不受牵连
        for i in 0..(KEEP + 3) {
            create(&conn, &path, &format!("202603{:02}", i), "").unwrap();
        }
        let all = list(&path);
        let daily = all.iter().filter(|b| b.kind == "daily").count();
        let manual = all.iter().filter(|b| b.kind == "manual").count();
        assert_eq!(daily, 2);
        // 配额内，另外刚写出来的那一份永远受保护
        assert!(manual >= KEEP && manual <= KEEP + 1, "manual={manual}");
    }

    /// 照片、电子签名都只以文件形式存在 data\photos，库里存路径。
    /// 备份必须把照片一起收走，恢复时补回来，否则换个时间点恢复就全是空白图。
    #[test]
    fn backup_carries_photos_and_restores_them() {
        let (_tmp, path) = temp_db("media");
        let conn = open(&path).unwrap();
        let photos = path.parent().unwrap().join(crate::media::DIR_NAME);
        std::fs::create_dir_all(&photos).unwrap();
        let photo = photos.join("p00000000deadbeef-4.jpg");
        std::fs::write(&photo, b"jpeg").unwrap();

        // 备份：照片进共享仓库
        create(&conn, &path, "20260101-010202", "").unwrap();
        let store = media_store(&path);
        assert!(store.join("p00000000deadbeef-4.jpg").is_file());
        let (bytes, count) = media_store_size(&path);
        assert_eq!(count, 1);
        assert_eq!(bytes, 4);

        // 照片目录被清掉（换机器 / 误删）后恢复备份，照片应补回来
        std::fs::remove_file(&photo).unwrap();
        prepare_restore(&path, &list(&path).first().unwrap().name.clone()).unwrap();
        apply_pending(&path).unwrap();
        assert!(photo.is_file(), "恢复备份后照片没有被补回");
    }
}