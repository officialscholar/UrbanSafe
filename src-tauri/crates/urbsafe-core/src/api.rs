//! 命令分发层：GUI（tauri 命令）与 CLI（urbsafe-cli）共用同一套业务实现。
//!
//! 为什么要有这一层：
//!   * 界面侧 56 个 `#[tauri::command]` 各自是一层薄壳，参数解包完就调 core 函数；
//!   * agent / 脚本没有界面，如果照抄 56 个壳，就会有第二套业务逻辑，必然漂移；
//!   * 所以把「命令名 → 参数 → core 调用 → JSON 返回值」集中到这里，
//!     CLI 用 `--cmd <名字> --args '{...}'` 直接走 `dispatch`，能力与界面完全一致。
//!
//! 约定：
//!   1. 命令名、参数名与前端 `invoke('<名>', {...})` 保持一模一样（camelCase）；
//!   2. 返回值一律 `serde_json::Value`，与界面拿到的结构同构；
//!   3. `COMMANDS` 表是唯一权威清单，新增命令必须同时加表与 match 分支，
//!      `scripts\check-conventions.mjs` 会核对界面侧命令有没有漏进来。

use std::path::{Path, PathBuf};
use rusqlite::OptionalExtension;

use serde::de::DeserializeOwned;
use serde::Serialize;
use serde_json::Value;

use crate::models::*;
use crate::{backup, basic, defaults, hazardwork, inspect, inspectdoc, inspectpdf, ledger, penalty,
    penaltydoc, penaltypdf, repo, xlsx, Connection};
use crate::org::{self, DeptInput, PostInput};
use crate::pack;
use crate::plugin;

/// 分发上下文：库连接 + 库文件位置（导出、备份都要用）+ 是否无界面。
pub struct Ctx<'a> {
    pub conn: &'a Connection,
    pub db_path: &'a Path,
    pub headless: bool,
}

/// 打开导出目录的去抖记录：同一个目录短时间内只 spawn 一次 explorer，
/// 否则连点会把资源管理器弹成一堆重复窗口。
static OPEN_DIR_GUARD: std::sync::Mutex<Option<(String, std::time::Instant)>> =
    std::sync::Mutex::new(None);

/// 一条命令的元信息，CLI 的 `--list` 与文档都读它。
pub struct CmdSpec {
    pub name: &'static str,
    /// 会写库 / 写文件，CLI 执行前要留快照
    pub write: bool,
    pub args: &'static str,
    pub about: &'static str,
}

macro_rules! spec {
    ($name:literal, $write:literal, $args:literal, $about:literal) => {
        CmdSpec { name: $name, write: $write, args: $args, about: $about }
    };
}

/// 全部命令（与 main.rs 的 `generate_handler!` 一一对应）
pub const COMMANDS: &[CmdSpec] = &[
    spec!("bootstrap", false, "", "当前工程 + 工具清单 + 启动提示"),
    spec!("dashboard_stats", false, "", "总览统计"),
    spec!("safety_log_list", false, "from?, to?", "安全日志列表（日期区间可空）"),
    spec!("safety_log_save", true, "input", "保存一页安全日志"),
    spec!("safety_log_delete", true, "id", "删除安全日志"),
    spec!("safety_log_export", true, "scope, key", "导出日志 PDF：scope=day|month，key=2026-12-13|2026-12"),
    spec!("signature_list", false, "", "电子签名清单"),
    spec!("signature_save", true, "input", "存/改一个人名的签名"),
    spec!("signature_delete", true, "name", "删签名"),
    spec!("reveal_file", false, "path", "资源管理器定位文件（仅界面）"),
    spec!("open_url", false, "url", "用系统浏览器打开 http/https 链接（仅界面）"),
    spec!("app_version", false, "", "当前程序版本（编译期写入）"),
    spec!("update_check", false, "", "检查 GitHub 最新发布，返回版本与便携包地址"),
    spec!("update_download", true, "url, name", "把 GitHub 更新包下载到 data\\updates\\"),
    spec!("db_path", false, "", "数据库文件路径"),
    spec!("db_stamp", false, "", "数据库最近改动时间（毫秒），界面据此感知外部写入"),
    spec!("db_version", false, "", "SQLite data_version：只有其他连接写过库时才变"),
    spec!("plugin_list", false, "", "已安装插件清单（含加载失败的原因）"),
    spec!("plugin_data_get", false, "plugin, key", "读插件自己的一个键"),
    spec!("plugin_data_set", true, "plugin, key, value", "写插件自己的一个键（值上限 256 KB）"),
    spec!("plugin_data_list", false, "plugin", "列插件自己的全部键"),
    spec!("plugin_data_delete", true, "plugin, key", "删插件自己的一个键"),
    spec!("open_exports_dir", false, "", "导出根目录（无界面时只返回路径）"),
    spec!("open_kb_dir", false, "", "知识库目录（无界面时只返回路径）"),
    spec!("kb_scan", false, "", "知识库：程序目录 knowledge\\ 下的 markdown（只读）"),
    spec!("basic_data", false, "", "基础数据全量视图"),
    spec!("project_save", true, "input", "新建/修改工程，并设为当前工程"),
    spec!("project_list", false, "", "工程清单"),
    spec!("project_select", true, "id", "切换当前工程"),
    spec!("project_archive", true, "id, archived", "归档/取消归档工程"),
    spec!("project_usage", true, "id", "工程被引用情况（删前检查）"),
    spec!("project_delete", true, "id", "删除工程"),
    spec!("org_save", true, "input", "新建/修改参建单位"),
    spec!("org_delete", true, "id", "删除参建单位"),
    spec!("org_structure", false, "project_id", "读取部门与岗位结构"),
    spec!("org_dept_save", true, "input", "新建/修改部门"),
    spec!("org_dept_delete", true, "id", "删除部门（含部门内岗位）"),
    spec!("org_post_save", true, "input", "新建/修改岗位"),
    spec!("org_post_delete", true, "id", "删除岗位"),
    spec!("person_save", true, "input", "新建/修改人员"),
    spec!("person_delete", true, "id", "删除人员"),
    spec!("crew_save", true, "input", "新建/修改班组"),
    spec!("crew_delete", true, "id", "删除班组"),
    spec!("location_save", true, "input", "新建/修改部位"),
    spec!("location_delete", true, "id", "删除部位"),
    spec!("basic_export", false, "", "基础数据导出为 JSON 文本"),
    spec!("basic_export_file", true, "", "基础数据导出到 exports\\basic-<时间>.json"),
    spec!("save_text_export", true, "category, fileName, content", "写一份 CSV 到 exports\\<类别>\\"),
    spec!("save_binary_export", true, "category, fileName, base64", "写一份二进制文件（.docx 等）到 exports\\<类别>\\"),
    spec!("save_pdf_export", true, "category, fileName, html", "打印用 HTML 直接出 PDF（Edge 无头打印）到 exports\\<类别>\\"),
    spec!("media_data_url", false, "path", "照片 / 签名（photos/ 相对路径或 data URL）→ data URL，供插件贴签名"),
    spec!("basic_import", true, "json, dryRun", "按自然键合并导入基础数据"),
    spec!("ui_state_get", false, "toolId, key", "读界面设置（tool_state 键值，缺省返回空串）"),
    spec!("ui_state_set", true, "toolId, key, value", "写界面设置（tool_state 键值）"),
    spec!("basic_import_xlsx", true, "bytes[], dryRun", "从 xlsx 字节导入人员/班组/单位"),
    spec!("basic_import_template", true, "", "写出 Excel 导入模板"),
    spec!("penalty_bootstrap", false, "today", "处罚单页初始数据"),
    spec!("penalty_save", true, "input", "保存处罚单"),
    spec!("penalty_delete", true, "id", "删除处罚单"),
    spec!("penalty_export", true, "id, kind", "导出处罚单：kind=word|pdf"),
    spec!("penalty_account_save", true, "input", "保存收款账户"),
    spec!("penalty_account_delete", true, "id", "删除收款账户"),
    spec!("penalty_config_save", true, "logo, header?", "存抬头与 Logo"),
    spec!("inspect_bootstrap", false, "today", "检查记录页初始数据"),
    spec!("inspect_save", true, "input", "保存检查记录（含隐患）"),
    spec!("inspect_next_serial", false, "date", "按日期取下一个编号"),
    spec!("inspect_delete", true, "id", "删除检查记录"),
    spec!("inspect_export", true, "id, kind, format?", "导出三件套：kind=record|notice|reply，format=word|pdf"),
    spec!("hazard_ledger", false, "", "隐患台账全量"),
    spec!("hazard_review", true, "input", "改隐患状态 / 复核"),
    spec!("log_hazard_promote", true, "input", "日志隐患转台账"),
    spec!("hw_bootstrap", false, "", "危大工程台账全量（8 类判据 + 自建分部分项 + 台账 + 统计）"),
    spec!("hw_save", true, "input", "保存一条危大工程（后端按判据算等级并存快照）"),
    spec!("hw_delete", true, "id", "删除一条危大工程"),
    spec!("hw_def_save", true, "input", "新增/修改自建分部分项（名称 + 参数项）"),
    spec!("hw_def_delete", true, "id", "删除自建分部分项（台账还引用时拒绝）"),
    spec!("hw_preview", false, "code, params", "判定试算：给定编号与参数返回等级与命中说明"),
  spec!("hw_import_xlsx", true, "bytes[], dryRun", "从 xlsx 批量导入危大工程台账（dryRun 只试运行）"),
  spec!("hw_import_template", true, "", "写出危大工程台账导入模板 xlsx"),
    spec!("seed_defaults", false, "", "各工具默认值（签字人、单位、部位）"),
    spec!("backup_info", false, "", "备份页信息"),
    spec!("backup_create", true, "stamp", "手动备份，stamp=YYYYMMDD-HHMMSS"),
    spec!("backup_daily", true, "date", "每日备份，date=YYYYMMDD"),
    spec!("backup_restore", true, "name", "预约恢复（重启生效）"),
    spec!("backup_open_dir", false, "", "备份目录（无界面时只返回路径）"),
    spec!("backup_export_home", true, "stamp", "另存完整副本（库 + 照片）到文档目录"),
    spec!("data_vacuum", true, "", "压缩数据库"),
    spec!("app_restart", false, "", "重启程序（仅界面）"),
];

