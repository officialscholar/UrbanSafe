//! 安全日志 PDF 导出
//!
//! 版式依据《中国五冶集团专职安全生产管理人员安全日志》原表：
//!   * 封面：中国五冶集团项目专职安全生产管理人员 / 安 全 日 志 / 工程名称 / 施工单位 / 记录时段
//!     （不套边框，整月导出时作为第一页）
//!   * 日志页：日期、天气、一、当日主要施工内容…、二、检查情况（5 项）、
//!     当日检查需限期整改的安全隐患一览表（7 列）、专职安全员签名（可打印电子签名图片）
//!
//! 实现方式：生成一份 A4 的 HTML（宋体/黑体、1px 实线表框、mm 单位精确排版），
//! 再用系统自带 Microsoft Edge 的无头模式 `--print-to-pdf` 落成 PDF。
//! 这样中文换行、表格边框、分页交给 Chromium 排版引擎处理，比手写 PDF 指令可靠。

use std::path::{Path, PathBuf};
use std::process::Command;

use crate::models::{Project, SafetyLog, Signature};

const CSS: &str = r#"
@page { size: A4 portrait; margin: 0; }
* { box-sizing: border-box; }
html, body { margin: 0; padding: 0; }
body {
  font-family: "宋体", "SimSun", "Microsoft YaHei", serif;
  color: #000;
  -webkit-print-color-adjust: exact;
}
.page {
  width: 210mm; min-height: 297mm;
  padding: 15mm 18mm 12mm;
  position: relative;
}
/* 内容特别长时宁可多印一页，也不要被裁掉（原表也是续页接着写） */
.page + .page { page-break-before: always; }
.page:not(.cover) { break-inside: auto; }
h1.title {
  font-family: "黑体", "SimHei", "Microsoft YaHei", sans-serif;
  font-size: 16pt; font-weight: 700; letter-spacing: 1pt;
  text-align: center; margin: 0 0 3mm;
}
.meta {
  display: flex; justify-content: space-between; align-items: flex-end;
  font-size: 10.5pt; margin-bottom: 1.5mm;
}
table.form { width: 100%; border-collapse: collapse; table-layout: fixed; }
table.form th, table.form td {
  border: 1px solid #000; font-size: 10pt; line-height: 1.5;
  padding: 1.2mm 1.6mm; vertical-align: top; text-align: left;
  word-break: break-word; white-space: pre-wrap;
}
table.form th { font-weight: 400; }
/* 隐患表每行按原表留 15mm 高，填字多了自然撑高 */
table.items td { height: 15mm; }
tr.section th {
  font-family: "黑体", "SimHei", sans-serif;
  font-size: 10.5pt; font-weight: 700; text-align: center;
  vertical-align: middle; height: 7mm; padding: 0;
}
tr.section th.right { text-align: center; }
/* 隐患表表头字比正文小一点，7 列才排得下一行（原表也是单行表头） */
tr.items-head th { font-size: 9pt; }
.label { text-align: left; }
/* 整改期限列窄，日期不换行、字号收一点，2026-12-11 才不会被拆成两行。
   选择器要带 table.form td，否则会被上面 `table.form td { white-space: pre-wrap }` 盖掉 */
