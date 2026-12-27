//! 资料模板：程序目录 `资料模板\` 下的模板文件，**只列不预览**。
//!
//! 为什么由宿主代劳、而不是插件自己读盘：
//!   * 插件资源协议 `plugin://` 只解析到 `plugins\<id>\` 里面（`plugin::resolve` 做了
//!     canonicalize + 前缀校验），插件拿不到程序目录其它文件夹；
//!   * 「改名 / 删除」是写文件系统的动作，交给一段外挂脚本做，等于把整块磁盘交出去。
//! 所以扫描、打开目录、定位文件、改名、删除都由宿主这四条命令干，插件只画界面。
//!
//! 约定：
//! ```text
//! UrbanSafe.exe
//! 资料模板\                    ← 不放 knowledge\ 里，免得被「知识合集」当成文档读
//!   检查记录\
//!     安全检查记录表（模板）.docx
//!   交底模板\
//!     安全技术交底（模板）.docx
//!   _回收站\                   ← 删掉的先挪到这里（`_` 前缀天然不进列表），可手工找回
//! ```
//!
//! 老版本用的是 `_已删除\`，现在统一写 `_回收站\`；两个目录都以 `_` 开头，都不会被列出。
//! 文件名/文件夹以 `.` 或 `_` 开头视为停用，不列出（和插件、知识库同一套习惯）。
//! 不读正文、不限文件类型与大小——模板可能是 docx / xlsx / pdf / dwg，宿主一个字节都不碰。

use std::path::{Path, PathBuf};

use serde::Serialize;