pub fn find(name: &str) -> Option<&'static CmdSpec> {
    COMMANDS.iter().find(|c| c.name == name)
}

pub fn is_write(name: &str) -> bool {
    find(name).map(|c| c.write).unwrap_or(false)
}

/* ============================ 参数取值小工具 ============================ */

fn get<'a>(args: &'a Value, key: &str) -> Option<&'a Value> {
    args.get(key).filter(|v| !v.is_null())
}

fn req_str(args: &Value, key: &str) -> Result<String, String> {
    get(args, key)
        .and_then(|v| v.as_str())
        .map(|s| s.to_string())
        .ok_or_else(|| format!("缺少参数 {key}（字符串）"))
}

fn opt_str(args: &Value, key: &str) -> Option<String> {
    get(args, key).and_then(|v| v.as_str()).map(|s| s.to_string())
}

fn req_bool(args: &Value, key: &str) -> Result<bool, String> {
    get(args, key)
        .and_then(|v| v.as_bool())
        .ok_or_else(|| format!("缺少参数 {key}（true / false）"))
}

fn req_obj<T: DeserializeOwned>(args: &Value, key: &str) -> Result<T, String> {
    let v = get(args, key).ok_or_else(|| format!("缺少参数 {key}（对象）"))?;
    serde_json::from_value(v.clone()).map_err(|e| format!("参数 {key} 结构不对：{e}"))
}

fn json_of<T: Serialize>(v: T) -> Result<Value, String> {
    serde_json::to_value(v).map_err(|e| e.to_string())
}

fn shown_path(path: &Path) -> String {
    let s = path.to_string_lossy().to_string();
    s.strip_prefix(r"\\?\").unwrap_or(&s).to_string()
}

/// 用系统默认浏览器打开一个外链。
/// 只放行 http/https，且拒绝空白与控制字符：插件传进来的东西不能当命令行用。
pub fn open_url(url: &str) -> Result<(), String> {
    let u = url.trim();
    let lower = u.to_ascii_lowercase();
    if !(lower.starts_with("http://") || lower.starts_with("https://")) {
        return Err("只允许打开 http / https 链接".into());
    }
    if u.chars().any(|c| c.is_whitespace() || c.is_control()) {
        return Err("链接里不能有空格或控制字符".into());
    }
    std::process::Command::new("rundll32.exe")
        .args(["url.dll,FileProtocolHandler", u])
        .spawn()
        .map_err(|e| format!("打开浏览器失败：{e}"))?;
    Ok(())
}

/* ============================ 软件更新 ============================ */

/// 更新检查的目标仓库：公开仓库，Release 里挂便携包 zip。
pub const UPDATE_REPO: &str = "officialscholar/UrbanSafe";

/// 程序版本：编译期写进二进制，与 `Cargo.toml` / `tauri.conf.json` 的 version 同源维护。
pub fn app_version() -> &'static str {
    env!("CARGO_PKG_VERSION")
}

/// 版本号切段：`v0.1.10` → `[0, 1, 10]`。预发布后缀（`0.1.0-beta`）只按数字段比。
fn ver_segments(v: &str) -> Vec<u64> {
    v.trim()
        .trim_start_matches(['v', 'V'])
        .split(|c: char| !c.is_ascii_digit())
        .filter_map(|s| if s.is_empty() { None } else { s.parse().ok() })
        .collect()
}

fn ver_cmp(a: &str, b: &str) -> std::cmp::Ordering {
    let (pa, pb) = (ver_segments(a), ver_segments(b));
    for i in 0..pa.len().max(pb.len()) {
        let x = pa.get(i).copied().unwrap_or(0);
        let y = pb.get(i).copied().unwrap_or(0);
        if x != y {
            return x.cmp(&y);
        }
    }
    std::cmp::Ordering::Equal
}

/// 走系统 TLS（Windows 的 SChannel）的 HTTP agent。
/// ureq 的快捷方法 `ureq::get` 只认自带的 rustls，native-tls 必须显式挂在 Agent 上；
/// 这样既不打包根证书，也不引 ring（MinGW 下编译 ring 还要额外汇编工具）。
fn http_agent(timeout: std::time::Duration) -> Result<ureq::Agent, String> {
    let tls = ureq::native_tls::TlsConnector::new()
        .map_err(|e| format!("初始化系统 TLS 失败：{e}"))?;
    Ok(ureq::AgentBuilder::new()
        .tls_connector(std::sync::Arc::new(tls))
        .timeout(timeout)
        .build())
}