table.form td.cell-date { white-space: nowrap; font-size: 9pt; padding-left: 0.8mm; padding-right: 0.8mm; }
.sig { margin-top: 4mm; font-size: 10.5pt; }
.sig u { text-decoration: none; border-bottom: 1px solid #000; padding: 0 8mm 0 3mm; }
/* 电子签名：按高度缩放，签名图片压在签名行上，宽度不超过半张纸，
   避免扫描件里的大片空白把签名挤到角落 */
.sig-img {
  height: 13mm; max-width: 62mm; object-fit: contain;
  vertical-align: -4mm; margin: 0 2mm 0 3mm;
  border-bottom: 1px solid #000;
}
.cover { padding: 0; }
/* 封面不套外框，只靠版面留白：原件是印刷本，电子版去掉边框更干净 */
.cover-box {
  position: absolute; left: 13mm; top: 45mm; width: 184mm; height: 192mm;
  display: flex; flex-direction: column; align-items: center;
}
.cover-org {
  font-family: "黑体", "SimHei", sans-serif;
  font-size: 16.5pt; letter-spacing: 0.5pt; margin-top: 26mm;
}
.cover-title {
  font-family: "黑体", "SimHei", sans-serif;
  font-size: 34pt; font-weight: 700; letter-spacing: 6pt;
  margin-top: 34mm; text-indent: 6pt;
}
.cover-fields { margin-top: 28mm; font-size: 12pt; line-height: 2.7; }
.cover-fields .row { display: flex; align-items: flex-end; }
.cover-fields .k { width: 26mm; }
.cover-fields .v {
  min-width: 62mm; border-bottom: 1px solid #000; text-align: center;
  padding: 0 3mm 0.5mm; font-size: 11.5pt;
}
"#;

fn esc(s: &str) -> String {
    s.replace('&', "&amp;")
        .replace('<', "&lt;")
        .replace('>', "&gt;")
        .replace('"', "&quot;")
}

/// 2026-12-10 → 2026 年 12 月 10 日
fn cn_date(date: &str) -> String {
    let p: Vec<&str> = date.split('-').collect();
    if p.len() == 3 {
        let d = p[2].trim_start_matches('0');
        format!("{} 年 {} 月 {} 日", p[0], p[1].trim_start_matches('0'), d)
    } else {
        date.to_string()
    }
}

/// 2026-12 → 2026 年 12 月
fn cn_month(month: &str) -> String {
    let p: Vec<&str> = month.split('-').collect();
    if p.len() >= 2 {
        format!("{} 年 {} 月", p[0], p[1].trim_start_matches('0'))
    } else {
        month.to_string()
    }
}

fn empty_log(project_id: &str, date: &str) -> SafetyLog {
    SafetyLog {
        id: String::new(),
        project_id: project_id.into(),
        log_date: date.into(),
        weather: String::new(),
        work_content: String::new(),
        main_risk: String::new(),
        activity: String::new(),
        check_site: String::new(),
        check_major: String::new(),
        check_machine: String::new(),
        check_violation: String::new(),
        check_hazard: String::new(),
        signer: String::new(),
        sig_off: String::new(),
        items: Vec::new(),
        created_at: String::new(),
        updated_at: String::new(),
    }
}

fn page_log(log: &SafetyLog, signature: Option<&Signature>) -> String {
    let mut items_html = String::new();
    let mut rows = 0;
    for item in &log.items {
        if item.location.trim().is_empty()
            && item.hazard.trim().is_empty()
            && item.measure.trim().is_empty()
            && item.owner.trim().is_empty()
        {
            continue;
        }
        rows += 1;
        items_html.push_str(&format!(
            "<tr><td style=\"text-align:center\">{}</td><td>{}</td><td>{}</td><td>{}</td>\
             <td class=\"cell-date\">{}</td><td>{}</td><td>{}</td></tr>",
            rows,
            esc(&item.location),
            esc(&item.hazard),
            esc(&item.measure),
            esc(&item.deadline),
            esc(&item.owner),
            esc(&item.review)
        ));
    }
    for _ in rows..5 {
        rows += 1;
        items_html.push_str(&format!(
            "<tr><td style=\"text-align:center\">{rows}</td><td></td><td></td><td></td><td></td><td></td><td></td></tr>"
        ));
    }

    // 有电子签名图片就打印图片（压在签名行上），没有则退回手写空行 / 姓名
    // 签名图可能存成 photos/ 相对路径，统一还原成 data URL 再交给浏览器内核渲染
    let sig = match signature.filter(|s| !s.image.trim().is_empty()) {
        Some(s) => format!(
            "专职安全员签名：<img class=\"sig-img\" src=\"{}\" alt=\"\">",
            esc(&crate::media::to_data_url(&s.image))
        ),
        None if log.signer.trim().is_empty() => "专职安全员签名：<u></u>".to_string(),
        None => format!("专职安全员签名：<u>{}</u>", esc(&log.signer)),
    };

    format!(
        r#"<div class="page">
  <h1 class="title">专职安全生产管理人员安全日志</h1>
  <div class="meta"><span>日期：{date}</span><span>天气状况：{weather}</span></div>
  <table class="form">
    <colgroup><col style="width:19%"><col style="width:81%"></colgroup>
    <tr class="section"><th colspan="2">一、当日主要施工内容、安全风险和安全活动</th></tr>
    <tr><th class="label" style="height:12mm">当日施工主要部位、施工内容和作业人数</th><td>{work}</td></tr>
    <tr><th class="label" style="height:9mm">当日主要安全生产风险</th><td>{risk}</td></tr>
    <tr><th class="label" style="height:9mm">当日安全活动情况</th><td>{activity}</td></tr>
    <tr class="section"><th class="label">二、检查情况</th><th class="right">检查记录</th></tr>
    <tr><th class="label" style="height:16mm">施工现场安全生产检查情况</th><td>{site}</td></tr>
    <tr><th class="label" style="height:16mm">危险性较大工程安全专项施工方案实施情况</th><td>{major}</td></tr>
    <tr><th class="label" style="height:16mm">机械设备、临时施工用电、消防安全检查情况</th><td>{machine}</td></tr>
    <tr><th class="label" style="height:16mm">现场作业人员违规违章行为纠正或查处情况</th><td>{violation}</td></tr>
    <tr><th class="label" style="height:12mm">重大事故隐患排查治理情况</th><td>{hazard}</td></tr>
    <tr class="section"><th colspan="2">当日检查需限期整改的安全隐患一览表</th></tr>
  </table>
  <table class="form items" style="margin-top:-1px">
    <colgroup>
      <col style="width:8%"><col style="width:17%"><col style="width:19%"><col style="width:11%">
      <col style="width:12%"><col style="width:10%"><col style="width:23%">
    </colgroup>
    <tr class="section items-head"><th style="width:8%">序号</th><th>部位</th><th>安全隐患</th><th>处置措施</th>
        <th>整改期限</th><th>整改责任人</th><th>复核整改情况/复核日期</th></tr>
    {items}
  </table>
  <div class="sig">{sig}</div>
</div>"#,
        date = cn_date(&log.log_date),
        weather = esc(&log.weather),
        work = esc(&log.work_content),
        risk = esc(&log.main_risk),
        activity = esc(&log.activity),
        site = esc(&log.check_site),
        major = esc(&log.check_major),
        machine = esc(&log.check_machine),
        violation = esc(&log.check_violation),
        hazard = esc(&log.check_hazard),
        items = items_html,
        sig = sig,
    )
}

fn page_cover(project: &Project, month: &str) -> String {
    format!(
        r#"<div class="page cover">
  <div class="cover-box">
    <div class="cover-org">中国五冶集团项目专职安全生产管理人员</div>
    <div class="cover-title">安 全 日 志</div>
    <div class="cover-fields">
      <div class="row"><span class="k">工程名称：</span><span class="v">{name}</span></div>
      <div class="row"><span class="k">施工单位：</span><span class="v">{contractor}</span></div>
      <div class="row"><span class="k">记录时段：</span><span class="v">{period}</span></div>
    </div>
  </div>
</div>"#,
        name = esc(&project.name),
        contractor = esc(&project.contractor_org),
        period = cn_month(month),
    )
}

fn document(title: &str, body: &str) -> String {
    format!(
        r#"<!doctype html>
<html lang="zh-CN"><head><meta charset="utf-8"><title>{title}</title>
<style>{CSS}</style></head><body>{body}</body></html>"#
    )
}

/// 生成完整 HTML。scope = day | month
/// 整月 = 封面 + 当月有记录的每一天（按日期升序），不再夹填写说明页。
pub fn build_html(
    project: &Project,
    logs: &[SafetyLog],
    scope: &str,
    key: &str,
    signatures: &[Signature],
) -> Result<String, String> {
    let month = if key.len() >= 7 { &key[..7] } else { key };
    let sig_of = |name: &str| {
        signatures
            .iter()
            .find(|s| s.name.trim() == name.trim() && !s.image.trim().is_empty())
    };
    // 当天把签名位切成「用输入文字」时，这一页就只印姓名
    let sig_for = |log: &SafetyLog| {
        if crate::models::sig_on(&log.sig_off, "signer") {
            sig_of(&log.signer)
        } else {
            None
        }
    };

    match scope {
        "month" => {
            let mut body = page_cover(project, month);
            let mut days: Vec<&SafetyLog> = logs.iter().filter(|l| l.log_date.starts_with(month)).collect();
            days.sort_by(|a, b| a.log_date.cmp(&b.log_date));
            if days.is_empty() {
                return Err(format!("{} 还没有日志记录，先录一天再导出整月", cn_month(month)));
            }
            for log in days {
                body.push_str(&page_log(log, sig_for(log)));
            }
            Ok(document("安全日志（月度）", &body))
        }
        _ => {
            let log = logs
                .iter()
                .find(|l| l.log_date == key)
                .cloned()
                .unwrap_or_else(|| empty_log(&project.id, key));
            Ok(document("安全日志", &page_log(&log, sig_for(&log))))
        }
    }
}

/// 找可用的 Chromium 内核浏览器做 `--print-to-pdf`。
///
/// 顺序固定为 Edge → Edge Beta → Chrome：本机装了 Edge 时一定用 Edge，
/// 这样同一台机器上的 PDF 渲染结果不会因为多装了个 Chrome 就变样。
/// 只有 Edge 被卸掉/被策略移除时才会落到 Chrome，属于兜底，不是等效替换。
pub fn find_edge() -> Option<PathBuf> {
    let mut candidates: Vec<PathBuf> = Vec::new();
    for root in ["ProgramFiles(x86)", "ProgramFiles", "LOCALAPPDATA"] {
        if let Ok(base) = std::env::var(root) {
            let base = PathBuf::from(base);
            for tail in [
                ["Microsoft", "Edge", "Application", "msedge.exe"],
                ["Microsoft", "Edge Beta", "Application", "msedge.exe"],
                ["Google", "Chrome", "Application", "chrome.exe"],
            ] {
                let mut p = base.clone();
                for seg in tail {
                    p.push(seg);
                }
                candidates.push(p);
            }
        }
    }
    candidates.into_iter().find(|p| p.is_file())
}

/// 非 ASCII 路径转成合法的 file:// URL（中文目录名也能打开）
fn file_url(path: &Path) -> String {
    let raw = path.to_string_lossy().replace('\\', "/");
    let mut out = String::from("file:///");
    for b in raw.bytes() {
        match b {
            b'A'..=b'Z' | b'a'..=b'z' | b'0'..=b'9' | b'/' | b':' | b'.' | b'-' | b'_' | b'~' => {
                out.push(b as char)
            }
            _ => out.push_str(&format!("%{b:02X}")),
        }
    }
    out
}

/// 复用的 Edge 用户数据目录。
///
/// 原来每打一份 PDF 都在 `%TEMP%\urbsafe-logpdf-<pid>\edge-profile` 新建一个 profile，
/// 打完再把整个目录删掉：实测这个 profile 有 246 个文件、6.8 MB，建 + 删要
/// 0.35~0.4 秒，占单份导出时间的 1/4。改成进程内共用一份，打之前不再重建。
fn shared_profile() -> PathBuf {
    std::env::temp_dir().join("urbsafe-edge-profile")
}

/// 同一时刻只允许一份 PDF 在打。
///
/// 共用 profile 后必须串行：Chromium 发现同一 user-data-dir 已有实例在跑时，
/// 会把新命令行「转发」给那个实例然后立刻以退出码 0 结束，结果就是等不到文件
/// （实测：退出码 0、15 秒后仍无 PDF）。串起来最稳，导出本来就是人工点一次。
static PRINT_LOCK: std::sync::Mutex<()> = std::sync::Mutex::new(());

/// 上一次打印结束的时刻。
///
/// PDF 落盘时浏览器进程其实还在退出，紧接着再发一单，会撞上「实例还活着」而被
/// 转发走。所以上一单刚结束不久（1.2 秒内）就直接用一次性 profile，别去蹭共用
/// 的那份；隔开一点时间再用共用 profile。
static LAST_PRINT: std::sync::Mutex<Option<std::time::Instant>> = std::sync::Mutex::new(None);

const SHARE_COOLDOWN: std::time::Duration = std::time::Duration::from_millis(1200);

static PRUNED: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);

