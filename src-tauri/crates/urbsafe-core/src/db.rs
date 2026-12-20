use std::fmt;
use std::path::Path;

use rusqlite::{params, Connection};

/// 统一错误类型：命令层直接 to_string() 抛给前端
#[derive(Debug)]
pub enum AppError {
    Db(rusqlite::Error),
    NotFound(String),
    Invalid(String),
}

impl fmt::Display for AppError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            AppError::Db(e) => write!(f, "数据库错误：{e}"),
            AppError::NotFound(msg) => write!(f, "{msg}"),
            AppError::Invalid(msg) => write!(f, "参数不合法：{msg}"),
        }
    }
}

impl std::error::Error for AppError {}

impl From<rusqlite::Error> for AppError {
    fn from(value: rusqlite::Error) -> Self {
        AppError::Db(value)
    }
}

pub type Result<T> = std::result::Result<T, AppError>;

const SCHEMA_V1: &str = include_str!("schema_v1.sql");
const SCHEMA_V2: &str = include_str!("schema_v2.sql");
const SCHEMA_V3: &str = include_str!("schema_v3.sql");
const SCHEMA_V4: &str = include_str!("schema_v4.sql");
const SCHEMA_V5: &str = include_str!("schema_v5.sql");
const SCHEMA_V6: &str = include_str!("schema_v6.sql");
const SCHEMA_V7: &str = include_str!("schema_v7.sql");
const SCHEMA_V8: &str = include_str!("schema_v8.sql");
const SCHEMA_V9: &str = include_str!("schema_v9.sql");
const SCHEMA_V10: &str = include_str!("schema_v10.sql");
const SCHEMA_V13: &str = include_str!("schema_v13.sql");
const SCHEMA_V14: &str = include_str!("schema_v14.sql");
const SCHEMA_V15: &str = include_str!("schema_v15.sql");
const SCHEMA_V16: &str = include_str!("schema_v16.sql");
const SCHEMA_V17: &str = include_str!("schema_v17.sql");
const SCHEMA_V18: &str = include_str!("schema_v18.sql");
const SCHEMA_V19: &str = include_str!("schema_v19.sql");
const SCHEMA_V20: &str = include_str!("schema_v20.sql");
const SCHEMA_V21: &str = include_str!("schema_v21.sql");
const SCHEMA_V22: &str = include_str!("schema_v22.sql");
const SCHEMA_V23: &str = include_str!("schema_v23.sql");
const SCHEMA_V26: &str = include_str!("schema_v26.sql");
const SCHEMA_V27: &str = include_str!("schema_v27.sql");
const SCHEMA_V30: &str = include_str!("schema_v30.sql");

/// 当前结构版本。加版本块时同步 +1，`open()` 会据此决定要不要留迁移前快照。
pub const LATEST_VERSION: i64 = 30;

/// 打开（或创建）磁盘数据库：WAL + 外键 + 忙等待，桌面单机场景足够。
///
/// 打开已有库时多做两件事：
/// 1. 完整性自检（`quick_check`），库坏了直接报错并指向 backups，而不是带着坏库继续跑；
/// 2. 版本落后时先把旧库整份抄到 `backups\pre-migrate-vX-<ms>.db`，迁移出事能退回去。
pub fn open(path: &Path) -> Result<Connection> {
    if let Some(dir) = path.parent() {
        if !dir.as_os_str().is_empty() {
            std::fs::create_dir_all(dir).map_err(|e| AppError::Invalid(e.to_string()))?;
        }
    }
    let existed = path.is_file();
    let conn = Connection::open(path)?;
    tune(&conn)?;

    let mut upgraded_from = 0;
    if existed {
        let version = user_version(&conn)?;
        // 库比程序新：说明这是被更高版本的程序升级过的库（比如同时装了两个便携版，
        // 用旧的打开新的）。旧版不认识新表新列，硬写下去会把数据写坏，
        // 所以这里必须停下来，不能像「版本落后」那样继续跑。
        if version > LATEST_VERSION {
            return Err(AppError::Invalid(format!(
                "这个数据库是更新版本的程序建的（库 v{version}，本程序只支持到 v{LATEST_VERSION}）。\
                 请用最新的 UrbanSafe 打开；旧版继续写会把数据写坏。"
            )));
        }
        integrity_check(&conn)?;
        if version > 0 && version < LATEST_VERSION {
            snapshot_before_migrate(&conn, path, version)?;
            upgraded_from = version;
        }
    }

    migrate(&conn)?;

    // 刚升过版本：照片搬了家、老页释放了，VACUUM 一次把空洞还给磁盘。
    // 顺序要紧：VACUUM 的结果先进 WAL，后面那次 checkpoint 才会真正截短主库文件。
    if upgraded_from > 0 && upgraded_from < LATEST_VERSION {
        let _ = conn.execute_batch("VACUUM; PRAGMA wal_checkpoint(TRUNCATE);");
    }
    Ok(conn)
}