/// 程序目录下的文件夹名。用中文，用户打开资源管理器一眼能对上工具名。
pub const DIR_NAME: &str = "资料模板";
/// 删除不是真删：挪进这个子目录（界面叫「回收站」），找不回来属于意外而不是常态
pub const TRASH: &str = "_回收站";
/// 最多 6 层分类；再多说明是拿它当网盘用了
const MAX_DEPTH: usize = 6;
const MAX_FILES: usize = 2000;

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TplFile {
    /// 稳定标识 = 相对 `资料模板` 的路径（正斜杠）
    pub id: String,
    /// 完整文件名（带扩展名），列表就显示这个
    pub name: String,
    /// 去掉扩展名的名字，改名输入框用
    pub stem: String,
    /// 小写扩展名（不含点），无扩展名为空串
    pub ext: String,
    /// 所在子目录（`""` 表示根目录）
    pub folder: String,
    /// 相对路径，和 id 相同（留着对齐 kb 的字段名）
    pub rel: String,
    pub size: u64,
    /// 修改时间（毫秒）
    pub mtime: i64,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TplProblem {
    pub file: String,
    pub message: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TplScan {
    /// 实际扫描的目录（绝对路径）；空态时界面拿它告诉用户放哪
    pub dir: String,
    pub exists: bool,
    pub files: Vec<TplFile>,
    /// 扫到的子目录（相对路径，正斜杠）。空文件夹也照样列出来，界面按它画分类
    pub folders: Vec<String>,
    pub problems: Vec<TplProblem>,
}

/// 目录候选：exe 同级 `资料模板\` 优先，其次 `data\资料模板\`。
pub fn dirs(db_path: &Path) -> Vec<PathBuf> {
    let data_dir = db_path
        .parent()
        .map(|p| p.to_path_buf())
        .unwrap_or_else(|| PathBuf::from("."));
    let mut out = Vec::new();
    if let Some(app_dir) = data_dir.parent() {
        out.push(app_dir.join(DIR_NAME));
    }
    out.push(data_dir.join(DIR_NAME));
    out
}

/// 实际使用的根：候选里第一个存在的目录，都不存在就第一候选。
fn root_of(db_path: &Path) -> PathBuf {
    let candidates = dirs(db_path);
    candidates
        .iter()
        .find(|p| p.is_dir())
        .cloned()
        .or_else(|| candidates.into_iter().next())
        .unwrap_or_else(|| PathBuf::from(DIR_NAME))
}

/// 「打开文件夹」时用：目录不存在就先建出来。
pub fn ensure_dir(db_path: &Path) -> Result<PathBuf, String> {
    let root = root_of(db_path);
    std::fs::create_dir_all(&root).map_err(|e| format!("创建资料模板目录失败：{e}"))?;
    Ok(root)
}

fn hidden(name: &str) -> bool {
    name.starts_with('.') || name.starts_with('_')
}

fn mtime_ms(path: &Path) -> i64 {
    std::fs::metadata(path)
        .and_then(|m| m.modified())
        .ok()
        .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
        .map(|d| d.as_millis() as i64)
        .unwrap_or(0)
}

/// 相对根的路径（正斜杠）；取不到就退回文件名
fn rel_of(root: &Path, path: &Path, fallback: &str) -> String {
    path.strip_prefix(root)
        .map(|p| p.to_string_lossy().replace('\\', "/"))
        .unwrap_or_else(|_| fallback.to_string())
}

fn walk(
    root: &Path,
    dir: &Path,
    depth: usize,
    files: &mut Vec<TplFile>,
    folders: &mut Vec<String>,
    problems: &mut Vec<TplProblem>,
) {
    if depth > MAX_DEPTH || files.len() >= MAX_FILES {
        return;
    }
    let Ok(rd) = std::fs::read_dir(dir) else {
        return;
    };
    let mut entries: Vec<PathBuf> = rd.flatten().map(|e| e.path()).collect();
    entries.sort();
    for path in entries {
        if files.len() >= MAX_FILES {
            return;
        }
        let name = path
            .file_name()
            .map(|s| s.to_string_lossy().to_string())
            .unwrap_or_default();
        if hidden(&name) {
            continue;
        }
        if path.is_dir() {
            let rel = rel_of(root, &path, &name);
            folders.push(rel);
            walk(root, &path, depth + 1, files, folders, problems);
            continue;
        }
        if !path.is_file() {
            // 快捷方式之类就跳过，别把读不出来的入口摆到清单里
            continue;
        }
        let rel = rel_of(root, &path, &name);
        let size = std::fs::metadata(&path).map(|m| m.len()).unwrap_or(0);
        let ext = path
            .extension()
            .map(|e| e.to_string_lossy().to_ascii_lowercase())
            .unwrap_or_default();
        let stem = path
            .file_stem()
            .map(|s| s.to_string_lossy().to_string())
            .unwrap_or_else(|| name.clone());
        let folder = rel.rsplit_once('/').map(|(d, _)| d.to_string()).unwrap_or_default();
        files.push(TplFile {
            id: rel.clone(),
            name,
            stem,
            ext,
            folder,
            rel,
            size,
            mtime: mtime_ms(&path),
        });
    }
}

/// 扫一遍资料模板。目录不存在时返回候选路径 + `exists=false`，界面据此给空态。
pub fn scan(db_path: &Path) -> TplScan {
    let root = root_of(db_path);
    let exists = root.is_dir();
    let mut files = Vec::new();
    let mut folders = Vec::new();
    let mut problems = Vec::new();
    if exists {
        walk(&root, &root, 1, &mut files, &mut folders, &mut problems);
    }
    files.sort_by(|a, b| a.rel.cmp(&b.rel));
    folders.sort();
    TplScan {
        dir: display(&root),
        exists,
        files,
        folders,
        problems,
    }
}

/* ============================ 路径校验 ============================ */

/// 一段名字合法吗（按 Windows 的规矩来，跨平台也保守一点）。
fn bad_segment(seg: &str) -> Option<&'static str> {
    if seg.is_empty() {
        return Some("名称不能为空");
    }
    if seg == "." || seg == ".." {
        return Some("名称不能是 . 或 ..");
    }
    if hidden(seg) {
        return Some("名称不能以 . 或 _ 开头（那是停用标记）");
    }
    if seg
        .chars()
        .any(|c| matches!(c, '<' | '>' | ':' | '"' | '|' | '?' | '*' | '/' | '\\'))
        || seg.chars().any(|c| (c as u32) < 0x20)
    {
        return Some("名称不能带 \\ / : * ? \" < > | 这些字符");
    }
    if seg.ends_with(' ') || seg.ends_with('.') {
        return Some("名称不能以空格或点结尾（Windows 会存不住）");
    }
    if seg.chars().count() > 60 {
        return Some("名称太长（最多 60 个字）");
    }
    if seg.trim().is_empty() {
        return Some("名称不能全是空格");
    }
    None
}

/// 拆相对路径：统一正斜杠、去掉首尾斜杠；空段直接判错。
/// 这一步同时挡住了 `..` 越权，后面的路径拼接都基于它的结果。
fn split_rel(rel: &str) -> Result<Vec<&str>, String> {
    let raw = rel.trim();
    if raw.starts_with('/') {
        return Err("路径要是相对资料模板目录的路径".into());
    }
    let trimmed = raw.trim_matches('/');
    if trimmed.is_empty() {
        return Err("路径为空".into());
    }
    if trimmed.contains('\\') {
        return Err("路径要用正斜杠分隔".into());
    }
    let segs: Vec<&str> = trimmed.split('/').collect();
    for seg in &segs {
        if let Some(msg) = bad_segment(seg) {
            return Err(msg.to_string());
        }
    }
    Ok(segs)
}

/// 相对路径 → 绝对路径（已校验，跑不出 `资料模板\` 之外）。
pub fn abs_of(db_path: &Path, rel: &str) -> Result<PathBuf, String> {
    let segs = split_rel(rel)?;
    let root = root_of(db_path);
    Ok(segs.iter().fold(root, |p, s| p.join(s)))
}

/* ============================ 改名 ============================ */

/// 给 `资料模板` 下的文件或文件夹改名。
///
/// 只允许**同名替换最后一段**：`from` 与 `to` 的父目录必须相同，所以这既不是移动、
/// 也不会把模板搬到别处去。文件改名时如果新名没写扩展名，自动沿用原扩展名
/// （界面上扩展名是独立的角标，输入框里只有主名）。
pub fn rename(db_path: &Path, from: &str, to: &str) -> Result<String, String> {
    let src_segs = split_rel(from)?;
    let dst_segs = split_rel(to)?;
    if src_segs.len() != dst_segs.len() {
        return Err("只能改名，不能挪位置".into());
    }
    let (src_parent, src_name) = src_segs.split_at(src_segs.len() - 1);
    let (dst_parent, dst_name) = dst_segs.split_at(dst_segs.len() - 1);
    if src_parent != dst_parent {
        return Err("只能改名，不能挪位置".into());
    }
    let src_name = src_name[0];
    let mut dst_name = dst_name[0].to_string();

    let root = root_of(db_path);
    let parent = src_parent.iter().fold(root, |p, s| p.join(s));
    let src = parent.join(src_name);
    if !src.exists() {
        return Err(format!("找不到「{from}」（可能已被改名或删除）"));
    }
    // 文件：新名没带扩展名就补上原来的（`安全检查记录表` → `安全检查记录表.docx`）
    if src.is_file() && !dst_name.contains('.') {
        if let Some(ext) = src.extension().and_then(|e| e.to_str()) {
            dst_name = format!("{dst_name}.{ext}");
        }
    }
    if dst_name.chars().count() > 120 {
        return Err("名字太长（连扩展名最多 120 个字）".into());
    }
    if dst_name == src_name {
        return Ok(src_segs.join("/"));
    }
    let dst = parent.join(&dst_name);
    // Windows 不分大小写：只改大小写时 dst.exists() 也是 true，得放行
    let same_path = dst
        .to_string_lossy()
        .to_lowercase()
        .eq(&src.to_string_lossy().to_lowercase());
    if dst.exists() && !same_path {
        return Err(format!("已经有一个叫「{dst_name}」的了"));
    }
    std::fs::rename(&src, &dst).map_err(|e| format!("改名失败：{e}"))?;
    let mut out = src_parent.to_vec();
    out.push(dst_name.as_str());
    Ok(out.join("/"))
}

/* ============================ 删除（先进回收目录） ============================ */

/// 时间戳只用来让回收目录里的名字不撞车，格式由界面给（本地时间 `20261227-1530`），
/// 宿主这边只做白名单过滤，不引第三方时间库。
fn safe_stamp(raw: &str) -> String {
    let ok = !raw.is_empty()
        && raw.len() <= 20
        && raw.chars().all(|c| c.is_ascii_digit() || c == '-');
    if ok {
        raw.to_string()
    } else {
        String::new()
    }
}

/// 删除 = 挪进回收站 `_回收站\`（同盘 rename，不复制、不掉内容），返回挪过去之后的相对路径。
pub fn delete(db_path: &Path, rel: &str, stamp: &str) -> Result<String, String> {
    let src = abs_of(db_path, rel)?;
    if !src.exists() {
        return Err(format!("找不到「{rel}」（可能已被删除）"));
    }
    let name = src
        .file_name()
        .map(|s| s.to_string_lossy().to_string())
        .unwrap_or_default();
    if name.is_empty() || name == DIR_NAME {
        return Err("不能删资料模板根目录".into());
    }
    let root = root_of(db_path);
    let trash = root.join(TRASH);
    std::fs::create_dir_all(&trash).map_err(|e| format!("建「{TRASH}」文件夹失败：{e}"))?;

    let tag = safe_stamp(stamp);
    let base = |n: u32| {
        if tag.is_empty() {
            if n <= 1 { name.clone() } else { format!("{n}-{name}") }
        } else if n <= 1 {
            format!("{tag}-{name}")
        } else {
            format!("{tag}-{n}-{name}")
        }
    };
    let mut n = 1u32;
    let mut target = trash.join(base(n));
    while target.exists() {
        n += 1;
        if n > 999 {
            return Err(format!("回收站里同名文件太多了，请先清理「{TRASH}」"));
        }
        target = trash.join(base(n));
    }
    std::fs::rename(&src, &target).map_err(|e| format!("删除失败：{e}（文件可能正被 Word/Excel 打开）"))?;
    Ok(format!("{TRASH}/{}", target.file_name().unwrap_or_default().to_string_lossy()))
}

/// 给人看的路径：Windows 的 `\\?\` 是扩展长度前缀，不该出现在界面上。
fn display(p: &Path) -> String {
    let s = p.to_string_lossy().to_string();
    match s.strip_prefix(r"\\?\") {
        Some(rest) => rest.to_string(),
        None => s,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn temp_root(tag: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("urbsafe-tpl-{tag}-{}", crate::now_ms()));
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    fn setup(tag: &str) -> (PathBuf, PathBuf) {
        let root = temp_root(tag);
        let db = root.join("data").join("urbsafe.db");
        std::fs::create_dir_all(db.parent().unwrap()).unwrap();
        (root, db)
    }

    #[test]
    fn scans_every_file_type_and_skips_disabled() {
        let (root, db) = setup("scan");
        let tpl = root.join(DIR_NAME);
        std::fs::create_dir_all(tpl.join("检查记录")).unwrap();
        std::fs::create_dir_all(tpl.join("空分类")).unwrap();
        std::fs::create_dir_all(tpl.join("_回收站")).unwrap();
        std::fs::create_dir_all(tpl.join("_已删除")).unwrap(); // 老版本的回收目录，同样不列
        std::fs::write(tpl.join("检查记录").join("安全检查记录表.docx"), b"x").unwrap();
        std::fs::write(tpl.join("说明.pdf"), b"x").unwrap();
        std::fs::write(tpl.join("无扩展名"), b"x").unwrap();
        std::fs::write(tpl.join(TRASH).join("旧模板.docx"), b"x").unwrap();
        std::fs::write(tpl.join("_已删除").join("更旧的模板.docx"), b"x").unwrap();

        let out = scan(&db);
        assert!(out.exists);
        let names: Vec<&str> = out.files.iter().map(|f| f.rel.as_str()).collect();
        assert_eq!(names, vec!["无扩展名", "检查记录/安全检查记录表.docx", "说明.pdf"]);
        let doc = out.files.iter().find(|f| f.ext == "docx").unwrap();
        assert_eq!(doc.stem, "安全检查记录表");
        assert_eq!(doc.folder, "检查记录");
        assert_eq!(doc.name, "安全检查记录表.docx");
        // 空分类、子分类都要列出来；`_已删除` 不进列表
        assert!(out.folders.contains(&"空分类".to_string()));
        assert!(out.folders.contains(&"检查记录".to_string()));
        assert!(!out.folders.iter().any(|f| f.starts_with('_')));
        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn missing_dir_reports_path_and_empty_list() {
        let (root, db) = setup("missing");
        let out = scan(&db);
        assert!(!out.exists);
        assert!(out.files.is_empty());
        assert!(out.dir.ends_with(DIR_NAME), "{}", out.dir);
        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn renames_file_and_folder() {
        let (root, db) = setup("rename");
        let tpl = root.join(DIR_NAME);
        std::fs::create_dir_all(tpl.join("旧分类").join("子类")).unwrap();
        std::fs::write(tpl.join("旧分类").join("模板.docx"), b"x").unwrap();

        // 不给扩展名 → 自动沿用
        assert_eq!(
            rename(&db, "旧分类/模板.docx", "旧分类/新模板").unwrap(),
            "旧分类/新模板.docx"
        );
        assert!(tpl.join("旧分类").join("新模板.docx").is_file());
        assert_eq!(rename(&db, "旧分类", "检查记录").unwrap(), "检查记录");
        assert!(tpl.join("检查记录").join("子类").is_dir());
        assert!(tpl.join("检查记录").join("新模板.docx").is_file());

        assert!(rename(&db, "检查记录", "子/检查记录").is_err());
        assert!(rename(&db, "检查记录", "_停用").is_err());
        assert!(rename(&db, "检查记录", "带*号").is_err());
        assert!(rename(&db, "不存在的分类", "随便").is_err());
        assert_eq!(rename(&db, "检查记录", "检查记录").unwrap(), "检查记录");
        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn delete_moves_into_trash_and_hides_it() {
        let (root, db) = setup("trash");
        let tpl = root.join(DIR_NAME);
        std::fs::create_dir_all(tpl.join("检查记录")).unwrap();
        std::fs::write(tpl.join("检查记录").join("模板.docx"), b"abc").unwrap();

        let rel = delete(&db, "检查记录/模板.docx", "20261227-1530").unwrap();
        assert_eq!(rel, "_回收站/20261227-1530-模板.docx");
        assert!(tpl.join(TRASH).join("20261227-1530-模板.docx").is_file());
        assert!(!tpl.join("检查记录").join("模板.docx").exists());
        // 文件内容没丢
        assert_eq!(std::fs::read(tpl.join(TRASH).join("20261227-1530-模板.docx")).unwrap(), b"abc");
        assert!(scan(&db).files.is_empty());

        // 再删一次同名、同时间戳 → 不覆盖
        std::fs::write(tpl.join("检查记录").join("模板.docx"), b"b").unwrap();
        let rel2 = delete(&db, "检查记录/模板.docx", "20261227-1530").unwrap();
        assert_ne!(rel2, rel);

        // 越权与不存在都要拦住
        assert!(delete(&db, "../urbsafe.db", "").is_err());
        assert!(delete(&db, "没有这个文件.docx", "").is_err());
        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn rejects_traversal_and_bad_paths() {
        let (root, db) = setup("trav");
        std::fs::create_dir_all(root.join(DIR_NAME)).unwrap();
        assert!(abs_of(&db, "../知识库/a.md").is_err());
        assert!(abs_of(&db, "/绝对路径").is_err());
        assert!(abs_of(&db, "a\\b").is_err());
        assert!(abs_of(&db, "分类/文件.docx").is_ok());
        let _ = std::fs::remove_dir_all(&root);
    }
}