/// 清掉上次遗留的临时 HTML / 一次性 profile：后台线程做，不占导出时间
fn prune_stale_once_async() {
    use std::sync::atomic::Ordering;
    if PRUNED.swap(true, Ordering::Relaxed) {
        return;
    }
    std::thread::spawn(|| {
        let temp = std::env::temp_dir();
        let Ok(rd) = std::fs::read_dir(&temp) else {
            return;
        };
        let now = std::time::SystemTime::now();
        for entry in rd.flatten() {
            let name = entry.file_name().to_string_lossy().to_string();
            let ours = name.starts_with("urbsafe-logpdf-")
                || name.starts_with("urbsafe-pdf-profile-")
                || (name.starts_with("urbsafe-pdf-") && name.ends_with(".html"));
            if !ours {
                continue;
            }
            // 只清 6 小时以前的东西，另一个正在运行的实例不会被误删
            let old = entry
                .metadata()
                .and_then(|m| m.modified())
                .ok()
                .and_then(|t| now.duration_since(t).ok())
                .map(|d| d.as_secs() > 6 * 3600)
                .unwrap_or(false);
            if !old {
                continue;
            }
            let path = entry.path();
            if path.is_dir() {
                let _ = std::fs::remove_dir_all(&path);
            } else {
                let _ = std::fs::remove_file(&path);
            }
        }
    });
}