/// 完整性自检：坏库不给进，免得后面越写越烂
fn integrity_check(conn: &Connection) -> Result<()> {
    let msg: String = conn.query_row("PRAGMA quick_check(1)", params![], |r| r.get(0))?;
    if msg != "ok" {
        return Err(AppError::Invalid(format!(
            "数据库完整性检查未通过（{msg}）。请关闭程序，用备份目录（文档\\UrbanSafe备份）里最近的一份备份替换 data\\urbsafe.db 后重开。"
        )));
    }
    Ok(())
}

/// 只读判断库文件是否还读得出来：`quick_check` 通过就是好的。
/// 启动时用它区分「库真坏了（换备份）」和「这个版本自己出错（不要动库）」。
pub fn db_healthy(path: &Path) -> bool {
    if !path.is_file() {
        return false;
    }
    // 只读打开 WAL 库会顺手建 -shm；记下「打开前有没有」，只清本次新建的那一只。
    // -wal 一个字都不能删：进程被强杀、断电、更新覆盖重启都会留下没 checkpoint 的
    // 写入，它就躺在 -wal 里。在这里删掉 = 把用户刚填的数据扔掉（2026-12 就栽过：
    // 插件「有限空间」保存成功，重开程序数据全回退）。
    let shm = std::path::PathBuf::from(format!("{}-shm", path.display()));
    let had_shm = shm.exists();
    let Ok(conn) = Connection::open_with_flags(
        path,
        rusqlite::OpenFlags::SQLITE_OPEN_READ_ONLY,
    ) else {
        return false;
    };
    let ok = matches!(
        conn.query_row("PRAGMA quick_check(1)", params![], |r| r.get::<_, String>(0)),
        Ok(ref msg) if msg == "ok"
    );
    drop(conn);
    if !had_shm {
        let _ = std::fs::remove_file(&shm);
    }
    ok
}

/// 只读库的结构版本（打不开返回 None）。启动时先问一句，好在「库比程序新」时
/// 给出人话提示，而不是让它落进「升级失败」那段冷冰冰的兜底文案。
pub fn read_version(path: &Path) -> Option<i64> {
    if !path.is_file() {
        return None;
    }
    // 同 db_healthy：只清本次新建的 -shm，-wal 里可能是还没落盘的写入
    let shm = std::path::PathBuf::from(format!("{}-shm", path.display()));
    let had_shm = shm.exists();
    let conn = Connection::open_with_flags(path, rusqlite::OpenFlags::SQLITE_OPEN_READ_ONLY).ok()?;
    let v = user_version(&conn).ok();
    drop(conn);
    if !had_shm {
        let _ = std::fs::remove_file(&shm);
    }
    v
}

/// 迁移前整份快照：先 checkpoint 把 WAL 收回主库，再拷文件
fn snapshot_before_migrate(conn: &Connection, path: &Path, version: i64) -> Result<()> {
    // 备份目录由 backup::dir 统一解析（默认在「文档」，不是库旁边）
    let dir = crate::backup::dir(path);
    std::fs::create_dir_all(&dir)
        .map_err(|e| AppError::Invalid(format!("创建备份目录失败：{e}")))?;
    let _ = conn.execute_batch("PRAGMA wal_checkpoint(TRUNCATE);");
    let target = dir.join(format!("pre-migrate-v{version}-{}.db", now_ms()));
    std::fs::copy(path, &target)
        .map_err(|e| AppError::Invalid(format!("迁移前备份失败：{e}")))?;
    trim_pre_migrate(&dir);
    Ok(())
}

