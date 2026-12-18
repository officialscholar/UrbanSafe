//! 插件：`plugins\<id>\` 一个文件夹就是一个工具，放进目录、重启即在导航里出现。
//!
//! 为什么这样做（而不把每个工具都编进 exe）：
//!   * 工具越加越多，改一行界面就要重编 5 MB 的 exe、再让所有人重装；
//!   * 插件只依赖宿主暴露的接口（导航、工程上下文、插件自己的键值存储），
//!     所以「加一个工具」= 复制一个文件夹，不动程序本体。
//!
//! 铁律（和导出产物那条同级）：
//!   1. 插件**碰不到**底座的表：只能读写 `plugin_kv` 里自己名下的行。
//!      检查记录三件套、处罚单、日志 CSV 的口径不许被插件影响。
//!   2. 插件资源只能从它自己的目录里取（`resolve` 做 canonicalize + 前缀校验），
//!      路径里出现 `..`、绝对路径一律拒绝。
//!   3. 单个资源上限 8 MB，单个键值上限 256 KB：插件是工具，不是文件柜。
//!
//! 目录约定：
//! ```text
//! UrbanSafe.exe
//! plugins\                        ← 也可以放 data\plugins\（便携包换机时跟着 data 走）
//!   风险辨识\
//!     plugin.json                  ← 清单（id 必须与文件夹同名）
//!     main.js                      ← 入口，普通脚本，调 UrbanSafePlugins.register({...})
//!     style.css                    ← 可选，跟着入口一起注入
//! ```

use std::path::{Path, PathBuf};
use std::sync::OnceLock;

use rusqlite::params;
use serde::{Deserialize, Serialize};

use crate::{AppError, Connection, Result};

const MAX_ASSET_BYTES: u64 = 8 * 1024 * 1024;
pub const MAX_VALUE_BYTES: usize = 256 * 1024;
const MAX_KEY_LEN: usize = 120;

/// 宿主 API 版本。插件清单里写 `api: 1`；以后接口不兼容再 +1。
pub const API_VERSION: i64 = 1;

fn default_entry() -> String {
    "main.js".into()
}

fn default_api() -> i64 {
    API_VERSION
}

/// plugin.json 的内容。字段都可省，只有 id / name 是必须的。
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PluginManifest {
    /// 唯一标识，必须和文件夹同名，小写字母/数字/短横线，3~32 位
    pub id: String,
    pub name: String,
    /// 放哪个导航分组；和内置分组同名就并进去，否则追加到导航末尾
    #[serde(default)]
    pub group: String,
    /// 导航图标，一个字符（◇ ✎ ⚖ 之类），省了就用「▣」
    #[serde(default)]
    pub icon: String,
    #[serde(default)]
    pub description: String,
    #[serde(default)]
    pub version: String,
    /// 入口脚本（相对插件目录）
    #[serde(default = "default_entry")]
    pub entry: String,
    /// 可选样式表（相对插件目录）
    #[serde(default)]
    pub style: String,
    /// 同组内排序，小的在前
    #[serde(default)]
    pub order: i64,
    /// 插件要求的宿主 API 版本
    #[serde(default = "default_api")]
    pub api: i64,
    /// 允许调用的 `ctx.api.xxx` 方法名白名单。
    ///
    /// 省了就是空表 = 一个 `ctx.api` 方法都不给（插件只能用 `ctx.data` 键值存自己的数据）。
    /// 这样做是因为插件的 `main.js` 就是本机代码，真正能拦住它的只有「不给它那把钥匙」：
    /// 想在插件里读基础数据、导出文件，必须在清单里逐个写明方法名，
    /// 用别的方法会在宿主侧直接抛错——审插件的人看清单就知道它能动什么。
    #[serde(default)]
    pub allow: Vec<String>,
    /// 扫描出来的目录（不给前端，避免把本机路径带进界面）
    #[serde(skip)]
    pub dir: PathBuf,
}

/// 清单校验失败的原因，扫描时跳过的插件会在 `scan_report` 里报出来
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PluginProblem {
    pub dir: String,
    pub message: String,
}

/* ============================ 目录与扫描 ============================ */

/// 插件目录候选：exe 同级 `plugins\` 优先，其次 `data\plugins\`（跟着数据走）。
pub fn roots(db_path: &Path) -> Vec<PathBuf> {
    let data_dir = db_path
        .parent()
        .map(|p| p.to_path_buf())
        .unwrap_or_else(|| PathBuf::from("."));
    let mut out = Vec::new();
    if let Some(app_dir) = data_dir.parent() {
        out.push(app_dir.join("plugins"));
    }
    out.push(data_dir.join("plugins"));
    out
}

/// 启动时把数据目录记下来，供自定义协议 `plugin://` 解析资源用
pub fn init(db_path: &Path) {
    let _ = ROOTS.set(roots(db_path));
}