/// 文件写完没有：体积够大，且末尾有 `%%EOF`（防止拿到写了一半的 PDF）
fn pdf_ready(path: &Path) -> bool {
    use std::io::{Read, Seek, SeekFrom};
    let Ok(meta) = std::fs::metadata(path) else {
        return false;
    };
    if meta.len() <= 1024 {
        return false;
    }
    let Ok(mut f) = std::fs::File::open(path) else {
        return false;
    };
    let start = meta.len().saturating_sub(2048);
    if f.seek(SeekFrom::Start(start)).is_err() {
        return false;
    }
    let mut tail = Vec::new();
    if f.read_to_end(&mut tail).is_err() {
        return false;
    }
    tail.windows(5).any(|w| w == b"%%EOF")
}

/// 跑一次 Edge 打印，等到 PDF 落盘为止。返回是否成功。
fn run_print(edge: &Path, html_path: &Path, out: &Path, profile: &Path, timeout_ms: u64) -> bool {
    use std::time::{Duration, Instant};

    let _ = std::fs::create_dir_all(profile);
    let args = vec![
        "--headless=new".to_string(),
        "--disable-gpu".to_string(),
        "--no-first-run".to_string(),
        "--no-default-browser-check".to_string(),
        "--disable-extensions".to_string(),
        "--disable-background-networking".to_string(),
        "--no-pdf-header-footer".to_string(),
        "--run-all-compositor-stages-before-draw".to_string(),
        // 3 秒不够：机构图那种几十个绝对定位、带 mm 坐标的页面，偶发打印出一版
        // 「某几块框没画上去」的半成品（第四十七轮实测：单位层、总监理工程师、
        // 作业班组整排缺失，PDF 里文字流仍在，只是没 paint）。放宽到 8 秒，
        // 单份导出也就多等一两秒，换来的是不会拿到一张缺块的文件。
        "--virtual-time-budget=8000".to_string(),
        format!("--user-data-dir={}", profile.display()),
        format!("--print-to-pdf={}", out.display()),
        file_url(html_path),
    ];
    if let Ok(status) = Command::new(edge).args(&args).status() {
        if !status.success() {
            return false;
        }
    } else {
        return false;
    }

    // Chromium 的打印进程独立于命令行进程：命令早就退出了，文件还要再等一会儿才出现。
    // 所以这里按短间隔轮询（原来固定 150ms 一档，光等就多花一百多毫秒）。
    let t0 = Instant::now();
    while t0.elapsed() < Duration::from_millis(timeout_ms) {
        if pdf_ready(out) {
            return true;
        }
        let waited = t0.elapsed();
        let step = if waited < Duration::from_millis(800) { 25 } else { 80 };
        std::thread::sleep(Duration::from_millis(step));
    }
    false
}

