//! 知识库：程序目录 `knowledge\` 下的 markdown 文档，**只读**。
//!
//! 为什么单独一条命令、而不是让插件自己读文件：
//!   * 插件资源协议 `plugin://` 只解析到 `plugins\<id>\` 里面（`plugin::resolve` 做了
//!     canonicalize + 前缀校验），插件拿不到程序目录其它文件夹；
//!   * 让插件自己拼路径去读，等于把「能读整块磁盘」的能力交给一段外挂脚本，
//!     和插件「碰不到业务数据」的边界冲突。
//! 所以由宿主扫一次、把文字交给界面，插件只负责显示与复制。
//!
//! 约定：
//! ```text
//! UrbanSafe.exe
//! knowledge\                 ← 也可以放 data\knowledge\（跟着数据走）
//!   安全管理\
//!     危大工程判定.md
//!   操作规程摘录.md
//! ```
//! 文件名/文件夹以 `.` 或 `_` 开头视为停用，不加载（和插件同一套习惯）。
//! 只认 `.md` / `.markdown`；单文件 2 MB、最多 300 篇、最多 4 层目录——知识库是资料架，
//! 不是网盘。

use std::path::{Path, PathBuf};

use serde::Serialize;

/// 单文件上限：一篇 md 超过 1 MB 多半是把整本书塞进来了，界面渲染会卡
const MAX_FILE_BYTES: u64 = 1024 * 1024;
/// 一次扫描的正文总量上限：`kb_scan` 是把文字一次性交给界面的，
/// 全库几十 MB 会在 IPC 上卡住启动，超出的篇目进 problems 提示拆库
const MAX_TOTAL_BYTES: u64 = 8 * 1024 * 1024;
const MAX_FILES: usize = 300;
const MAX_DEPTH: usize = 4;

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct KbDoc {
    /// 稳定标识 = 相对 knowledge 的路径（正斜杠），界面拿它记住上次读到哪篇
    pub id: String,
    /// 文件名去扩展名，列表标题
    pub name: String,
    /// 相对路径，界面上当副标题
    pub rel: String,
    /// 所在子目录（`""` 表示根目录）
    pub folder: String,
    pub size: u64,
    /// 修改时间（毫秒），界面显示「更新于」
    pub mtime: i64,
    /// 正文（UTF-8，非法字节按替换字符处理）
    pub text: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct KbProblem {
    pub file: String,
    pub message: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct KbScan {
    /// 实际扫描的目录（绝对路径），空态时界面拿它告诉用户放哪
    pub dir: String,
    pub exists: bool,
    pub docs: Vec<KbDoc>,
    /// 扫到的子目录（相对路径，正斜杠；不含隐藏目录）。
    /// 「知识合集」的折叠分类直接拿它当名字——目录名就是分类名，里面没有 md 也照样列出来。
    pub folders: Vec<String>,
    pub problems: Vec<KbProblem>,
}

/// 知识库目录候选：exe 同级 `knowledge\` 优先，其次 `data\knowledge\`。
pub fn dirs(db_path: &Path) -> Vec<PathBuf> {
    let data_dir = db_path
        .parent()
        .map(|p| p.to_path_buf())
        .unwrap_or_else(|| PathBuf::from("."));
    let mut out = Vec::new();
    if let Some(app_dir) = data_dir.parent() {
        out.push(app_dir.join("knowledge"));
    }
    out.push(data_dir.join("knowledge"));
    out
}

fn hidden(name: &str) -> bool {
    name.starts_with('.') || name.starts_with('_')
}

fn is_markdown(path: &Path) -> bool {
    path.extension()
        .and_then(|e| e.to_str())
        .map(|e| {
            let e = e.to_ascii_lowercase();
            e == "md" || e == "markdown"
        })
        .unwrap_or(false)
}

fn mtime_ms(path: &Path) -> i64 {
    std::fs::metadata(path)
        .and_then(|m| m.modified())
        .ok()
        .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
        .map(|d| d.as_millis() as i64)
        .unwrap_or(0)
}

/// 去掉 UTF-8 BOM：Windows 记事本另存的 md 常带，前端渲染会把 BOM 当成正文开头
fn strip_bom(s: &str) -> &str {
    s.strip_prefix('\u{feff}').unwrap_or(s)
}

/// 相对 knowledge 根的路径（正斜杠）；取不到就退回文件名
fn rel_of(root: &Path, path: &Path, fallback: &str) -> String {
    path.strip_prefix(root)
        .map(|p| p.to_string_lossy().replace('\\', "/"))
        .unwrap_or_else(|_| fallback.to_string())
}

fn walk(
    root: &Path,
    dir: &Path,
    depth: usize,
    docs: &mut Vec<KbDoc>,
    folders: &mut Vec<String>,
    problems: &mut Vec<KbProblem>,
    total: &mut u64,
) {
    if depth > MAX_DEPTH || docs.len() >= MAX_FILES {
        return;
    }
    let Ok(rd) = std::fs::read_dir(dir) else {
        return;
    };
    let mut entries: Vec<PathBuf> = rd.flatten().map(|e| e.path()).collect();
    entries.sort();
    for path in entries {
        if docs.len() >= MAX_FILES {
            return;
        }
        let label = path
            .file_name()
            .map(|s| s.to_string_lossy().to_string())
            .unwrap_or_default();
        if hidden(&label) {
            continue;
        }
        if path.is_dir() {
            let rel = rel_of(root, &path, &label);
            folders.push(rel);
            walk(root, &path, depth + 1, docs, folders, problems, total);
            continue;
        }
        if !is_markdown(&path) {
            continue;
        }
        let size = std::fs::metadata(&path).map(|m| m.len()).unwrap_or(0);
        let rel = rel_of(root, &path, &label);
        if size > MAX_FILE_BYTES {
            problems.push(KbProblem {
                file: rel,
                message: format!(
                    "超过 {} MB，未加载（大文件请拆成几篇）",
                    MAX_FILE_BYTES / 1024 / 1024
                ),
            });
            continue;
        }
        if *total + size > MAX_TOTAL_BYTES {
            problems.push(KbProblem {
                file: rel,
                message: format!(
                    "知识库总量超过 {} MB，这一篇和后面的没加载（请把历史资料挪出 knowledge）",
                    MAX_TOTAL_BYTES / 1024 / 1024
                ),
            });
            continue;
        }
        match std::fs::read(&path) {
            Ok(bytes) => {
                let text = String::from_utf8_lossy(&bytes).to_string();
                let text = strip_bom(&text).to_string();
                let folder = rel
                    .rsplit_once('/')
                    .map(|(d, _)| d.to_string())
                    .unwrap_or_default();
                let name = path
                    .file_stem()
                    .map(|s| s.to_string_lossy().to_string())
                    .unwrap_or_else(|| label.clone());
                *total += size;
                docs.push(KbDoc {
                    id: rel.clone(),
                    name,
                    rel,
                    folder,
                    size,
                    mtime: mtime_ms(&path),
                    text,
                });
            }
            Err(e) => problems.push(KbProblem {
                file: rel,
                message: format!("读不出来（{e}）"),
            }),
        }
    }
}

/// 实际使用的 knowledge 根：候选里第一个存在的目录，都不存在就第一候选。
fn root_of(db_path: &Path) -> PathBuf {
    let candidates = dirs(db_path);
    candidates
        .iter()
        .find(|p| p.is_dir())
        .cloned()
        .or_else(|| candidates.into_iter().next())
        .unwrap_or_else(|| PathBuf::from("knowledge"))
}

/// 扫一遍知识库。目录都不存在时返回第一候选路径 + `exists=false`，界面据此给空态。
pub fn scan(db_path: &Path) -> KbScan {
    let root = root_of(db_path);
    let exists = root.is_dir();
    let mut docs = Vec::new();
    let mut folders = Vec::new();
    let mut problems = Vec::new();
    if exists {
        let mut total = 0u64;
        walk(&root, &root, 1, &mut docs, &mut folders, &mut problems, &mut total);
    }
    docs.sort_by(|a, b| a.rel.cmp(&b.rel));
    folders.sort();
    KbScan {
        dir: display(&root),
        exists,
        docs,
        folders,
        problems,
    }
}

/* ============================ 文件夹改名（分类改名） ============================ */

/// 一段目录名合法吗（按 Windows 的规矩来，跨平台也保守一点）。
fn bad_segment(seg: &str) -> Option<&'static str> {
    if seg.is_empty() {
        return Some("分类名不能为空");
    }
    if seg == "." || seg == ".." {
        return Some("分类名不能是 . 或 ..");
    }
    if hidden(seg) {
        return Some("分类名不能以 . 或 _ 开头（那是停用标记）");
    }
    if seg.chars().any(|c| matches!(c, '<' | '>' | ':' | '"' | '|' | '?' | '*' | '/' | '\\'))
        || seg.chars().any(|c| (c as u32) < 0x20)
    {
        return Some("分类名不能带 \\ / : * ? \" < > | 这些字符");
    }
    if seg.ends_with(' ') || seg.ends_with('.') {
        return Some("分类名不能以空格或点结尾（Windows 会存不住）");
    }
    if seg.chars().count() > 60 {
        return Some("分类名太长（最多 60 个字）");
    }
    if seg.trim().is_empty() {
        return Some("分类名不能全是空格");
    }
    None
}

/// 拆相对路径：统一正斜杠、去掉首尾斜杠；空段直接判错。
fn split_rel(rel: &str) -> Result<Vec<&str>, String> {
    let trimmed = rel.trim().trim_matches('/');
    if trimmed.is_empty() {
        return Err("分类路径为空".into());
    }
    if trimmed.contains('\\') {
        return Err("分类路径要用正斜杠分隔".into());
    }
    let segs: Vec<&str> = trimmed.split('/').collect();
    for seg in &segs {
        if let Some(msg) = bad_segment(seg) {
            return Err(msg.to_string());
        }
    }
    Ok(segs)
}

/// 给 knowledge 下的文件夹改名（「知识合集」里改分类名 = 真改磁盘文件夹名）。
///
/// 只允许**同名替换最后一段**：`from` 与 `to` 的父目录必须相同，所以这既不是移动、
/// 也不会把分类搬到别处去。返回改名后的相对路径（正斜杠）。
pub fn rename_folder(db_path: &Path, from: &str, to: &str) -> Result<String, String> {
    let src_segs = split_rel(from)?;
    let dst_segs = split_rel(to)?;
    if src_segs.len() != dst_segs.len() {
        return Err("只能改分类名，不能挪位置".into());
    }
    let (src_parent, src_name) = src_segs.split_at(src_segs.len() - 1);
    let (dst_parent, dst_name) = dst_segs.split_at(dst_segs.len() - 1);
    if src_parent != dst_parent {
        return Err("只能改分类名，不能挪位置".into());
    }
    let src_name = src_name[0];
    let dst_name = dst_name[0];
    if src_name == dst_name {
        return Ok(src_segs.join("/"));
    }

    let root = root_of(db_path);
    let src = src_parent.iter().fold(root.clone(), |p, s| p.join(s)).join(src_name);
    let dst = src_parent.iter().fold(root.clone(), |p, s| p.join(s)).join(dst_name);
    if !src.is_dir() {
        return Err(format!("找不到分类「{from}」（可能已被改名或删除）"));
    }
    if dst.exists() {
        return Err(format!("已经有一个叫「{dst_name}」的分类了"));
    }
    std::fs::rename(&src, &dst).map_err(|e| format!("改名失败：{e}"))?;
    let mut out = src_parent.to_vec();
    out.push(dst_name);
    Ok(out.join("/"))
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
        let dir = std::env::temp_dir().join(format!("urbsafe-kb-{tag}-{}", crate::now_ms()));
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[test]
    fn scans_markdown_recursively_and_skips_disabled() {
        let root = temp_root("scan");
        let db = root.join("data").join("urbsafe.db");
        std::fs::create_dir_all(db.parent().unwrap()).unwrap();
        let kb = root.join("knowledge");
        std::fs::create_dir_all(kb.join("安全管理")).unwrap();
        std::fs::create_dir_all(kb.join("_草稿")).unwrap();
        std::fs::write(kb.join("根目录.md"), "# 一\n正文").unwrap();
        std::fs::write(kb.join("安全管理").join("危大工程.md"), "内容").unwrap();
        std::fs::write(kb.join("_草稿").join("废弃.md"), "不该出现").unwrap();
        std::fs::write(kb.join("说明.txt"), "不是 md").unwrap();
        std::fs::write(kb.join("._hidden.md"), "隐藏").unwrap();
        // 带 BOM 的文件
        std::fs::write(kb.join("bom.md"), "\u{feff}# 带 BOM").unwrap();

        let out = scan(&db);
        assert!(out.exists);
        let names: Vec<&str> = out.docs.iter().map(|d| d.rel.as_str()).collect();
        assert_eq!(names, vec!["bom.md", "安全管理/危大工程.md", "根目录.md"], "{names:?}");
        let bom = out.docs.iter().find(|d| d.rel == "bom.md").unwrap();
        assert_eq!(bom.text, "# 带 BOM");
        assert_eq!(bom.name, "bom");
        let nested = out.docs.iter().find(|d| d.rel.contains("危大")).unwrap();
        assert_eq!(nested.folder, "安全管理");
        assert!(out.problems.is_empty());
        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn missing_dir_reports_path_and_empty_list() {        let root = temp_root("missing");
        let db = root.join("data").join("urbsafe.db");
        std::fs::create_dir_all(db.parent().unwrap()).unwrap();
        let out = scan(&db);
        assert!(!out.exists);
        assert!(out.docs.is_empty());
        assert!(out.dir.ends_with("knowledge"), "{}", out.dir);
        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn renames_folder_like_a_category() {
        let root = temp_root("rename");
        let db = root.join("data").join("urbsafe.db");
        std::fs::create_dir_all(db.parent().unwrap()).unwrap();
        let kb = root.join("knowledge");
        std::fs::create_dir_all(kb.join("安全规范知识库").join("旧子类")).unwrap();
        std::fs::write(kb.join("安全规范知识库").join("a.md"), "内容").unwrap();
        std::fs::create_dir_all(kb.join("工具使用说明")).unwrap();

        let out = rename_folder(&db, "安全规范知识库", "安全规范").unwrap();
        assert_eq!(out, "安全规范");
        assert!(kb.join("安全规范").join("a.md").is_file());
        assert!(!kb.join("安全规范知识库").exists());
        // index 篇目路径也跟着变了，插件靠 id 记「上次读到哪」，改名后必须能对上
        let sc = scan(&db);
        assert!(sc.docs.iter().any(|d| d.rel == "安全规范/a.md" && d.folder == "安全规范"));
        assert!(sc.folders.contains(&"安全规范/旧子类".to_string()));
        assert!(sc.folders.contains(&"工具使用说明".to_string()));

        // 同名、重名、挪位置、非法名、不存在 都要拦住或按预期处理
        assert_eq!(rename_folder(&db, "安全规范", "安全规范").unwrap(), "安全规范");
        assert!(rename_folder(&db, "安全规范", "工具使用说明").is_err());
        assert!(rename_folder(&db, "安全规范", "子/安全规范").is_err());
        assert!(rename_folder(&db, "安全规范", "_停用").is_err());
        assert!(rename_folder(&db, "安全规范", "带/斜杠").is_err());
        assert!(rename_folder(&db, "不存在的分类", "随便").is_err());
        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn display_strips_windows_long_path_prefix() {
        let p = Path::new(r"\\?\C:\示例\知识库");
        assert_eq!(display(p), r"C:\示例\知识库");
        let q = Path::new("/home/u/knowledge");
        assert_eq!(display(q), "/home/u/knowledge");
    }

    #[test]
    fn oversized_file_goes_to_problems() {
        let root = temp_root("big");
        let db = root.join("data").join("urbsafe.db");
        std::fs::create_dir_all(db.parent().unwrap()).unwrap();
        let kb = root.join("knowledge");
        std::fs::create_dir_all(&kb).unwrap();
        let big = vec![b'a'; (MAX_FILE_BYTES + 1) as usize];
        std::fs::write(kb.join("大文件.md"), &big).unwrap();
        let out = scan(&db);
        assert!(out.docs.is_empty());
        assert_eq!(out.problems.len(), 1);
        assert!(out.problems[0].message.contains("MB"));
        let _ = std::fs::remove_dir_all(&root);
    }
}