/// 迁移前快照保留份数：按"最近 N 份"计，**不分版本**。
///
/// 早先按版本分组各留 2 份，结构每升一版就多一档，v13→v30 攒了 17 个、5 MB，
/// 而旧版本快照的回退价值为零——退回旧库等于丢掉之后所有数据，程序下次启动还会把它再迁上来。
/// 真正有用的只有最近一两次迁移前的库。
const KEEP_PRE_MIGRATE: usize = 2;

/// 把 pre-migrate 快照清到只剩最近 `KEEP_PRE_MIGRATE` 份（跨版本统一计）
fn trim_pre_migrate(dir: &Path) {
    let Ok(rd) = std::fs::read_dir(dir) else {
        return;
    };
    let mut items: Vec<(std::time::SystemTime, std::path::PathBuf)> = rd
        .flatten()
        .map(|e| e.path())
        .filter(|p| {
            p.extension().map(|x| x == "db").unwrap_or(false)
                && p.file_name()
                    .map(|n| n.to_string_lossy().starts_with("pre-migrate-"))
                    .unwrap_or(false)
        })
        .filter_map(|p| {
            let t = std::fs::metadata(&p).ok()?.modified().ok()?;
            Some((t, p))
        })
        .collect();
    items.sort_by(|a, b| b.0.cmp(&a.0));
    for (_, path) in items.into_iter().skip(KEEP_PRE_MIGRATE) {
        let _ = std::fs::remove_file(&path);
        for suffix in ["-wal", "-shm"] {
            let extra = std::path::PathBuf::from(format!("{}{suffix}", path.display()));
            let _ = std::fs::remove_file(extra);
        }
    }
}

/// 内存库：单元测试与预览用
pub fn open_in_memory() -> Result<Connection> {
    let conn = Connection::open_in_memory()?;
    tune(&conn)?;
    migrate(&conn)?;
    Ok(conn)
}

fn tune(conn: &Connection) -> Result<()> {
    conn.pragma_update(None, "journal_mode", "WAL")?;
    conn.pragma_update(None, "foreign_keys", "ON")?;
    conn.pragma_update(None, "busy_timeout", 5_000)?;
    conn.pragma_update(None, "synchronous", "NORMAL")?;
    Ok(())
}

fn user_version(conn: &Connection) -> Result<i64> {
    Ok(conn.query_row("PRAGMA user_version", params![], |row| row.get(0))?)
}

