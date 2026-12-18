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

fn walk(
    root: &Path,
    dir: &Path,
    depth: usize,
    docs: &mut Vec<KbDoc>,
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
            walk(root, &path, depth + 1, docs, problems, total);
            continue;
        }
        if !is_markdown(&path) {
            continue;
        }
        let size = std::fs::metadata(&path).map(|m| m.len()).unwrap_or(0);
        let rel = path
            .strip_prefix(root)
            .map(|p| p.to_string_lossy().replace('\\', "/"))
            .unwrap_or_else(|_| label.clone());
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

/// 扫一遍知识库。目录都不存在时返回第一候选路径 + `exists=false`，界面据此给空态。
pub fn scan(db_path: &Path) -> KbScan {
    let candidates = dirs(db_path);
    let root = candidates
        .iter()
        .find(|p| p.is_dir())
        .cloned()
        .or_else(|| candidates.into_iter().next())
        .unwrap_or_else(|| PathBuf::from("knowledge"));
    let exists = root.is_dir();
    let mut docs = Vec::new();
    let mut problems = Vec::new();
    if exists {
        let mut total = 0u64;
        walk(&root, &root, 1, &mut docs, &mut problems, &mut total);
    }
    docs.sort_by(|a, b| a.rel.cmp(&b.rel));
    KbScan {
        dir: display(&root),
        exists,
        docs,
        problems,
    }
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
    fn missing_dir_reports_path_and_empty_list() {
        let root = temp_root("missing");
        let db = root.join("data").join("urbsafe.db");
        std::fs::create_dir_all(db.parent().unwrap()).unwrap();
        let out = scan(&db);
        assert!(!out.exists);
        assert!(out.docs.is_empty());
        assert!(out.dir.ends_with("knowledge"), "{}", out.dir);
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