/// 查 GitHub 最新 Release。返回结构与界面同构：
/// `{ current, latest, has_update, published_at, notes, page_url, asset_name, asset_url, asset_size }`
///
/// 约定：网络不通 / 被限流返回 Err（界面原样显示原因）；仓库里还没有发布记录不算失败，
/// 返回 `has_update = false` 与一条说明，免得上线初期一直报红。
pub fn update_check() -> Result<Value, String> {
    let api = format!("https://api.github.com/repos/{UPDATE_REPO}/releases/latest");
    let agent = http_agent(std::time::Duration::from_secs(12))?;
    let resp = agent
        .get(&api)
        .set("User-Agent", "UrbanSafe-Desktop")
        .set("Accept", "application/vnd.github+json")
        .call();
    let body = match resp {
        Ok(r) => r.into_string().map_err(|e| format!("读取更新信息失败：{e}"))?,
        Err(ureq::Error::Status(404, _)) => {
            return Ok(serde_json::json!({
                "current": app_version(),
                "latest": Value::Null,
                "has_update": false,
                "note": "发布页上还没有版本记录",
                "page_url": format!("https://github.com/{UPDATE_REPO}/releases"),
            }));
        }
        Err(ureq::Error::Status(code, _)) => {
            return Err(format!("检查更新失败：GitHub 返回 {code}，稍后再试"));
        }
        Err(e) => return Err(format!("检查更新失败：{e}")),
    };
    let v: Value = serde_json::from_str(&body).map_err(|e| format!("更新信息格式不对：{e}"))?;
    let latest = v.get("tag_name").and_then(|x| x.as_str()).unwrap_or("").to_string();
    let notes = v.get("body").and_then(|x| x.as_str()).unwrap_or("").to_string();
    let page = v.get("html_url").and_then(|x| x.as_str()).unwrap_or("").to_string();
    let published = v.get("published_at").and_then(|x| x.as_str()).unwrap_or("").to_string();

    // 资产里优先挑便携包 zip（名字带 portable），没有再退到任意 zip
    let mut pick: Option<(String, String, u64)> = None;
    if let Some(list) = v.get("assets").and_then(|x| x.as_array()) {
        for a in list {
            let name = a.get("name").and_then(|x| x.as_str()).unwrap_or("");
            let dl = a.get("browser_download_url").and_then(|x| x.as_str()).unwrap_or("");
            let size = a.get("size").and_then(|x| x.as_u64()).unwrap_or(0);
            let lower = name.to_ascii_lowercase();
            if !lower.ends_with(".zip") || dl.is_empty() {
                continue;
            }
            let portable = lower.contains("portable");
            if pick.is_none() || portable {
                pick = Some((name.to_string(), dl.to_string(), size));
                if portable {
                    break;
                }
            }
        }
    }
    let has = !latest.is_empty() && ver_cmp(&latest, app_version()).is_gt();
    Ok(serde_json::json!({
        "current": app_version(),
        "latest": latest,
        "has_update": has,
        "published_at": published,
        "notes": notes,
        "page_url": page,
        "asset_name": pick.as_ref().map(|p| p.0.clone()),
        "asset_url": pick.as_ref().map(|p| p.1.clone()),
        "asset_size": pick.as_ref().map(|p| p.2),
    }))
}

/// 更新包落地目录：`<程序目录>\data\updates\`
fn updates_dir(db: &Path) -> PathBuf {
    db.parent().unwrap_or_else(|| Path::new(".")).join("updates")
}

/// 下载更新包（只从 GitHub 拿 zip），存到 `data\updates\`，返回 `{ path, size }`。
///
/// 不自动替换正在运行的 exe：便携版的程序目录里还有 `data\`（库、照片、备份），
/// 热替换会把用户数据一起冲掉。这里只负责把包完整取回来，替换交给用户在关机后解压，
/// 出错也能原地退回旧版。
pub fn update_download(db: &Path, url: &str, name: &str) -> Result<Value, String> {
    if !name.to_ascii_lowercase().ends_with(".zip") {
        return Err("更新包必须是 .zip".into());
    }
    if name.len() > 96
        || !name.chars().all(|c| c.is_ascii_alphanumeric() || matches!(c, '-' | '_' | '.'))
    {
        return Err("更新包文件名不合法".into());
    }
    let u = url.trim();
    if !u.starts_with("https://") || !u.contains("github.com/") {
        return Err("只从 GitHub 下载更新包".into());
    }
    let dir = updates_dir(db);
    std::fs::create_dir_all(&dir).map_err(|e| format!("建更新目录失败：{e}"))?;
    let target = dir.join(name);
    let agent = http_agent(std::time::Duration::from_secs(300))?;
    let resp = agent
        .get(u)
        .set("User-Agent", "UrbanSafe-Desktop")
        .call()
        .map_err(|e| format!("下载失败：{e}"))?;
    let limit: u64 = 200 * 1024 * 1024;
    let mut buf = Vec::new();
    std::io::Read::read_to_end(&mut std::io::Read::take(resp.into_reader(), limit), &mut buf)
        .map_err(|e| format!("下载中断：{e}"))?;
    if buf.len() < 1024 {
        return Err("下载到的内容太小，不是有效的安装包".into());
    }
    let tmp = target.with_extension("zip.part");
    std::fs::write(&tmp, &buf).map_err(|e| format!("写更新包失败：{e}"))?;
    std::fs::rename(&tmp, &target).map_err(|e| format!("替换更新包失败：{e}"))?;
    Ok(serde_json::json!({ "path": shown_path(&target), "size": buf.len() }))
}

/// 打开导出目录（桌面端与 headless 共用）。
/// 同一个目录 1.5 秒内只 spawn 一次 explorer：连点、插件与界面同时调，
/// 否则会一次性弹出好几个重复窗口，连带资源管理器卡住。
pub fn open_exports_dir(db: &Path, headless: bool) -> Result<String, String> {
    let dir = pack::exports_dir(db);
    open_dir(&dir, headless, "导出目录")
}

/// 打开知识库目录（`<exe 同级>\knowledge\`，不存在就先建）。
/// 「知识合集」插件用它把文件夹直接弹给用户，省得自己去资源管理器里找。
pub fn open_kb_dir(db: &Path, headless: bool) -> Result<String, String> {
    let dir = crate::kb::dirs(db)
        .into_iter()
        .next()
        .ok_or_else(|| "知识库目录不可用".to_string())?;
    open_dir(&dir, headless, "知识库目录")
}

/// 用资源管理器弹一个目录；1.5 秒内同一目录只弹一次（连点不会刷屏）。
fn open_dir(dir: &Path, headless: bool, label: &str) -> Result<String, String> {
    if !dir.exists() {
        std::fs::create_dir_all(dir).map_err(|e| format!("创建{label}失败：{e}"))?;
    }
    let shown = shown_path(dir);
    if !headless {
        let mut guard = OPEN_DIR_GUARD.lock().unwrap_or_else(|e| e.into_inner());
        let recent = match guard.as_ref() {
            Some((path, at)) => {
                path == &shown && at.elapsed() < std::time::Duration::from_millis(1500)
            }
            None => false,
        };
        if !recent {
            std::process::Command::new("explorer.exe")
                .arg(&shown)
                .spawn()
                .map_err(|e| format!("打开{label}失败：{e}"))?;
            *guard = Some((shown.clone(), std::time::Instant::now()));
        }
    }
    Ok(shown)
}

/// 导出的落盘目标：`exports\<类别>\<文件名>`，文件名里的非法字符换掉，空名报错
fn export_target(db: &Path, category: &str, file_name: &str) -> Result<std::path::PathBuf, String> {
    let dir = pack::export_dir(db, category);
    let name = file_name
        .replace(['\\', '/', ':', '*', '?', '"', '<', '>', '|'], "-")
        .trim()
        .to_string();
    if name.is_empty() {
        return Err("导出文件名是空的".into());
    }
    Ok(dir.join(name))
}

/// base64 → 字节（插件传二进制导出内容用；只认标准字母表，容忍换行与填充）
fn b64_decode(text: &str) -> Result<Vec<u8>, String> {
    fn val(c: u8) -> Option<u8> {
        match c {
            b'A'..=b'Z' => Some(c - b'A'),
            b'a'..=b'z' => Some(c - b'a' + 26),
            b'0'..=b'9' => Some(c - b'0' + 52),
            b'+' => Some(62),
            b'/' => Some(63),
            _ => None,
        }
    }
    let mut out = Vec::with_capacity(text.len() * 3 / 4 + 3);
    let mut buf = 0u32;
    let mut bits = 0u32;
    for &c in text.as_bytes() {
        if c == b'=' {
            break;
        }
        if c.is_ascii_whitespace() {
            continue;
        }
        let Some(v) = val(c) else {
            return Err("base64 内容有非法字符".into());
        };
        buf = (buf << 6) | v as u32;
        bits += 6;
        if bits >= 8 {
            bits -= 8;
            out.push((buf >> bits) as u8);
            buf &= (1 << bits) - 1;
        }
    }
    Ok(out)
}

/* ============================ 分发 ============================ */