/// 只用 PRAGMA user_version 做版本推进，够用且不引入额外依赖。
///
/// 每个版本「建表 + 提版本号」必须在同一个事务里：`user_version` 存在库头里，
/// 事务内设置会跟着一起提交或回滚。之前把 `pragma_update` 放在 commit 之后，
/// 万一它失败（磁盘满、被杀进程）就是「表已建好、版本没升」，下次启动重跑同一段。
pub fn migrate(conn: &Connection) -> Result<()> {
    let mut version = user_version(conn)?;

    if version < 1 {
        let tx = conn.unchecked_transaction()?;
        tx.execute_batch(SCHEMA_V1)?;
        tx.pragma_update(None, "user_version", 1)?;
        tx.commit()?;
        version = 1;
    }

    if version < 2 {
        let tx = conn.unchecked_transaction()?;
        tx.execute_batch(SCHEMA_V2)?;
        tx.pragma_update(None, "user_version", 2)?;
        tx.commit()?;
        version = 2;
    }

    // 后续版本在这里顺序追加：
    if version < 3 {
        let tx = conn.unchecked_transaction()?;
        tx.execute_batch(SCHEMA_V3)?;
        tx.pragma_update(None, "user_version", 3)?;
        tx.commit()?;
        version = 3;
    }

    if version < 4 {
        let tx = conn.unchecked_transaction()?;
        tx.execute_batch(SCHEMA_V4)?;
        tx.pragma_update(None, "user_version", 4)?;
        tx.commit()?;
        version = 4;
    }

    // v5：隐患排查下线（删 hazard 表），新增安全日志表
    if version < 5 {
        let tx = conn.unchecked_transaction()?;
        tx.execute_batch(SCHEMA_V5)?;
        tx.pragma_update(None, "user_version", 5)?;
        tx.commit()?;
        version = 5;
    }

    // v6：基础数据新增「作业班组」台账
    if version < 6 {
        let tx = conn.unchecked_transaction()?;
        tx.execute_batch(SCHEMA_V6)?;
        tx.pragma_update(None, "user_version", 6)?;
        tx.commit()?;
        version = 6;
    }

    // v7：电子签名（专职安全员签名图片）
    if version < 7 {
        let tx = conn.unchecked_transaction()?;
        tx.execute_batch(SCHEMA_V7)?;
        tx.pragma_update(None, "user_version", 7)?;
        tx.commit()?;
        version = 7;
    }

    // v8：安全违约处罚单（单据、收款账户预设、企业 Logo 配置）
    if version < 8 {
        let tx = conn.unchecked_transaction()?;
        tx.execute_batch(SCHEMA_V8)?;
        tx.pragma_update(None, "user_version", 8)?;
        tx.commit()?;
        version = 8;
    }

    // v9：单证抬头可自定义
    if version < 9 {
        let tx = conn.unchecked_transaction()?;
        tx.execute_batch(SCHEMA_V9)?;
        tx.pragma_update(None, "user_version", 9)?;
        tx.commit()?;
        version = 9;
    }

    // v10：检查记录（检查记录表 + 隐患整改通知书 + 整改回复单）
    if version < 10 {
        let tx = conn.unchecked_transaction()?;
        tx.execute_batch(SCHEMA_V10)?;
        tx.pragma_update(None, "user_version", 10)?;
        tx.commit()?;
        version = 10;
    }

    // v11：照片文件化（库里照片 data URL 搬成 data\photos 下的文件，只留相对路径）
    if version < 11 {
        let tx = conn.unchecked_transaction()?;
        crate::media::migrate_photos(&tx)?;
        tx.pragma_update(None, "user_version", 11)?;
        tx.commit()?;
        version = 11;
    }

    // v12：电子签名与企业 Logo 同样搬成文件（它们和照片共用 data\photos）
    if version < 12 {
        let tx = conn.unchecked_transaction()?;
        crate::media::migrate_images(&tx)?;
        tx.pragma_update(None, "user_version", 12)?;
        tx.commit()?;
        version = 12;
    }

    // v13：隐患闭环台账（隐患行自带整改状态 / 复核日期 / 复核说明）
    if version < 13 {
        let tx = conn.unchecked_transaction()?;
        tx.execute_batch(SCHEMA_V13)?;
        tx.pragma_update(None, "user_version", 13)?;
        tx.commit()?;
        version = 13;
    }

    // v14：参建单位加业务范围（供应 / 维保两类单位也要登记）
    if version < 14 {
        let tx = conn.unchecked_transaction()?;
        tx.execute_batch(SCHEMA_V14)?;
        tx.pragma_update(None, "user_version", 14)?;
        tx.commit()?;
        version = 14;
    }

    // v15：日志隐患也能立账（log_hazard），罚单记关联隐患（penalty.hazard_ids）。
    // inspection_hazard 不动，检查记录三份文书的导出产物保持原样。
    if version < 15 {
        let tx = conn.unchecked_transaction()?;
        tx.execute_batch(SCHEMA_V15)?;
        tx.pragma_update(None, "user_version", 15)?;
        tx.commit()?;
        version = 15;
    }

    // v16：隐患合成一张 hazard 表（检查记录 + 日志立账），工程档案三家单位引用参建单位
    if version < 16 {
        let tx = conn.unchecked_transaction()?;
        tx.execute_batch(SCHEMA_V16)?;
        tx.pragma_update(None, "user_version", 16)?;
        tx.commit()?;
        version = 16;
    }

    // v17：签字位「贴电子签名 / 用输入文字」的显式开关（sig_off）
    if version < 17 {
        let tx = conn.unchecked_transaction()?;
        tx.execute_batch(SCHEMA_V17)?;
        tx.pragma_update(None, "user_version", 17)?;
        tx.commit()?;
        version = 17;
    }

    // v18：插件自己的键值存储（插件不许碰底座业务表，见 plugin.rs 顶部说明）
    if version < 18 {
        let tx = conn.unchecked_transaction()?;
        tx.execute_batch(SCHEMA_V18)?;
        tx.pragma_update(None, "user_version", 18)?;
        tx.commit()?;
        version = 18;
    }

    // v19：危大工程台账（自建分部分项 + 台账行；内置 32 条判据在 hazardwork.rs）
    if version < 19 {
        let tx = conn.unchecked_transaction()?;
        tx.execute_batch(SCHEMA_V19)?;
        tx.pragma_update(None, "user_version", 19)?;
        tx.commit()?;
        version = 19;
    }

    // v20：危大台账自定义参数的单位（hw_entry.units，键与 params 对齐）
    if version < 20 {
        let tx = conn.unchecked_transaction()?;
        tx.execute_batch(SCHEMA_V20)?;
        tx.pragma_update(None, "user_version", 20)?;
        tx.commit()?;
        version = 20;
    }

    // v21：人员「归口部门」（person.dept，机构图部门框用；空 = 按岗位归口推断）
    if version < 21 {
        let tx = conn.unchecked_transaction()?;
        tx.execute_batch(SCHEMA_V21)?;
        tx.pragma_update(None, "user_version", 21)?;
        tx.commit()?;
        version = 21;
    }

    // v22：部门表 + 岗位表（org_dept / org_post）+ person.dept_id
    if version < 22 {
        let tx = conn.unchecked_transaction()?;
        tx.execute_batch(SCHEMA_V22)?;
        tx.pragma_update(None, "user_version", 22)?;
        tx.commit()?;
        version = 22;
    }

    // v23：岗位层级细分为四级 + 部门负责人岗位（org_post.leader）
    if version < 23 {
        let tx = conn.unchecked_transaction()?;
        tx.execute_batch(SCHEMA_V23)?;
        crate::org::migrate_v23(&tx)?;
        tx.pragma_update(None, "user_version", 23)?;
        tx.commit()?;
        version = 23;
    }

    // v24：班子岗位层级归一（第二级只留三个副职，其余进班子成员）
    if version < 24 {
        let tx = conn.unchecked_transaction()?;
        crate::org::normalize_levels(&tx)?;
        tx.pragma_update(None, "user_version", 24)?;
        tx.commit()?;
        version = 24;
    }

    // v25：补「项目经理部」「项目监理部」两个归口部门
    if version < 25 {
        let tx = conn.unchecked_transaction()?;
        crate::org::migrate_v25(&tx)?;
        tx.pragma_update(None, "user_version", 25)?;
        tx.commit()?;
        version = 25;
    }

    // v26：组织架构种子只种一次（老库视为已种，不做任何补齐，删掉的就是删掉了）
    // 注意只给「真的种过」的工程打标记：v25 迁移本身会给每个工程建「项目经理部 / 项目监理部」
    // 两个归口部门，全新建的库也躲不过，所以不能拿「有没有部门」当判据——
    // 要看有没有条线部门 / 有没有班子岗位。否则新库一上来就是空组织架构。
    if version < 26 {
        let tx = conn.unchecked_transaction()?;
        tx.execute_batch(SCHEMA_V26)?;
        tx.execute(
            "INSERT OR IGNORE INTO org_meta (project_id, seeded) \
             SELECT p.id, 1 FROM project p \
             WHERE EXISTS (SELECT 1 FROM org_dept d WHERE d.project_id = p.id \
                           AND TRIM(d.name) NOT IN ('项目经理部', '项目监理部')) \
                OR EXISTS (SELECT 1 FROM org_post o WHERE o.project_id = p.id \
                           AND (o.dept_id IS NULL OR TRIM(o.dept_id) = ''))",
            params![],
        )?;
        tx.pragma_update(None, "user_version", 26)?;
        tx.commit()?;
        version = 26;
    }

    // v27：工程档案补五方责任主体（勘察 / 设计）、单体数量、结构形式、占地面积、
    // 安全文明施工费、承包范围、地上 / 地下层数，供「工程概况表」导出
    if version < 27 {
        let tx = conn.unchecked_transaction()?;
        tx.execute_batch(SCHEMA_V27)?;
        tx.pragma_update(None, "user_version", 27)?;
        tx.commit()?;
        version = 27;
    }

    // v30：删掉 v28 回收站、v29 修改留痕遗留的两张旁路表。功能本身已移除，
    // 表里也没有业务数据，留着只会让人以为还有入口。
    // （v28 / v29 的建表块已随功能一起删除，所以 27 的老库一路走到这里时
    //   这两张表可能压根不存在，DROP 必须带 IF EXISTS）
    if version < 30 {
        let tx = conn.unchecked_transaction()?;
        tx.execute_batch(SCHEMA_V30)?;
        tx.pragma_update(None, "user_version", 30)?;
        tx.commit()?;
        version = 30;
    }

    let _ = version;
    Ok(())
}