static ROOTS: OnceLock<Vec<PathBuf>> = OnceLock::new();

fn cached_roots() -> Vec<PathBuf> {
    ROOTS.get().cloned().unwrap_or_default()
}

/// id 规则：小写字母 / 数字 / 短横线，3~32 位，且不能用保留字样
pub fn valid_id(id: &str) -> bool {
    let len = id.chars().count();
    (3..=32).contains(&len)
        && id
            .chars()
            .all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || c == '-')
        && id.chars().next().map(|c| c.is_ascii_alphanumeric()).unwrap_or(false)
        && !matches!(id, "plugin" | "assets" | "core" | "__proto__")
}

/// 相对路径不许跳出插件目录
fn safe_rel(rel: &str) -> bool {
    !rel.is_empty()
        && !rel.starts_with('/')
        && !rel.starts_with('\\')
        && !rel.contains(':')
        && !rel.split(['/', '\\']).any(|seg| seg == ".." || seg.is_empty())
}

/// 扫一遍插件目录。坏插件不拦启动，交给 `problems()` 报给界面。
pub fn scan(db_path: &Path) -> Vec<PluginManifest> {
    load(db_path).0
}

/// 扫描结果 + 每个加载失败的插件原因
pub fn scan_report(db_path: &Path) -> (Vec<PluginManifest>, Vec<PluginProblem>) {
    load(db_path)
}

fn load(db_path: &Path) -> (Vec<PluginManifest>, Vec<PluginProblem>) {
    let mut out: Vec<PluginManifest> = Vec::new();
    let mut problems: Vec<PluginProblem> = Vec::new();
    for root in roots(db_path) {
        let Ok(rd) = std::fs::read_dir(&root) else {
            continue;
        };
        let mut dirs: Vec<PathBuf> = rd
            .flatten()
            .map(|e| e.path())
            .filter(|p| p.is_dir())
            .collect();
        dirs.sort();
        for dir in dirs {
            let label = dir
                .file_name()
                .map(|s| s.to_string_lossy().to_string())
                .unwrap_or_default();
            if label.starts_with('_') || label.starts_with('.') {
                continue; // 下划线开头当作「暂时停用」，文档里会写
            }
            match read_manifest(&dir, &label) {
                Ok(m) if out.iter().any(|x| x.id == m.id) => {
                    // exe\plugins 里的同名插件优先，后面的静默忽略
                }
                Ok(m) => out.push(m),
                Err(e) => problems.push(PluginProblem {
                    dir: label,
                    message: e,
                }),
            }
        }
    }
    out.sort_by(|a, b| a.order.cmp(&b.order).then(a.name.cmp(&b.name)));
    (out, problems)
}

fn read_manifest(dir: &Path, label: &str) -> std::result::Result<PluginManifest, String> {
    let file = dir.join("plugin.json");
    let text = std::fs::read_to_string(&file)
        .map_err(|e| format!("读不到 plugin.json（{e}）"))?;
    let mut m: PluginManifest =
        serde_json::from_str(&text).map_err(|e| format!("plugin.json 不是合法 JSON：{e}"))?;
    m.id = m.id.trim().to_lowercase();
    m.name = m.name.trim().to_string();
    if !valid_id(&m.id) {
        return Err(format!("id「{}」不合规（小写字母/数字/短横线，3~32 位）", m.id));
    }
    if m.id != label.to_lowercase() {
        return Err(format!("id「{}」必须与文件夹名「{label}」一致", m.id));
    }
    if m.name.is_empty() || m.name.chars().count() > 24 {
        return Err("name 不能为空，且不超过 24 个字".into());
    }
    if m.api > API_VERSION {
        return Err(format!(
            "要求宿主 API v{}，当前只到 v{API_VERSION}，先升级 UrbanSafe",
            m.api
        ));
    }
    if !safe_rel(&m.entry) {
        return Err("entry 必须是插件目录内的相对路径".into());
    }
    let entry = dir.join(&m.entry);
    if !entry.is_file() {
        return Err(format!("入口 {} 不存在", m.entry));
    }
    if !m.style.is_empty() {
        if !safe_rel(&m.style) {
            return Err("style 必须是插件目录内的相对路径".into());
        }
        if !dir.join(&m.style).is_file() {
            return Err(format!("样式 {} 不存在", m.style));
        }
    }
    // allow 只接受「裸方法名」：带点、带空格、带括号的一律视为写错，宁可直接报错，
    // 也不要让它悄悄变成一条永远匹配不上的权限。
    for one in &m.allow {
        let t = one.trim();
        if t.is_empty()
            || !t
                .chars()
                .all(|c| c.is_ascii_alphanumeric() || c == '_')
        {
            return Err(format!(
                "allow 里的「{one}」不像一个 api 方法名（只能是小写字母/数字/下划线）"
            ));
        }
    }
    m.allow = m.allow.iter().map(|s| s.trim().to_string()).collect();
    m.dir = dir.to_path_buf();
    Ok(m)
}