/// 执行一条命令。`args` 是 JSON 对象，键名与前端 invoke 的入参一致。
pub fn dispatch(ctx: &Ctx<'_>, name: &str, args: &Value) -> Result<Value, String> {
    if !args.is_object() && !args.is_null() {
        return Err("--args 必须是一个 JSON 对象，例如 '{\"id\":\"ins-1\"}'".into());
    }
    let args = if args.is_null() { &Value::Object(Default::default()) } else { args };
    let conn = ctx.conn;
    let db = ctx.db_path;

    match name {
        "bootstrap" => {
            let mut project = repo::current_project(conn).map_err(|e| e.to_string())?;
            // 五方主体跟着参建单位走：启动时对齐一次，界面显示与导出的工程概况表永远同一份名字
            if crate::basic::sync_project_parties(conn, &project.id).is_ok() {
                if let Ok(Some(fresh)) = repo::find_project(conn, &project.id) {
                    project = fresh;
                }
            }
            Ok(serde_json::json!({
                "project": project,
                "tools": tool_manifests(),
                "runtime": format!("urbsafe-cli · SQLite 本地库 · v{}", env!("CARGO_PKG_VERSION")),
                "notice": Value::Null,
            }))
        }
        "dashboard_stats" => {
            let project = repo::current_project(conn).map_err(|e| e.to_string())?;
            json_of(repo::dashboard(conn, &project.id).map_err(|e| e.to_string())?)
        }

        /* ---------------- 安全日志 ---------------- */
        "safety_log_list" => {
            let project = repo::current_project(conn).map_err(|e| e.to_string())?;
            let from = opt_str(args, "from");
            let to = opt_str(args, "to");
            json_of(
                repo::list_logs(conn, &project.id, from.as_deref(), to.as_deref())
                    .map_err(|e| e.to_string())?,
            )
        }
        "safety_log_save" => json_of(
            repo::save_log(conn, &req_obj::<SafetyLogInput>(args, "input")?)
                .map_err(|e| e.to_string())?,
        ),
        "safety_log_delete" => {
            repo::delete_log(conn, &req_str(args, "id")?).map_err(|e| e.to_string())?;
            Ok(Value::Null)
        }
        "safety_log_export" => {
            let scope = req_str(args, "scope")?;
            let key = req_str(args, "key")?;
            let month = if key.len() >= 7 { key[..7].to_string() } else { key.clone() };
            let (from, to) = match scope.as_str() {
                "day" => (key.clone(), key.clone()),
                _ => (format!("{month}-01"), format!("{month}-31")),
            };
            let project = repo::current_project(conn).map_err(|e| e.to_string())?;
            let logs = repo::list_logs(conn, &project.id, Some(&from), Some(&to))
                .map_err(|e| e.to_string())?;
            let signatures = repo::list_signatures(conn, &project.id).map_err(|e| e.to_string())?;
            let out_dir = pack::export_dir(db, "安全日志");
            let path = crate::logpdf::export(&project, &logs, &scope, &key, &signatures, &out_dir)?;
            Ok(Value::String(shown_path(&path)))
        }
        "signature_list" => {
            let project = repo::current_project(conn).map_err(|e| e.to_string())?;
            json_of(repo::list_signatures(conn, &project.id).map_err(|e| e.to_string())?)
        }
        "signature_save" => json_of(
            repo::save_signature(conn, &req_obj::<SignatureInput>(args, "input")?)
                .map_err(|e| e.to_string())?,
        ),
        "signature_delete" => {
            let name = req_str(args, "name")?;
            let project = repo::current_project(conn).map_err(|e| e.to_string())?;
            repo::delete_signature(conn, &project.id, &name).map_err(|e| e.to_string())?;
            Ok(Value::Null)
        }
        "reveal_file" => {
            if ctx.headless {
                return Err("reveal_file 只在界面里用；无界面请直接读返回值里的路径".into());
            }
            let path = req_str(args, "path")?;
            std::process::Command::new("explorer.exe")
                .arg(format!("/select,{path}"))
                .spawn()
                .map_err(|e| format!("打开资源管理器失败：{e}"))?;
            Ok(Value::Null)
        }
        "open_url" => {
            if ctx.headless {
                return Err("open_url 只在界面里用；无界面请自己打开链接".into());
            }
            let url = req_str(args, "url")?;
            open_url(&url)?;
            Ok(Value::Null)
        }
        "app_version" => Ok(Value::String(app_version().into())),
        "update_check" => update_check(),
        "update_download" => {
            let url = req_str(args, "url")?;
            let name = req_str(args, "name")?;
            update_download(db, &url, &name)
        }
        "db_path" => Ok(Value::String(shown_path(db))),
        "db_stamp" => Ok(Value::from(db_stamp(db))),
        "db_version" => {
            let v: i64 = conn
                .query_row("PRAGMA data_version", [], |r| r.get(0))
                .map_err(|e| e.to_string())?;
            Ok(Value::from(v))
        }
        "plugin_list" => {
            let (plugins, problems) = plugin::scan_report(db);
            let plugins: Vec<Value> = plugins
                .into_iter()
                .map(|p| {
                    serde_json::json!({
                        "id": p.id,
                        "name": p.name,
                        "group": p.group,
                        "icon": p.icon,
                        "description": p.description,
                        "version": p.version,
                        "entry": p.entry,
                        "style": p.style,
                        "order": p.order,
                        "api": p.api,
                        // 少了这一行，插件的 ctx.api 就永远是空白名单（全部拒绝）
                        "allow": p.allow,
                    })
                })
                .collect();
            Ok(serde_json::json!({ "plugins": plugins, "problems": problems }))
        }
        "plugin_data_get" => {
            let p = req_str(args, "plugin")?;
            let k = req_str(args, "key")?;
            Ok(json_of(plugin::data_get(conn, &p, &k).map_err(|e| e.to_string())?)?)
        }
        "plugin_data_set" => {
            let p = req_str(args, "plugin")?;
            let k = req_str(args, "key")?;
            let v = req_str(args, "value")?;
            plugin::data_set(conn, &p, &k, &v).map_err(|e| e.to_string())?;
            Ok(Value::Null)
        }
        "plugin_data_list" => {
            let p = req_str(args, "plugin")?;
            Ok(json_of(plugin::data_list(conn, &p).map_err(|e| e.to_string())?)?)
        }
        "plugin_data_delete" => {
            let p = req_str(args, "plugin")?;
            let k = req_str(args, "key")?;
            plugin::data_delete(conn, &p, &k).map_err(|e| e.to_string())?;
            Ok(Value::Null)
        }
        "open_exports_dir" => {
            let shown = open_exports_dir(db, ctx.headless)?;
            Ok(Value::String(shown))
        }
        "open_kb_dir" => {
            let shown = open_kb_dir(db, ctx.headless)?;
            Ok(Value::String(shown))
        }
        "kb_scan" => json_of(crate::kb::scan(db)),
        "media_data_url" => {
            let path = req_str(args, "path")?;
            let url = crate::media::to_data_url(&path);
            if url.is_empty() {
                return Err("这张图读不出来（可能文件已被删除），请到「基础数据 · 人员台账」重新上传".into());
            }
            Ok(Value::String(url))
        }

        /* ---------------- 基础数据 ---------------- */
        "basic_data" => json_of(basic::current_basic(conn).map_err(|e| e.to_string())?),
        "project_save" => {
            let project = basic::save_project(conn, &req_obj::<ProjectInput>(args, "input")?)
                .map_err(|e| e.to_string())?;
            repo::set_current_project(conn, &project.id).map_err(|e| e.to_string())?;
            json_of(project)
        }
        "project_list" => json_of(repo::list_projects(conn).map_err(|e| e.to_string())?),
        "project_select" => json_of(
            basic::select_project(conn, &req_str(args, "id")?).map_err(|e| e.to_string())?,
        ),
        "project_archive" => json_of(
            basic::archive_project(conn, &req_str(args, "id")?, req_bool(args, "archived")?)
                .map_err(|e| e.to_string())?,
        ),
        "project_usage" => json_of(
            basic::project_usage(conn, &req_str(args, "id")?).map_err(|e| e.to_string())?,
        ),
        "project_delete" => {
            basic::delete_project(conn, &req_str(args, "id")?).map_err(|e| e.to_string())?;
            Ok(Value::Null)
        }
        "org_save" => json_of(
            basic::save_org(conn, &req_obj::<OrgInput>(args, "input")?)
                .map_err(|e| e.to_string())?,
        ),
        "org_delete" => {
            basic::delete_org(conn, &req_str(args, "id")?).map_err(|e| e.to_string())?;
            Ok(Value::Null)
        }
        "org_structure" => json_of(
            org::structure(conn, &req_str(args, "project_id")?).map_err(|e| e.to_string())?,
        ),
        "org_dept_save" => json_of(
            org::save_dept(conn, &req_obj::<DeptInput>(args, "input")?)
                .map_err(|e| e.to_string())?,
        ),
        "org_dept_delete" => json_of(
            org::delete_dept(conn, &req_str(args, "id")?).map_err(|e| e.to_string())?,
        ),
        "org_post_save" => json_of(
            org::save_post(conn, &req_obj::<PostInput>(args, "input")?)
                .map_err(|e| e.to_string())?,
        ),
        "org_post_delete" => json_of(
            org::delete_post(conn, &req_str(args, "id")?).map_err(|e| e.to_string())?,
        ),
        "person_save" => json_of(
            basic::save_person(conn, &req_obj::<PersonInput>(args, "input")?)
                .map_err(|e| e.to_string())?,
        ),
        "person_delete" => {
            basic::delete_person(conn, &req_str(args, "id")?).map_err(|e| e.to_string())?;
            Ok(Value::Null)
        }
        "crew_save" => json_of(
            basic::save_crew(conn, &req_obj::<CrewInput>(args, "input")?)
                .map_err(|e| e.to_string())?,
        ),
        "crew_delete" => {
            basic::delete_crew(conn, &req_str(args, "id")?).map_err(|e| e.to_string())?;
            Ok(Value::Null)
        }
        "location_save" => json_of(
            basic::save_location(conn, &req_obj::<LocationInput>(args, "input")?)
                .map_err(|e| e.to_string())?,
        ),
        "location_delete" => {
            basic::delete_location(conn, &req_str(args, "id")?).map_err(|e| e.to_string())?;
            Ok(Value::Null)
        }
        "basic_export" => Ok(Value::String(
            pack::export_json(conn).map_err(|e| e.to_string())?,
        )),
        "basic_export_file" => {
            let text = pack::export_json(conn).map_err(|e| e.to_string())?;
            let dir = pack::exports_dir(db);
            std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
            let target = dir.join(format!("basic-{}.json", pack::stamp()));
            std::fs::write(&target, &text).map_err(|e| e.to_string())?;
            Ok(Value::String(shown_path(&target)))
        }
        "save_text_export" => {
            let category = req_str(args, "category")?;
            let file_name = req_str(args, "fileName")?;
            let content = req_str(args, "content")?;
            let dir = pack::export_dir(db, &category);
            let name = file_name
                .replace(['\\', '/', ':', '*', '?', '"', '<', '>', '|'], "-")
                .trim()
                .to_string();
            if name.is_empty() {
                return Err("导出文件名是空的".into());
            }
            let path = dir.join(name);
            let body = content.replace("\r\n", "\n").replace('\n', "\r\n");
            let mut bytes = Vec::with_capacity(body.len() + 3);
            bytes.extend_from_slice(&[0xEF, 0xBB, 0xBF]);
            bytes.extend_from_slice(body.as_bytes());
            std::fs::write(&path, bytes).map_err(|e| format!("写导出文件失败：{e}"))?;
            Ok(Value::String(shown_path(&path)))
        }
        "save_binary_export" => {
            let category = req_str(args, "category")?;
            let file_name = req_str(args, "fileName")?;
            let bytes = b64_decode(&req_str(args, "base64")?)?;
            if bytes.is_empty() {
                return Err("导出内容是空的".into());
            }
            let path = export_target(db, &category, &file_name)?;
            std::fs::write(&path, &bytes).map_err(|e| format!("写导出文件失败：{e}"))?;
            Ok(Value::String(shown_path(&path)))
        }
        "save_pdf_export" => {
            let category = req_str(args, "category")?;
            let file_name = req_str(args, "fileName")?;
            let html = req_str(args, "html")?;
            if html.trim().is_empty() {
                return Err("PDF 内容是空的".into());
            }
            let path = export_target(db, &category, &file_name)?;
            crate::logpdf::print_pdf(&html, &path)?;
            Ok(Value::String(shown_path(&path)))
        }
        "ui_state_get" => {
            let tool = req_str(args, "toolId")?;
            let key = req_str(args, "key")?;
            let v: Option<String> = conn
                .query_row(
                    "SELECT value FROM tool_state WHERE tool_id = ?1 AND key = ?2",
                    rusqlite::params![tool, key],
                    |r| r.get(0),
                )
                .optional()
                .map_err(|e| e.to_string())?;
            Ok(Value::String(v.unwrap_or_default()))
        }
        "ui_state_set" => {
            let tool = req_str(args, "toolId")?;
            let key = req_str(args, "key")?;
            let value = req_str(args, "value")?;
            conn.execute(
                "INSERT INTO tool_state (tool_id, key, value, updated_at)
                 VALUES (?1, ?2, ?3, datetime('now','localtime'))
                 ON CONFLICT(tool_id, key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at",
                rusqlite::params![tool, key, value],
            )
            .map_err(|e| e.to_string())?;
            Ok(Value::String(String::new()))
        }
        "basic_import" => json_of(
            pack::import_json(conn, &req_str(args, "json")?, req_bool(args, "dryRun")?)
                .map_err(|e| e.to_string())?,
        ),
        "basic_import_xlsx" => {
            let bytes: Vec<u8> = req_obj::<Vec<u8>>(args, "bytes")?;
            let (orgs, persons, crews) = xlsx::parse(&bytes).map_err(|e| e.to_string())?;
            let project = repo::current_project(conn).map_err(|e| e.to_string())?;
            let pack = pack::BasicPack {
                version: 1,
                note: "Excel 导入".into(),
                projects: vec![pack::ProjectPack {
                    code: project.code.clone(),
                    name: project.name.clone(),
                    orgs,
                    persons,
                    crews,
                    ..Default::default()
                }],
            };
            let json = serde_json::to_string(&pack).map_err(|e| e.to_string())?;
            json_of(
                pack::import_json(conn, &json, req_bool(args, "dryRun")?)
                    .map_err(|e| e.to_string())?,
            )
        }
        "basic_import_template" => {
            let dir = pack::export_dir(db, "基础数据");
            std::fs::create_dir_all(&dir).map_err(|e| format!("创建导出目录失败：{e}"))?;
            let path = dir.join("基础数据导入模板.xlsx");
            std::fs::write(&path, xlsx::template()).map_err(|e| format!("写模板失败：{e}"))?;
            Ok(Value::String(shown_path(&path)))
        }

        /* ---------------- 违约处罚单 ---------------- */
        "penalty_bootstrap" => {
            let project = repo::current_project(conn).map_err(|e| e.to_string())?;
            json_of(
                penalty::bootstrap(conn, &project.id, &req_str(args, "today")?)
                    .map_err(|e| e.to_string())?,
            )
        }
        "penalty_save" => json_of(
            penalty::save_penalty(conn, &req_obj::<PenaltyInput>(args, "input")?)
                .map_err(|e| e.to_string())?,
        ),
        "penalty_delete" => {
            penalty::delete_penalty(conn, &req_str(args, "id")?).map_err(|e| e.to_string())?;
            Ok(Value::Null)
        }
        "penalty_export" => {
            let id = req_str(args, "id")?;
            let kind = req_str(args, "kind")?;
            let project = repo::current_project(conn).map_err(|e| e.to_string())?;
            let item = penalty::find_penalty(conn, &id).map_err(|e| e.to_string())?;
            let config = penalty::get_config(conn, &project.id).map_err(|e| e.to_string())?;
            let sigs = repo::list_signatures(conn, &project.id).map_err(|e| e.to_string())?;
            let dir = pack::export_dir(db, "违约处罚单");
            let path = if kind == "pdf" {
                penaltypdf::export_pdf_with(&item, &config.header, &config.logo, &dir, &sigs)?
            } else {
                penaltydoc::export_word_with(&item, &config.header, &config.logo, &dir, &sigs)?
            };
            Ok(Value::String(shown_path(&path)))
        }
        "penalty_account_save" => json_of(
            penalty::save_account(conn, &req_obj::<PenaltyAccountInput>(args, "input")?)
                .map_err(|e| e.to_string())?,
        ),
        "penalty_account_delete" => {
            penalty::delete_account(conn, &req_str(args, "id")?).map_err(|e| e.to_string())?;
            Ok(Value::Null)
        }
        "penalty_config_save" => {
            let project = repo::current_project(conn).map_err(|e| e.to_string())?;
            let logo = req_str(args, "logo")?;
            let header = match opt_str(args, "header") {
                Some(h) => h,
                None => penalty::get_config(conn, &project.id)
                    .map_err(|e| e.to_string())?
                    .header,
            };
            json_of(
                penalty::save_config(
                    conn,
                    &PenaltyConfig {
                        project_id: project.id,
                        logo,
                        header,
                    },
                )
                .map_err(|e| e.to_string())?,
            )
        }

        /* ---------------- 检查记录 ---------------- */
        "inspect_bootstrap" => json_of(
            inspect::bootstrap(conn, &req_str(args, "today")?).map_err(|e| e.to_string())?,
        ),
        "inspect_save" => json_of(
            inspect::save_inspection(conn, &req_obj::<InspectionInput>(args, "input")?)
                .map_err(|e| e.to_string())?,
        ),
        "inspect_next_serial" => Ok(Value::String(
            inspect::serial_for_date(conn, &req_str(args, "date")?)
                .map_err(|e| e.to_string())?,
        )),
        "inspect_delete" => {
            inspect::delete_inspection(conn, &req_str(args, "id")?)
                .map_err(|e| e.to_string())?;
            Ok(Value::Null)
        }
        "inspect_export" => {
            let id = req_str(args, "id")?;
            let kind = req_str(args, "kind")?;
            let format = opt_str(args, "format");
            let item = inspect::find_inspection(conn, &id).map_err(|e| e.to_string())?;
            let sigs = repo::list_signatures(conn, &item.project_id).map_err(|e| e.to_string())?;
            let dir = pack::export_dir(db, "检查记录");
            let path = if format.as_deref() == Some("pdf") {
                inspectpdf::export(&item, &kind, &dir, &sigs)?
            } else {
                inspectdoc::export(&item, &kind, &dir, &sigs)?
            };
            Ok(Value::String(shown_path(&path)))
        }

        /* ---------------- 隐患台账 ---------------- */
        "hazard_ledger" => {
            let project = repo::current_project(conn).map_err(|e| e.to_string())?;
            json_of(ledger::list(conn, &project.id).map_err(|e| e.to_string())?)
        }
        "hazard_review" => json_of(
            ledger::review(conn, &req_obj::<HazardReviewInput>(args, "input")?)
                .map_err(|e| e.to_string())?,
        ),
        "log_hazard_promote" => json_of(
            ledger::promote(conn, &req_obj::<LogHazardPromoteInput>(args, "input")?)
                .map_err(|e| e.to_string())?,
        ),
        "seed_defaults" => {
            let project = repo::current_project(conn).map_err(|e| e.to_string())?;
            json_of(defaults::seed(conn, &project.id).map_err(|e| e.to_string())?)
        }

        /* ---------------- 危大工程台账（基础数据） ---------------- */
        "hw_bootstrap" => {
            let project = repo::current_project(conn).map_err(|e| e.to_string())?;
            json_of(hazardwork::bootstrap(conn, &project.id).map_err(|e| e.to_string())?)
        }
        "hw_save" => json_of(
            hazardwork::save(conn, &req_obj::<hazardwork::HazardWorkInput>(args, "input")?)
                .map_err(|e| e.to_string())?,
        ),
        "hw_delete" => {
            hazardwork::delete(conn, &req_str(args, "id")?).map_err(|e| e.to_string())?;
            Ok(Value::Null)
        }
        "hw_def_save" => json_of(
            hazardwork::save_def(conn, &req_obj::<hazardwork::HazardWorkDefInput>(args, "input")?)
                .map_err(|e| e.to_string())?,
        ),
        "hw_def_delete" => {
            hazardwork::delete_def(conn, &req_str(args, "id")?).map_err(|e| e.to_string())?;
            Ok(Value::Null)
        }
        "hw_preview" => {
            let code = req_str(args, "code")?;
            let params: std::collections::BTreeMap<String, f64> =
                req_obj(args, "params").unwrap_or_default();
            json_of(hazardwork::preview(&code, params).map_err(|e| e.to_string())?)
        }
        "hw_import_xlsx" => {
            let bytes: Vec<u8> = req_obj::<Vec<u8>>(args, "bytes")?;
            let dry = req_bool(args, "dryRun").unwrap_or(false);
            let project = repo::current_project(conn).map_err(|e| e.to_string())?;
            json_of(
                hazardwork::import_xlsx(conn, &project.id, &bytes, dry)
                    .map_err(|e| e.to_string())?,
            )
        }
        "hw_import_template" => {
            let dir = pack::export_dir(db, "危大工程台账");
            std::fs::create_dir_all(&dir).map_err(|e| format!("创建导出目录失败：{e}"))?;
            let path = dir.join("危大工程台账-导入模板.xlsx");
            std::fs::write(&path, hazardwork::import_template())
                .map_err(|e| format!("写模板失败：{e}"))?;
            Ok(Value::String(shown_path(&path)))
        }

        /* ---------------- 备份 ---------------- */
        "backup_info" => {
            let (photo_bytes, photo_count) = backup::photos_size(db);
            let (media_bytes, media_count) = backup::media_store_size(db);
            Ok(serde_json::json!({
                "dbPath": shown_path(db),
                "dbBytes": backup::file_len(db),
                "photoBytes": photo_bytes,
                "photoCount": photo_count,
                "mediaBytes": media_bytes,
                "mediaCount": media_count,
                "backups": backup::list(db),
            }))
        }
        "backup_create" => json_of(
            backup::create(conn, db, &req_str(args, "stamp")?, "")
                .map_err(|e| e.to_string())?,
        ),
        "backup_daily" => json_of(
            backup::create_daily(conn, db, &req_str(args, "date")?)
                .map_err(|e| e.to_string())?,
        ),
        "backup_restore" => {
            backup::prepare_restore(db, &req_str(args, "name")?).map_err(|e| e.to_string())?;
            Ok(Value::Null)
        }
        "backup_open_dir" => {
            let dir = backup::dir(db);
            std::fs::create_dir_all(&dir).map_err(|e| format!("创建备份目录失败：{e}"))?;
            if !ctx.headless {
                std::process::Command::new("explorer.exe")
                    .arg(shown_path(&dir))
                    .spawn()
                    .map_err(|e| format!("打开备份目录失败：{e}"))?;
            }
            Ok(Value::String(shown_path(&dir)))
        }
        /* 另存一份完整副本（库 + 照片）到「文档」目录，用于换电脑/拷 U 盘。
           和 backups\ 同盘不同命：那是防误操作，这是防整块硬盘没了。 */
        "backup_export_home" => {
            let stamp = req_str(args, "stamp")?;
            let home = std::env::var("USERPROFILE")
                .or_else(|_| std::env::var("HOME"))
                .map_err(|_| "读不到用户目录，无法另存".to_string())?;
            let root = std::path::PathBuf::from(home)
                .join("Documents")
                .join("UrbanSafe备份");
            std::fs::create_dir_all(&root).map_err(|e| format!("创建目录失败：{e}"))?;
            let target = backup::export_copy(db, conn, &root, &stamp)
                .map_err(|e| e.to_string())?;
            if !ctx.headless {
                let _ = std::process::Command::new("explorer.exe")
                    .arg(shown_path(&target))
                    .spawn();
            }
            Ok(Value::String(shown_path(&target)))
        }
        "data_vacuum" => Ok(Value::from(
            backup::vacuum(conn, db).map_err(|e| e.to_string())?,
        )),
        "app_restart" => Err("app_restart 只在界面里用".into()),

        other => Err(format!(
            "没有这条命令：{other}。用 --list 看全部命令名"
        )),
    }
}

/* ============================ 无界面写库保护 ============================ */

/// agent 写库前的快照目录：`data\agent-backups\`，与用户自己的 `backups\` 分开计数，
/// 免得 agent 的改动把界面上那 20 份手动备份挤掉。
pub fn agent_backup_dir(db_path: &Path) -> PathBuf {
    let base = db_path
        .parent()
        .filter(|p| !p.as_os_str().is_empty())
        .map(|p| p.to_path_buf())
        .unwrap_or_else(|| PathBuf::from("."));
    base.join("agent-backups")
}

const AGENT_KEEP: usize = 20;

/// 写库前留一份快照。返回快照文件路径。
pub fn snapshot_before_write(conn: &Connection, db_path: &Path) -> Result<PathBuf, String> {
    let dir = agent_backup_dir(db_path);
    std::fs::create_dir_all(&dir).map_err(|e| format!("建不了 agent 备份目录：{e}"))?;
    // 先把 WAL 收回主库，否则拷出来的库缺最近的写入
    let _ = conn.execute_batch("PRAGMA wal_checkpoint(TRUNCATE);");
    let target = dir.join(format!("urbsafe-before-agent-{}.db", crate::now_ms()));
    std::fs::copy(db_path, &target).map_err(|e| format!("写前快照失败：{e}"))?;

    // 只留最近 AGENT_KEEP 份
    if let Ok(rd) = std::fs::read_dir(&dir) {
        let mut items: Vec<(std::time::SystemTime, PathBuf)> = rd
            .filter_map(|e| e.ok())
            .filter(|e| {
                e.file_name()
                    .to_string_lossy()
                    .starts_with("urbsafe-before-agent-")
            })
            .filter_map(|e| {
                let t = e.metadata().ok()?.modified().ok()?;
                Some((t, e.path()))
            })
            .collect();
        items.sort_by(|a, b| b.0.cmp(&a.0));
        for (_, p) in items.into_iter().skip(AGENT_KEEP) {
            let _ = std::fs::remove_file(p);
        }
    }
    Ok(target)
}

/// 追加一行审计：`data\agent-log.jsonl`。谁（agent）、什么命令、改了几行、成没成。
pub fn audit(db_path: &Path, line: &serde_json::Value) {
    let base = db_path
        .parent()
        .map(|p| p.to_path_buf())
        .unwrap_or_else(|| PathBuf::from("."));
    let path = base.join("agent-log.jsonl");
    if let Ok(mut f) = std::fs::OpenOptions::new().create(true).append(true).open(&path) {
        use std::io::Write;
        let _ = writeln!(f, "{line}");
    }
}

/* ============================ 工具注册表 ============================ */

/// 工具注册表：声明有哪些工具、属于哪个分组、是否已接入。
/// 放在数据底座里，界面与 CLI 的 `bootstrap` 读同一份。
pub fn tool_manifests() -> Vec<ToolManifest> {
    let t = |id: &str,
             name: &str,
             group: &str,
             icon: &str,
             description: &str,
             status: &str| ToolManifest {
        id: id.into(),
        name: name.into(),
        group: group.into(),
        icon: icon.into(),
        description: description.into(),
        version: "0.1.0".into(),
        status: status.into(),
    };

    vec![
        t("overview", "总览", "工作台", "◎", "当前项目的日志进度、待复核隐患与工具入口。", "ready"),
        t("basic", "基础数据", "数据底座", "▦", "工程档案、参建单位、作业班组、人员台账与部位树，所有工具共用。", "ready"),
        t("backup", "数据备份", "数据底座", "⤓", "数据库备份、恢复与压缩，照片文件与导出目录一览。", "ready"),
        t("safety-log", "安全日志", "安全检查", "✎", "专职安全生产管理人员安全日志，一日一页，按日 / 按月导出 PDF。", "ready"),
        t("penalty", "违约处罚", "安全检查", "⚖", "按公司标准表开具安全违约处罚单，导出 Word / PDF；Logo 与收款账户可自定义。", "ready"),
        t("inspection", "检查记录", "安全检查", "☑", "登记每次检查、逐条列隐患并配整改前/后照片，一键导出检查记录表、整改通知书、整改回复。", "ready"),
        t("hazard", "隐患台账", "安全检查", "⚠", "把所有检查记录里的隐患摊平成一张台账：整改状态、复核日期、逾期标红，按状态/单位/部位筛选并导出。", "ready"),
        t("risk", "风险辨识", "风险管控", "◇", "作业活动与设备设施风险清单。", "planned"),
        t("major-work", "危大工程", "风险管控", "▲", "危大工程清单、专项方案关联与验收记录。", "planned"),
        t("document", "文书与档案", "档案", "▤", "整改通知单、处罚单等文书生成，原件统一归档。", "planned"),
    ]
}
/* ============================ 入参骨架（--sample） ============================ */

/// 数据库最近改动时间（主库与 `-wal` 取较大者），单位毫秒。
/// 界面靠它判断「库被别人（CLI / agent）改过」；读不到返回 0，不猜。
pub fn db_stamp(db_path: &Path) -> i64 {
    let stamp = |p: &Path| -> i64 {
        std::fs::metadata(p)
            .ok()
            .and_then(|m| m.modified().ok())
            .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
            .map(|d| d.as_millis() as i64)
            .unwrap_or(0)
    };
    let wal = PathBuf::from(format!("{}-wal", db_path.to_string_lossy()));
    stamp(db_path).max(stamp(&wal))
}

/// 日志保存：一日一页 + 隐患表格
const SAMPLE_SAFETY_LOG: &str = r#"{
  "projectId": "prj-001",
  "logDate": "2026-12-13",
  "weather": "晴 8~15℃",
  "workContent": "1#楼三层梁板钢筋绑扎、模板支设",
  "mainRisk": "高处坠落、物体打击、临时用电",
  "activity": "班前会：交底高处作业安全带高挂低用",
  "checkSite": "作业面临边防护栏杆齐全，脚手板满铺",
  "checkMajor": "模板支撑体系搭设符合方案",
  "checkMachine": "塔吊力矩限位、高度限位灵敏可靠",
  "checkViolation": "1 人未系安全带，现场已纠正并教育",
  "checkHazard": "三层东侧临边缺挡脚板",
  "signer": "王建国",
  "sigOff": "",
  "items": [
    {
      "no": 1,
      "location": "1#楼/三层/东侧",
      "hazard": "临边缺挡脚板，存在坠落风险",
      "measure": "补齐挡脚板并经验收后使用",
      "deadline": "2026-12-15",
      "owner": "张三",
      "review": "已整改/2026-12-14"
    }
  ]
}"#;