/// 毫秒时间戳，用于生成本地唯一 id
pub fn now_ms() -> i64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis() as i64)
        .unwrap_or(0)
}

/// 生成业务主键：`<前缀>-<毫秒戳>-<序号>`。
/// 纯时间戳在同一毫秒内连续插入会撞主键（批量导入尤其明显），因此追加进程内自增序号。
pub fn new_id(prefix: &str) -> String {
    use std::sync::atomic::{AtomicU64, Ordering};
    static COUNTER: AtomicU64 = AtomicU64::new(0);
    let n = COUNTER.fetch_add(1, Ordering::Relaxed);
    format!("{prefix}-{}-{n:03}", now_ms())
}

#[cfg(test)]
mod tests {
    use super::*;

    /// pre-migrate 快照按"最近 2 份"清理，跨版本统一计；手动备份不能被牵连
    #[test]
    fn pre_migrate_trim_keeps_latest_two_across_versions() {
        let dir = std::env::temp_dir().join(format!("urbsafe-trim-{}", now_ms()));
        std::fs::create_dir_all(&dir).unwrap();
        let names = [
            "pre-migrate-v13-1000.db",
            "pre-migrate-v20-2000.db",
            "pre-migrate-v27-3000.db",
            "pre-migrate-v28-4000.db",
            "pre-migrate-v29-5000.db",
        ];
        for (i, n) in names.iter().enumerate() {
            let p = dir.join(n);
            std::fs::write(&p, b"x").unwrap();
            // 拉开 mtime，免得同一毫秒分不出先后
            let t = std::time::SystemTime::now() + std::time::Duration::from_secs(i as u64);
            std::fs::File::options()
                .write(true)
                .open(&p)
                .unwrap()
                .set_modified(t)
                .unwrap();
        }
        let manual = dir.join("urbsafe-20261201-101010.db");
        std::fs::write(&manual, b"x").unwrap();

        trim_pre_migrate(&dir);

        let mut left: Vec<String> = std::fs::read_dir(&dir)
            .unwrap()
            .flatten()
            .map(|e| e.file_name().to_string_lossy().to_string())
            .filter(|n| n.starts_with("pre-migrate-"))
            .collect();
        left.sort();
        assert_eq!(left.len(), KEEP_PRE_MIGRATE, "left={left:?}");
        assert_eq!(
            left,
            vec![
                "pre-migrate-v28-4000.db".to_string(),
                "pre-migrate-v29-5000.db".to_string()
            ]
        );
        assert!(manual.is_file(), "手动备份不能被 pre-migrate 清理牵连");
        std::fs::remove_dir_all(&dir).ok();
    }