/* ============================ 资源服务（plugin://） ============================ */

/// 把 `plugin://localhost/<id>/<相对路径>` 解成磁盘文件。
/// 先 canonicalize 再比前缀，`..`、软链跳出、绝对路径都拿不到目录外的文件。
pub fn resolve(rel: &str) -> Option<PathBuf> {
    let rel = rel.trim_start_matches('/');
    let (id, rest) = rel.split_once('/')?;
    if !valid_id(id) || !safe_rel(rest) {
        return None;
    }
    for root in cached_roots() {
        let base = root.join(id);
        if !base.is_dir() {
            continue;
        }
        let target = base.join(rest);
        let real = target.canonicalize().ok()?;
        let base_real = base.canonicalize().ok()?;
        if !real.starts_with(&base_real) || !real.is_file() {
            return None;
        }
        let size = std::fs::metadata(&real).ok()?.len();
        if size > MAX_ASSET_BYTES {
            return None;
        }
        return Some(real);
    }
    None
}

/* ============================ 插件自己的存储（plugin_kv） ============================ */

fn check_key(key: &str) -> Result<()> {
    if key.is_empty() || key.chars().count() > MAX_KEY_LEN {
        return Err(AppError::Invalid(format!(
            "键名不能为空且不超过 {MAX_KEY_LEN} 个字"
        )));
    }
    Ok(())
}

fn check_plugin(plugin: &str) -> Result<()> {
    if !valid_id(plugin) {
        return Err(AppError::Invalid(format!("插件 id「{plugin}」不合规")));
    }
    Ok(())
}

/// 读一个键；不存在返回 None
pub fn data_get(conn: &Connection, plugin: &str, key: &str) -> Result<Option<String>> {
    check_plugin(plugin)?;
    check_key(key)?;
    let mut stmt =
        conn.prepare("SELECT value FROM plugin_kv WHERE plugin_id = ?1 AND key = ?2")?;
    let row = stmt
        .query_row(params![plugin, key], |r| r.get::<_, String>(0))
        .map(Some)
        .or_else(|e| match e {
            rusqlite::Error::QueryReturnedNoRows => Ok(None),
            other => Err(other),
        })?;
    Ok(row)
}