/// 检查记录保存：要素 + 隐患（照片写 photos/p<hash>-<len>.jpg 这种相对路径）
const SAMPLE_INSPECTION: &str = r#"{
  "projectId": "prj-001",
  "serial": "JC-AQ-20261213-01",
  "checkDate": "2026-12-13",
  "checkTime": "09:30",
  "checkTypes": ["日常检查"],
  "contents": ["模板支撑", "临边防护"],
  "contentOther": "",
  "orgName": "中国五冶集团有限公司",
  "projectName": "市政道路及安置房工程",
  "persons": ["王建国", "李四"],
  "recordText": "对三层作业面进行日常检查，重点查模板支撑与临边防护。",
  "opinion": "限期整改",
  "rectify": "按规范补齐挡脚板，整改后拍照回复",
  "photos": [],
  "respUnit": "木工班组",
  "issueDept": "项目安全部",
  "issuer": "王建国",
  "rectifyDays": 2,
  "finePerItem": 500,
  "verifier": "王五",
  "rectifier": "张三",
  "supervisor": "赵六",
  "manager": "钱七",
  "sigOff": "",
  "hazards": [
    {
      "location": "1#楼/三层/东侧",
      "detail": "临边缺挡脚板",
      "beforePhoto": "",
      "afterPhoto": ""
    }
  ]
}"#;