/// 删一个临时 profile 目录。
///
/// 不能就地删：PDF 落盘时浏览器进程还在退出，目录里的文件还被占用，直接
/// `remove_dir_all` 会失败（还静默了），一台机器上就这么堆出十几个 6 MB 的
/// `urbsafe-pdf-profile-*`。改成等一会儿再删，失败再重试几次。
fn remove_dir_later(path: PathBuf) {
    std::thread::spawn(move || {
        for _ in 0..6 {
            std::thread::sleep(std::time::Duration::from_millis(1200));
            if !path.exists() {
                return;
            }
            if std::fs::remove_dir_all(&path).is_ok() {
                return;
            }
        }
    });
}

/// 把 HTML 打印成 PDF：写临时 HTML → Edge 无头打印 → 等文件落盘
pub fn print_pdf(html: &str, out: &Path) -> Result<(), String> {
    let edge = find_edge().ok_or_else(|| {
        "没找到可用的 Edge/Chrome，无法生成 PDF。请安装 Microsoft Edge（Windows 10/11 默认自带）后重试；也可以先用 Word 版本自行打印为 PDF".to_string()
    })?;

    let temp = std::env::temp_dir();
    let stamp = format!(
        "{}-{}",
        std::process::id(),
        std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map(|d| d.as_nanos())
            .unwrap_or(0)
    );
    let html_path = temp.join(format!("urbsafe-pdf-{stamp}.html"));
    std::fs::write(&html_path, html).map_err(|e| format!("写临时 HTML 失败：{e}"))?;

    if let Some(dir) = out.parent() {
        std::fs::create_dir_all(dir).map_err(|e| format!("建导出目录失败：{e}"))?;
    }
    let _ = std::fs::remove_file(out);

    let _guard = PRINT_LOCK
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner());
    prune_stale_once_async();

    // 上一单刚打完就别再蹭共用 profile（浏览器进程还在退出，会被转发走）
    let recent = {
        let last = LAST_PRINT
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        last.map(|t| t.elapsed() < SHARE_COOLDOWN).unwrap_or(false)
    };

    let mut ok = false;
    if !recent {
        // 正常路径：共用 profile，最多等 6 秒（实测单份 1~4 秒）
        ok = run_print(&edge, &html_path, out, &shared_profile(), 6000);
    }
    if !ok {
        // 共用 profile 可能被另一个正在运行的实例占着（这时打印请求会被转发走、
        // 不出文件）。退回到一次性 profile 再打一次，避免整单导出失败。
        let one_off = temp.join(format!("urbsafe-pdf-profile-{stamp}"));
        ok = run_print(&edge, &html_path, out, &one_off, 12000);
        remove_dir_later(one_off);
    }
    {
        let mut last = LAST_PRINT
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        *last = Some(std::time::Instant::now());
    }
    let _ = std::fs::remove_file(&html_path);

    if ok {
        Ok(())
    } else {
        Err("Edge 没有生成 PDF，请重试；若一直失败，检查 Edge 是否被安全软件拦截".into())
    }
}