    /// 启动体检（db_healthy / read_version）只读打开库，**不能**顺手删掉 -wal：
    /// 上次进程被强杀时没 checkpoint 的写入就存在那里，删了等于把用户数据扔了。
    #[test]
    fn health_probe_keeps_uncheckpointed_wal() {
        let dir = std::env::temp_dir().join(format!("urbsafe-wal-{}", now_ms()));
        std::fs::create_dir_all(&dir).unwrap();
        let path = dir.join("urbsafe.db");

        // 写完故意不 checkpoint，并把连接泄漏掉，模拟「进程被强杀 / 断电」
        let conn = open(&path).unwrap();
        conn.execute_batch(
            "PRAGMA wal_autocheckpoint=0;
             CREATE TABLE IF NOT EXISTS probe (v TEXT);
             INSERT INTO probe (v) VALUES ('刚填的');",
        )
        .unwrap();
        let wal = dir.join("urbsafe.db-wal");
        assert!(wal.is_file(), "写入后应当留下 -wal");
        assert!(
            std::fs::metadata(&wal).map(|m| m.len()).unwrap_or(0) > 0,
            "-wal 里应当有没落盘的内容"
        );
        std::mem::forget(conn);

        // 启动体检：这两步都会只读打开库
        assert!(db_healthy(&path), "库本身是好的");
        assert_eq!(read_version(&path), Some(LATEST_VERSION));

        assert!(wal.is_file(), "体检不能删 -wal");
        let again = open(&path).unwrap();
        let n: i64 = again
            .query_row("SELECT COUNT(*) FROM probe WHERE v = '刚填的'", [], |r| {
                r.get(0)
            })
            .unwrap();
        assert_eq!(n, 1, "没 checkpoint 的写入必须还能读出来");
        drop(again);

        std::fs::remove_dir_all(&dir).ok();
    }