/// 违约处罚单保存
const SAMPLE_PENALTY: &str = r#"{
  "projectId": "prj-001",
  "serial": "",
  "occurDate": "2026-12-13",
  "occurTime": "10:20",
  "projectName": "市政道路及安置房工程",
  "unit": "木工班组",
  "manager": "钱七",
  "inspector": "王建国",
  "sigOff": "",
  "amount": 2000,
  "reasons": ["高处作业未系安全带"],
  "photos": [],
  "accountName": "中国五冶集团有限公司",
  "accountNo": "5100 0000 0000 0000 000",
  "accountBank": "中国建设银行示例分行",
  "hazardIds": []
}"#;

/// 人员台账保存（岗位 role / 工种 trade 分开填）
const SAMPLE_PERSON: &str = r#"{
  "projectId": "prj-001",
  "orgId": null,
  "name": "张三",
  "role": "木工",
  "phone": "13800000000",
  "idCardNo": "510902199001010011",
  "idAddress": "四川省示例市船山区XX路XX号",
  "age": 35,
  "ethnicity": "汉族",
  "certType": "",
  "certNo": "",
  "certExpire": "",
  "trade": "模板工",
  "entryDate": "2026-03-01",
  "status": "在场"
}"#;

/// 隐患台账改状态：status 空串 = 不动，只写复核信息
const SAMPLE_HAZARD_REVIEW: &str = r#"{
  "id": "haz-1797000156997-000",
  "status": "已整改",
  "reviewDate": "2026-12-14",
  "reviewNote": "现场已补齐挡脚板并拍照回复"
}"#;