/// 写一个键（覆盖）；值上限 256 KB
pub fn data_set(conn: &Connection, plugin: &str, key: &str, value: &str) -> Result<()> {
    check_plugin(plugin)?;
    check_key(key)?;
    if value.len() > MAX_VALUE_BYTES {
        return Err(AppError::Invalid(format!(
            "值太大（{} KB），单个键上限 {} KB——大文件请走导出目录，别塞进插件库",
            value.len() / 1024,
            MAX_VALUE_BYTES / 1024
        )));
    }
    conn.execute(
        "INSERT INTO plugin_kv (plugin_id, key, value, updated_at) VALUES (?1, ?2, ?3, datetime('now','localtime'))
         ON CONFLICT(plugin_id, key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at",
        params![plugin, key, value],
    )?;
    Ok(())
}

/// 列一个插件的全部键（按键名排序）
pub fn data_list(conn: &Connection, plugin: &str) -> Result<Vec<PluginEntry>> {
    check_plugin(plugin)?;
    let mut stmt = conn.prepare(
        "SELECT key, value, updated_at FROM plugin_kv WHERE plugin_id = ?1 ORDER BY key",
    )?;
    let rows = stmt
        .query_map(params![plugin], |r| {
            Ok(PluginEntry {
                key: r.get(0)?,
                value: r.get(1)?,
                updated_at: r.get(2)?,
            })
        })?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    Ok(rows)
}

/// 删一个键；本来就没有也算成功
pub fn data_delete(conn: &Connection, plugin: &str, key: &str) -> Result<()> {
    check_plugin(plugin)?;
    check_key(key)?;
    conn.execute(
        "DELETE FROM plugin_kv WHERE plugin_id = ?1 AND key = ?2",
        params![plugin, key],
    )?;
    Ok(())
}

/// 插件卸载时把它的键值一起清掉（界面上暂时没做入口，先留好）
pub fn data_purge(conn: &Connection, plugin: &str) -> Result<usize> {
    check_plugin(plugin)?;
    Ok(conn.execute("DELETE FROM plugin_kv WHERE plugin_id = ?1", params![plugin])?)
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PluginEntry {
    pub key: String,
    pub value: String,
    pub updated_at: String,
}

#[cfg(test)]
mod tests {
    use super::*;

    fn temp_plugin_dir(tag: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("urbsafe-plugin-{tag}-{}", crate::now_ms()));
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    fn write_plugin(root: &Path, id: &str, manifest: &str, entry: &str) {
        let dir = root.join(id);
        std::fs::create_dir_all(&dir).unwrap();
        std::fs::write(dir.join("plugin.json"), manifest).unwrap();
        std::fs::write(dir.join("main.js"), entry).unwrap();
    }

    #[test]
    fn scan_reads_valid_and_reports_broken() {
        let root = temp_plugin_dir("scan");
        let db = root.join("data").join("urbsafe.db");
        std::fs::create_dir_all(db.parent().unwrap()).unwrap();
        write_plugin(
            &root.join("plugins"),
            "risk-lite",
            r#"{"id":"risk-lite","name":"风险辨识","group":"风险管控","icon":"◇"}"#,
            "console.log(1)",
        );
        // id 与文件夹不一致 → 报问题，不拦启动
        write_plugin(
            &root.join("plugins"),
            "wrong-id",
            r#"{"id":"other","name":"错位"}"#,
            "console.log(1)",
        );
        let (list, problems) = load(&db);
        assert_eq!(list.len(), 1, "{list:?}");
        assert_eq!(list[0].id, "risk-lite");
        assert_eq!(list[0].entry, "main.js");
        assert_eq!(problems.len(), 1);
        let _ = std::fs::remove_dir_all(&root);
    }

    /// 插件只能用清单里列出来的 api 方法：没列的空表、写错的方法名都要能被拦住
    #[test]
    fn allow_list_is_validated_and_defaults_to_empty() {
        let root = temp_plugin_dir("allow");
        let db = root.join("data").join("urbsafe.db");
        std::fs::create_dir_all(db.parent().unwrap()).unwrap();
        let dir = root.join("plugins");
        write_plugin(
            &dir,
            "with-allow",
            r#"{"id":"with-allow","name":"带权限","allow":[" kbScan ","openUrl"]}"#,
            "console.log(1)",
        );
        // 省了 allow → 空表（一个 api 方法都不给），不是「全给」
        write_plugin(
            &dir,
            "no-allow",
            r#"{"id":"no-allow","name":"无权限"}"#,
            "console.log(1)",
        );
        // 写成 ctx.api.openUrl 这种 → 直接判清单不合规，别让它悄悄失效
        write_plugin(
            &dir,
            "bad-allow",
            r#"{"id":"bad-allow","name":"写错了","allow":["api.openUrl"]}"#,
            "console.log(1)",
        );
        let (list, problems) = load(&db);
        let with = list.iter().find(|m| m.id == "with-allow").expect("with-allow 应加载");
        assert_eq!(with.allow, vec!["kbScan".to_string(), "openUrl".to_string()]);
        let none = list.iter().find(|m| m.id == "no-allow").expect("no-allow 应加载");
        assert!(none.allow.is_empty());
        assert!(
            problems.iter().any(|p| p.dir == "bad-allow"),
            "带点的方法名必须报问题：{problems:?}"
        );
        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn resolve_refuses_escaping_the_plugin_dir() {
        let root = temp_plugin_dir("resolve");
        let db = root.join("data").join("urbsafe.db");
        std::fs::create_dir_all(db.parent().unwrap()).unwrap();
        write_plugin(
            &root,
            "demo",
            r#"{"id":"demo","name":"示例"}"#,
            "console.log(1)",
        );
        // 协议解析依赖启动时缓存的目录，这里直接测校验函数
        assert!(safe_rel("main.js"));
        assert!(safe_rel("assets/a.png"));
        assert!(!safe_rel("../urbsafe.db"));
        assert!(!safe_rel("C:/Windows/win.ini"));
        assert!(!safe_rel("/etc/passwd"));
        assert!(!valid_id("Demo"));
        assert!(!valid_id("a"));
        assert!(valid_id("risk-lite"));
        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn kv_is_scoped_per_plugin_and_has_limits() {
        let conn = crate::open_in_memory().unwrap();
        data_set(&conn, "risk-lite", "items", "[1,2]").unwrap();
        data_set(&conn, "other-app", "items", "[]").unwrap();
        assert_eq!(
            data_get(&conn, "risk-lite", "items").unwrap().as_deref(),
            Some("[1,2]")
        );
        assert_eq!(
            data_get(&conn, "other-app", "items").unwrap().as_deref(),
            Some("[]")
        );
        assert_eq!(data_list(&conn, "risk-lite").unwrap().len(), 1);
        data_delete(&conn, "risk-lite", "items").unwrap();
        assert!(data_get(&conn, "risk-lite", "items").unwrap().is_none());
        // 键名与 id 都校验
        assert!(data_set(&conn, "BadID", "k", "v").is_err());
        assert!(data_set(&conn, "risk-lite", "", "v").is_err());
        assert!(data_set(&conn, "risk-lite", "k", &"x".repeat(MAX_VALUE_BYTES + 1)).is_err());
    }
}