    /// 老库（只有 v1 结构、user_version=1）应能原地升级到 v2，不丢数据
    #[test]
    fn migrates_v1_database_in_place() {
        let dir = std::env::temp_dir().join(format!("urbsafe-mig-{}", now_ms()));
        std::fs::create_dir_all(&dir).unwrap();
        let path = dir.join("v1.db");

        {
            let old = Connection::open(&path).unwrap();
            old.execute_batch(SCHEMA_V1).unwrap();
            old.pragma_update(None, "user_version", 1).unwrap();
        }

        let conn = open(&path).unwrap();
        let version: i64 = conn
            .query_row("PRAGMA user_version", params![], |row| row.get(0))
            .unwrap();
        assert_eq!(version, LATEST_VERSION);

        let person_cols: i64 = conn
            .query_row(
                "SELECT COUNT(*) FROM pragma_table_info('person') \
                 WHERE name IN ('cert_type','trade','entry_date','status')",
                params![],
                |row| row.get(0),
            )
            .unwrap();
        assert_eq!(person_cols, 4);

        // v4：实名制身份信息四件套
        let identity_cols: i64 = conn
            .query_row(
                "SELECT COUNT(*) FROM pragma_table_info('person') \
                 WHERE name IN ('id_card_no','id_address','age','ethnicity')",
                params![],
                |row| row.get(0),
            )
            .unwrap();
        assert_eq!(identity_cols, 4);

        let project_cols: i64 = conn
            .query_row(
                "SELECT COUNT(*) FROM pragma_table_info('project') \
                 WHERE name IN ('build_area','invest_wan','permit_no')",
                params![],
                |row| row.get(0),
            )
            .unwrap();
        assert_eq!(project_cols, 3);

        let archived_cols: i64 = conn
            .query_row(
                "SELECT COUNT(*) FROM pragma_table_info('project') WHERE name = 'archived'",
                params![],
                |row| row.get(0),
            )
            .unwrap();
        assert_eq!(archived_cols, 1);

        // v5：老的「隐患排查」已下线，v1 那套 hazard 列（code / level / responsible_org…）
        // 必须不在；v16 复用 `hazard` 这个名字装「检查记录 + 日志立账」的统一隐患表，
        // 靠新列 source / source_id / inspection_id 认人。
        let legacy_hazard_cols: i64 = conn
            .query_row(
                "SELECT COUNT(*) FROM pragma_table_info('hazard') \
                 WHERE name IN ('code','level','responsible_org','found_at')",
                params![],
                |row| row.get(0),
            )
            .unwrap();
        assert_eq!(legacy_hazard_cols, 0);

        let unified_hazard_cols: i64 = conn
            .query_row(
                "SELECT COUNT(*) FROM pragma_table_info('hazard') \
                 WHERE name IN ('source','source_id','inspection_id','penalty_id','source_date')",
                params![],
                |row| row.get(0),
            )
            .unwrap();
        assert_eq!(unified_hazard_cols, 5);

        let log_cols: i64 = conn
            .query_row(
                "SELECT COUNT(*) FROM pragma_table_info('safety_log') \
                 WHERE name IN ('log_date','weather','work_content','main_risk','activity', \
                 'check_site','check_major','check_machine','check_violation','check_hazard', \
                 'signer','items_json')",
                params![],
                |row| row.get(0),
            )
            .unwrap();
        assert_eq!(log_cols, 12);

        // v6：作业班组表与索引
        let crew_cols: i64 = conn
            .query_row(
                "SELECT COUNT(*) FROM pragma_table_info('crew') \
                 WHERE name IN ('name','trade','org_id','leader','phone','headcount','entry_date','status')",
                params![],
                |row| row.get(0),
            )
            .unwrap();
        assert_eq!(crew_cols, 8);

        let crew_idx: i64 = conn
            .query_row(
                "SELECT COUNT(*) FROM sqlite_master WHERE type = 'index' AND tbl_name = 'crew'",
                params![],
                |row| row.get(0),
            )
            .unwrap();
        assert!(crew_idx >= 2, "班组表应建立工程+类别、单位两个索引");

        // v7：电子签名表（工程 + 姓名唯一）
        let sig_cols: i64 = conn
            .query_row(
                "SELECT COUNT(*) FROM pragma_table_info('signature') \
                 WHERE name IN ('project_id','name','image','updated_at')",
                params![],
                |row| row.get(0),
            )
            .unwrap();
        assert_eq!(sig_cols, 4);

        let sig_unique: i64 = conn
            .query_row(
                "SELECT COUNT(*) FROM sqlite_master WHERE type = 'index' AND tbl_name = 'signature'",
                params![],
                |row| row.get(0),
            )
            .unwrap();
        assert!(sig_unique >= 2, "签名表应有唯一约束索引与工程索引");

        // v19：危大工程台账两张表（内置判据在代码里，库只存自建分部分项与台账行）
        let hw_entry_cols: i64 = conn
            .query_row(
                "SELECT COUNT(*) FROM pragma_table_info('hw_entry') \
                 WHERE name IN ('cat','code','def_id','name','part','params','level','reasons','manual')",
                params![],
                |row| row.get(0),
            )
            .unwrap();
        assert_eq!(hw_entry_cols, 9, "危大工程台账行应含类型/编号/参数/等级等列");

        let hw_def_cols: i64 = conn
            .query_row(
                "SELECT COUNT(*) FROM pragma_table_info('hw_def') \
                 WHERE name IN ('cat','name','params','note')",
                params![],
                |row| row.get(0),
            )
            .unwrap();
        assert_eq!(hw_def_cols, 4, "自建分部分项应有名称与参数项");

        // v8：安全违约处罚单三张表
        let penalty_cols: i64 = conn
            .query_row(
                "SELECT COUNT(*) FROM pragma_table_info('penalty') \
                 WHERE name IN ('serial','occur_date','occur_time','project_name','unit','manager', \
                 'inspector','amount','reasons_json','photos_json','account_name','account_no', \
                 'account_bank')",
                params![],
                |row| row.get(0),
            )
            .unwrap();
        assert_eq!(penalty_cols, 13);

        let account_cols: i64 = conn
            .query_row(
                "SELECT COUNT(*) FROM pragma_table_info('penalty_account') \
                 WHERE name IN ('account_name','account_no','bank','sort')",
                params![],
                |row| row.get(0),
            )
            .unwrap();
        assert_eq!(account_cols, 4);

        let config_cols: i64 = conn
            .query_row(
                "SELECT COUNT(*) FROM pragma_table_info('penalty_config') \
                 WHERE name IN ('project_id','logo')",
                params![],
                |row| row.get(0),
            )
            .unwrap();
        assert_eq!(config_cols, 2);

        // 老数据仍在
        let projects: i64 = conn
            .query_row("SELECT COUNT(*) FROM project", params![], |row| row.get(0))
            .unwrap();
        assert_eq!(projects, 1);

        drop(conn);
        let _ = std::fs::remove_dir_all(&dir);
    }

    /// 库比程序新（用旧版打开新版库）必须拒绝，不能硬跑
    #[test]
    fn refuses_database_newer_than_program() {
        let dir = std::env::temp_dir().join(format!("urbsafe-newer-{}", now_ms()));
        std::fs::create_dir_all(&dir).unwrap();
        let path = dir.join("newer.db");
        {
            let c = Connection::open(&path).unwrap();
            c.execute_batch(SCHEMA_V1).unwrap();
            c.pragma_update(None, "user_version", LATEST_VERSION + 1)
                .unwrap();
        }
        let err = open(&path).err().expect("库版本高于程序时必须报错");
        let msg = err.to_string();
        assert!(msg.contains("更新版本"), "错误信息应说明库比程序新：{msg}");
        let _ = std::fs::remove_dir_all(&dir);
    }
}