/// 日志隐患转台账：日志 id + 第几条（从 0 开始）
const SAMPLE_PROMOTE: &str = r#"{
  "logId": "log-1797148800000-000",
  "itemIndex": 0
}"#;

/// 一条写命令的入参骨架，**整段就是 `--args` 的内容**（这几条都把对象包在 `input` 里）。
/// 只覆盖「字段多到记不住」的几条，其余看 `--list` 的 args 列。
pub fn sample(name: &str) -> Option<String> {
    let inner = match name {
        "safety_log_save" => SAMPLE_SAFETY_LOG,
        "inspect_save" => SAMPLE_INSPECTION,
        "penalty_save" => SAMPLE_PENALTY,
        "person_save" => SAMPLE_PERSON,
        "hazard_review" => SAMPLE_HAZARD_REVIEW,
        "log_hazard_promote" => SAMPLE_PROMOTE,
        _ => return None,
    };
    Some(format!("{{ \"input\": {inner} }}"))
}

#[cfg(test)]
mod tests {
    use super::*;

    /// 表里登记的每个命令都必须真的在 match 里（否则 agent 会拿到“没有这条命令”）
    #[test]
    fn every_listed_command_is_dispatched() {
        // 会真联网的命令不在这里跑：单测不能依赖网络是否通
        const NET: &[&str] = &["update_check"];
        let conn = crate::open_in_memory().unwrap();
        let ctx = Ctx {
            conn: &conn,
            db_path: std::path::Path::new("urbsafe.db"),
            headless: true,
        };
        for c in COMMANDS {
            if NET.contains(&c.name) {
                continue;
            }
            let err = match dispatch(&ctx, c.name, &serde_json::json!({})) {
                Ok(_) => String::new(),
                Err(e) => e,
            };
            assert!(
                !err.contains("没有这条命令"),
                "{} 登记了但没实现",
                c.name
            );
        }
    }