/// 导出入口：返回生成的 PDF 路径
pub fn export(
    project: &Project,
    logs: &[SafetyLog],
    scope: &str,
    key: &str,
    signatures: &[Signature],
    out_dir: &Path,
) -> Result<PathBuf, String> {
    let html = build_html(project, logs, scope, key, signatures)?;
    // 文件名里不留空格，方便在资源管理器里排序、复制路径
    let month_cn = cn_month(if key.len() >= 7 { &key[..7] } else { key }).replace(' ', "");
    let file_name = match scope {
        "month" => format!("安全日志_{month_cn}.pdf"),
        _ => format!("安全日志_{key}.pdf"),
    };
    let out = out_dir.join(file_name);
    print_pdf(&html, &out)?;
    Ok(out)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn project() -> Project {
        Project {
            id: "prj-001".into(),
            name: "示例工程项目".into(),
            code: "2311-511726-04-01-856118".into(),
            category: "工业".into(),
            address: "四川省示例市".into(),
            owner_org: "示例城建投资集团".into(),
            contractor_org: "中国五冶集团有限公司".into(),
            supervisor_org: "示例工程管理公司集团有限公司".into(),
            start_date: "2026-01-01".into(),
            end_date: "2027-12-31".into(),
            status: "在建".into(),
            build_area: 0.0,
            invest_wan: 0.0,
            permit_no: String::new(),
            archived: false,
            owner_org_id: String::new(),
            contractor_org_id: String::new(),
            supervisor_org_id: String::new(),
            survey_org: String::new(),
            design_org: String::new(),
            unit_count: 0,
            structure_types: String::new(),
            site_area: 0.0,
            safety_cost: 0.0,
            contract_scope: String::new(),
            floors_above: 0,
            floors_below: 0,
        }
    }

    #[test]
    fn day_page_has_all_sections() {
        let mut log = empty_log("prj-001", "2026-12-10");
        log.weather = "晴".into();
        log.signer = "李建国".into();
        let html = build_html(&project(), &[log], "day", "2026-12-10", &[]).unwrap();
        for label in [
            "专职安全生产管理人员安全日志",
            "当日施工主要部位、施工内容和作业人数",
            "当日主要安全生产风险",
            "当日安全活动情况",
            "施工现场安全生产检查情况",
            "危险性较大工程安全专项施工方案实施情况",
            "机械设备、临时施工用电、消防安全检查情况",
            "现场作业人员违规违章行为纠正或查处情况",
            "重大事故隐患排查治理情况",
            "当日检查需限期整改的安全隐患一览表",
            "整改责任人",
            "复核整改情况/复核日期",
            "专职安全员签名：",
            "2026 年 12 月 10 日",
        ] {
            assert!(html.contains(label), "缺少：{label}");
        }
        // 空白行补齐到 5 行
        assert_eq!(html.matches("<tr><td style=\"text-align:center\">").count(), 5);
    }

    #[test]
    fn month_export_is_cover_then_each_day_only() {
        let mut a = empty_log("prj-001", "2026-12-01");
        a.work_content = "A 内容".into();
        let mut b = empty_log("prj-001", "2026-12-02");
        b.work_content = "B 内容".into();
        let html = build_html(&project(), &[b, a], "month", "2026-12", &[]).unwrap();
        assert!(html.contains("安 全 日 志"));
        // 填写说明页不再夹在中间
        assert!(!html.contains("记录内容填写说明"));
        assert!(!html.contains("guide-text"));
        assert!(html.contains("2026 年 12 月 1 日"));
        assert!(html.contains("2026 年 12 月 2 日"));
        assert_eq!(html.matches("class=\"page").count(), 3); // 封面 + 两天
        // 封面在前、日期升序在后
        let cover_at = html.find("安 全 日 志").unwrap();
        let first_day = html.find("2026 年 12 月 1 日").unwrap();
        assert!(cover_at < first_day);
        assert!(first_day < html.find("2026 年 12 月 2 日").unwrap());
        // 封面不再套外框
        assert!(!html.contains("border: 1.2px solid #000"), "封面外框应已去掉");
    }

    #[test]
    fn month_export_needs_data() {
        let err = build_html(&project(), &[], "month", "2026-12", &[]).unwrap_err();
        assert!(err.contains("还没有日志记录"));
    }

    #[test]
    fn signature_image_replaces_blank_line() {
        let mut log = empty_log("prj-001", "2026-12-10");
        log.signer = "王建国".into();
        let sig = Signature {
            id: "sig-1".into(),
            project_id: "prj-001".into(),
            name: "王建国".into(),
            image: "data:image/png;base64,iVBORw0KGgo=".into(),
            updated_at: String::new(),
        };

        let with_sig = build_html(&project(), &[log.clone()], "day", "2026-12-10", &[sig.clone()]).unwrap();
        assert!(with_sig.contains("<img class=\"sig-img\""));
        assert!(with_sig.contains("data:image/png;base64,iVBORw0KGgo="));

        // 签名人换了：不该套用别人的签名，退回姓名手写行
        let mut other = log;
        other.signer = "王海涛".into();
        let no_sig = build_html(&project(), &[other], "day", "2026-12-10", &[sig]).unwrap();
        assert!(!no_sig.contains("<img class=\"sig-img\""));
        assert!(no_sig.contains("<u>王海涛</u>"));
    }

    /// 调版式用的临时探针：把样例 HTML 写到 %TEMP%，人工渲染核对
    /// cargo test -p urbsafe-core dump_layout -- --ignored --nocapture
    #[test]
    #[ignore]
    fn dump_layout() {
        let mut log = empty_log("prj-001", "2026-12-10");
        log.weather = "晴".into();
        log.work_content =
            "原料车间 2 层模板安装，木工 12 人、钢筋工 8 人；成品库地坪浇筑 6 人；新进场 3 人。".into();
        log.main_risk = "高处作业、模板支撑体系、临时用电、起重吊装。".into();
        log.activity = "班前安全教育 1 次；项目部周检查；安全技术交底 2 次。".into();
        log.check_site =
            "检查临边洞口防护，2 处栏杆缺失已通知木工班整改；动火作业 1 处，已办动火证并配灭火器。".into();
        log.check_major = "原料车间 2 层模板支撑体系验收完成，立杆间距、扫地杆符合方案；已挂安全警示标志。".into();
        log.check_machine =
            "塔吊 1 台运行正常，日检记录齐全；配电箱漏电保护动作试验合格；办公区灭火器压力正常。".into();
        log.check_violation = "抽查架子工 4 人持证齐全；纠正未系安全带 1 人（王强，木工班，2 层东侧）。".into();
        log.check_hazard = "当日未发现重大事故隐患；一般隐患 2 条已登记附表。".into();
        log.signer = "王建国".into();
        log.items = vec![
            crate::models::SafetyLogItem {
                no: 1,
                location: "原料车间 2 层东侧".into(),
                hazard: "临边防护栏杆缺失，未挂密目网".into(),
                measure: "补齐栏杆并挂密目网，验收合格后使用".into(),
                deadline: "2026-12-11".into(),
                owner: "张伟".into(),
                review: String::new(),
            },
            crate::models::SafetyLogItem {
                no: 2,
                location: "成品库北侧通道".into(),
                hazard: "电缆拖地泡水".into(),
                measure: "架空敷设并加装护套".into(),
                deadline: "2026-12-10".into(),
                owner: "李强".into(),
                review: "已整改，12 月 10 日复核合格".into(),
            },
        ];
        let html = build_html(&project(), &[log], "day", "2026-12-10", &signatures()).unwrap();
        let path = std::env::temp_dir().join("urbsafe_layout.html");
        std::fs::write(&path, html).unwrap();
        // 整月一份：封面 + 每日，方便人工核对页序与封面留白
        let mut d1 = empty_log("prj-001", "2026-12-09");
        d1.weather = "多云".into();
        d1.work_content = "成品库屋面防水收口，防水班 6 人。".into();
        d1.signer = "王建国".into();
        let mut d2 = empty_log("prj-001", "2026-12-10");
        d2.weather = "晴".into();
        d2.signer = "王建国".into();
        let month = build_html(&project(), &[d1, d2], "month", "2026-12", &signatures()).unwrap();
        std::fs::write(std::env::temp_dir().join("urbsafe_month.html"), month).unwrap();
        println!("WROTE {}", path.display());
    }

    /// 探针用：一张手写样的签名图（SVG data URL，实际是前端 canvas 生成的 PNG）
    fn signatures() -> Vec<Signature> {
        vec![Signature {
            id: "sig-1".into(),
            project_id: "prj-001".into(),
            name: "王建国".into(),
            image: "data:image/svg+xml;base64,PHN2ZyB4bWxucz0iaHR0cDovL3d3dy53My5vcmcvMjAwMC9zdmciIHdpZHRoPSIyNjAiIGhlaWdodD0iODAiPjxwYXRoIGQ9Ik0xMCA2MCBDIDQwIDIwLCA2MCAyMCwgNzAgNTAgUyAxMDAgODAsIDEzMCA0MCBTIDE3MCAxMCwgMjAwIDUwIiBzdHJva2U9IiMwMDAiIHN0cm9rZS13aWR0aD0iNCIgZmlsbD0ibm9uZSIvPjwvc3ZnPg==".into(),
            updated_at: String::new(),
        }]
    }

    #[test]
    fn month_cover_starts_the_document() {
        let mut a = empty_log("prj-001", "2026-12-01");
        a.signer = "王建国".into();
        let html = build_html(&project(), &[a], "month", "2026-12", &signatures()).unwrap();
        assert!(html.contains("中国五冶集团项目专职安全生产管理人员"));
        assert!(html.contains("中国五冶集团有限公司"));
        assert!(html.contains("2026 年 12 月"));
        assert!(html.starts_with("<!doctype html>")); // 封面就是第一页
        assert_eq!(html.matches("class=\"page").count(), 2);
    }
}