    /// 版本比较：GitHub 的标签带 `v`，本地是纯数字，段数也可能不同
    #[test]
    fn update_version_compare() {
        use std::cmp::Ordering::*;
        assert_eq!(ver_cmp("v0.1.0", "0.1.0"), Equal);
        assert_eq!(ver_cmp("v0.1.1", "0.1.0"), Greater);
        assert_eq!(ver_cmp("0.10.0", "0.9.9"), Greater);
        assert_eq!(ver_cmp("v1.0", "1.0.0"), Equal);
        assert_eq!(ver_cmp("0.0.9", "0.1.0"), Less);
    }

    /// 下载只接受 GitHub 的 zip，且文件名不能跳出 updates 目录
    #[test]
    fn update_download_rejects_bad_targets() {
        let db = std::path::Path::new("urbsafe.db");
        assert!(update_download(db, "https://github.com/a/a.zip", "x.exe").is_err());
        assert!(update_download(db, "http://example.com/a.zip", "a.zip").is_err());
        assert!(update_download(db, "https://github.com/a/a.zip", "../a.zip").is_err());
    }

    #[test]
    fn unknown_command_and_bad_args_are_rejected() {
        let conn = crate::open_in_memory().unwrap();
        let ctx = Ctx {
            conn: &conn,
            db_path: std::path::Path::new("urbsafe.db"),
            headless: true,
        };
        assert!(dispatch(&ctx, "nope", &serde_json::json!({})).is_err());
        assert!(dispatch(&ctx, "hazard_ledger", &serde_json::json!([1, 2])).is_err());
        assert!(is_write("hazard_review"));
        assert!(!is_write("hazard_ledger"));
    }

    /// `--sample` 给出的骨架必须能被对应命令的入参结构接受：
    /// agent 照抄就得能跑通，骨架一旦和结构脱节（改了字段名）这里立刻红。
    #[test]
    fn samples_match_command_inputs() {
        let v = |name: &str| -> Value {
            let text = sample(name).expect("样例缺失");
            let root: Value = serde_json::from_str(&text).expect("样例不是合法 JSON");
            root.get("input").cloned().expect("样例缺少 input 包装")
        };
        let _: SafetyLogInput = serde_json::from_value(v("safety_log_save")).unwrap();
        let _: InspectionInput = serde_json::from_value(v("inspect_save")).unwrap();
        let _: PenaltyInput = serde_json::from_value(v("penalty_save")).unwrap();
        let _: PersonInput = serde_json::from_value(v("person_save")).unwrap();
        let _: HazardReviewInput = serde_json::from_value(v("hazard_review")).unwrap();
        let _: LogHazardPromoteInput = serde_json::from_value(v("log_hazard_promote")).unwrap();
        // 每个样例必须挂在一个真实登记过的命令上
        for name in [
            "safety_log_save",
            "inspect_save",
            "penalty_save",
            "person_save",
            "hazard_review",
            "log_hazard_promote",
        ] {
            let spec = find(name).unwrap_or_else(|| panic!("{name} 没登记"));
            assert!(spec.write, "{name} 应该是写命令");
        }
        assert!(sample("hazard_ledger").is_none());
    }

    /// 写前快照落在 agent-backups\，且只留最近 20 份
    #[test]
    fn snapshot_keeps_latest_20() {
        let dir = std::env::temp_dir().join(format!("urbsafe-api-{}", crate::now_ms()));
        std::fs::create_dir_all(&dir).unwrap();
        let db = dir.join("urbsafe.db");
        let conn = crate::open(&db).unwrap();
        for _ in 0..23 {
            snapshot_before_write(&conn, &db).unwrap();
        }
        let n = std::fs::read_dir(agent_backup_dir(&db)).unwrap().count();
        assert!(n <= 20, "快照留了 {n} 份");
        drop(conn);
        let _ = std::fs::remove_dir_all(&dir);
    }
}
