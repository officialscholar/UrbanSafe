//! UrbanSafe 桌面端：Tauri 壳层 + IPC 命令
//!
//! 命令命名约定：
//!   * 底座级：bootstrap / dashboard_stats / db_path
//!   * 工具级：`<tool>_<action>`，如 basic_data / org_save / org_delete
//! 前端在 src/core/api.ts 一一对应，新增工具时只在两端各加一组即可。
//!
//! 单可执行文件结构：本文件即整个后端，数据逻辑全部在 crates/urbsafe-core。
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

use std::path::PathBuf;
use std::process::Command;
use std::sync::Mutex;

use serde::Serialize;
use tauri::Manager;
use urbsafe_core::org::{self as org_mod, DeleteReport, Dept, DeptInput, OrgStructure, Post, PostInput};
use urbsafe_core::models::{
    BasicData, Crew, CrewInput, DashboardStats, HazardLedgerRow, HazardReviewInput, Inspection,
    InspectionBootstrap, InspectionInput, Location, LocationInput, LogHazardPromoteInput, Org,
    OrgInput, Penalty, PenaltyAccount, PenaltyAccountInput, PenaltyBootstrap, PenaltyConfig,
    PenaltyInput, Person, PersonInput, Project, ProjectInput, ProjectUsage, SafetyLog,
    SafetyLogInput, SeedDefaults, Signature, SignatureInput, ToolManifest,
};
use urbsafe_core::hazardwork::{
    HazardWorkBootstrap, HazardWorkDef, HazardWorkDefInput, HazardWorkEntry, HazardWorkInput,
    Verdict,
};
use urbsafe_core::pack::{self, ImportReport};
use urbsafe_core::{
    backup, basic, defaults, hazardwork, inspect, inspectdoc, inspectpdf, ledger, logpdf, media,
    penalty, penaltydoc, penaltypdf, repo, xlsx, Connection,
};

mod cli;

/// 被拖出宿主的工具窗口：`(窗口 label, 工具 id)`。
///
/// 只存在内存里，不落库：窗口本来就活不过重启，落库反而会留下一堆「幽灵窗口」。
/// 关窗（用户点交通灯）与主窗口一起退出时都从这里摘掉，宿主据此把工具收回导航。
static TOOL_WINDOWS: Mutex<Vec<(String, String)>> = Mutex::new(Vec::new());

struct AppState {
    conn: Mutex<Connection>,
    db_path: PathBuf,
    /// 启动自愈提示，只在第一次 bootstrap 时给前端
    notice: std::sync::Mutex<Option<String>>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct Bootstrap {
    project: Project,
    tools: Vec<ToolManifest>,
    runtime: String,
    /// 启动时的自愈提示（库损坏后已从备份恢复之类），没发生事就是 null
    notice: Option<String>,
}

/// 数据备份页要的信息：库大小、照片占用、备份清单
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct BackupInfo {
    db_path: String,
    /// 备份目录（默认「文档\UrbanSafe备份」，与程序、与库分开）
    backups_dir: String,
    db_bytes: u64,
    photo_bytes: u64,
    photo_count: usize,
    /// 备份共享照片仓库（backups\_media）的占用与张数
    media_bytes: u64,
    media_count: usize,
    backups: Vec<backup::BackupEntry>,
}

/// 工具注册表（后端侧）：声明有哪些工具、属于哪个分组、是否已接入。
/// 新增工具 = 这里加一条 + crates 里加业务表 + 前端 registry 加一行。
///
/// 真正的清单在 `urbsafe_core::api::tool_manifests()`，界面与 CLI 读同一份，
/// 不要在两边各写一套（会漂移）。
fn tool_manifests() -> Vec<ToolManifest> {
    urbsafe_core::api::tool_manifests()
}

#[tauri::command(async)]
fn bootstrap(state: tauri::State<'_, AppState>) -> Result<Bootstrap, String> {
    let conn = state.conn.lock().map_err(|e| e.to_string())?;
    let project = repo::current_project(&conn).map_err(|e| e.to_string())?;
    let notice = state
        .notice
        .lock()
        .map_err(|e| e.to_string())?
        .take();
    Ok(Bootstrap {
        project,
        tools: tool_manifests(),
        // 版本号也放这儿：装的是哪个版本，侧栏底部一眼能看到（升级后能对上）
        runtime: format!("Tauri · SQLite 本地库 · v{}", env!("CARGO_PKG_VERSION")),
        notice,
    })
}

#[tauri::command(async)]
fn dashboard_stats(state: tauri::State<'_, AppState>) -> Result<DashboardStats, String> {
    let conn = state.conn.lock().map_err(|e| e.to_string())?;
    let project = repo::current_project(&conn).map_err(|e| e.to_string())?;
    repo::dashboard(&conn, &project.id).map_err(|e| e.to_string())
}

/* ============================ 安全日志 ============================ */

#[tauri::command(async)]
fn safety_log_list(
    state: tauri::State<'_, AppState>,
    from: Option<String>,
    to: Option<String>,
) -> Result<Vec<SafetyLog>, String> {
    let conn = state.conn.lock().map_err(|e| e.to_string())?;
    let project = repo::current_project(&conn).map_err(|e| e.to_string())?;
    repo::list_logs(&conn, &project.id, from.as_deref(), to.as_deref())
        .map_err(|e| e.to_string())
}

#[tauri::command(async)]
fn safety_log_save(
    state: tauri::State<'_, AppState>,
    input: SafetyLogInput,
) -> Result<SafetyLog, String> {
    let conn = state.conn.lock().map_err(|e| e.to_string())?;
    repo::save_log(&conn, &input).map_err(|e| e.to_string())
}

#[tauri::command(async)]
fn safety_log_delete(state: tauri::State<'_, AppState>, id: String) -> Result<(), String> {
    let conn = state.conn.lock().map_err(|e| e.to_string())?;
    repo::delete_log(&conn, &id).map_err(|e| e.to_string())
}

/// 导出 PDF：scope = day（单日）/ month（整月：封面 + 当月每日日志页）
/// key 为日期 2026-12-10 或月份 2026-12
///
/// 只把「读库」包在锁里，PDF 生成放在锁外：整月导出要 2 秒多，
/// 一直攥着连接会让同时进来的其他命令（总览统计等）排队干等。
#[tauri::command(async)]
fn safety_log_export(
    state: tauri::State<'_, AppState>,
    scope: String,
    key: String,
) -> Result<String, String> {
    let month = if key.len() >= 7 { key[..7].to_string() } else { key.clone() };
    let (from, to) = match scope.as_str() {
        "day" => (key.clone(), key.clone()),
        _ => (format!("{month}-01"), format!("{month}-31")),
    };
    let (project, logs, signatures) = {
        let conn = state.conn.lock().map_err(|e| e.to_string())?;
        let project = repo::current_project(&conn).map_err(|e| e.to_string())?;
        let logs = repo::list_logs(&conn, &project.id, Some(&from), Some(&to))
            .map_err(|e| e.to_string())?;
        // 签名按姓名随日志打印：这里一次性取全工程的签名，logpdf 内部按 signer 匹配
        let signatures = repo::list_signatures(&conn, &project.id).map_err(|e| e.to_string())?;
        (project, logs, signatures)
    };
    let out_dir = pack::export_dir(&state.db_path, "安全日志");
    let path = logpdf::export(&project, &logs, &scope, &key, &signatures, &out_dir)?;
    // exports_dir 会 canonicalize，Windows 下带 \\?\ 前缀；界面里和 explorer /select 都不喜欢它
    let shown = path.to_string_lossy().to_string();
    let shown = shown.strip_prefix(r"\\?\").unwrap_or(&shown).to_string();
    Ok(shown)
}

#[tauri::command(async)]
fn signature_list(state: tauri::State<'_, AppState>) -> Result<Vec<Signature>, String> {
    let conn = state.conn.lock().map_err(|e| e.to_string())?;
    let project = repo::current_project(&conn).map_err(|e| e.to_string())?;
    repo::list_signatures(&conn, &project.id).map_err(|e| e.to_string())
}

#[tauri::command(async)]
fn signature_save(
    state: tauri::State<'_, AppState>,
    input: SignatureInput,
) -> Result<Signature, String> {
    let conn = state.conn.lock().map_err(|e| e.to_string())?;
    repo::save_signature(&conn, &input).map_err(|e| e.to_string())
}

#[tauri::command(async)]
fn signature_delete(
    state: tauri::State<'_, AppState>,
    name: String,
) -> Result<(), String> {
    let conn = state.conn.lock().map_err(|e| e.to_string())?;
    let project = repo::current_project(&conn).map_err(|e| e.to_string())?;
    repo::delete_signature(&conn, &project.id, &name).map_err(|e| e.to_string())
}

/// 在资源管理器里定位到导出的文件（导出后一点就能看到成品）
#[tauri::command(async)]
fn reveal_file(path: String) -> Result<(), String> {
    Command::new("explorer.exe")
        .arg(format!("/select,{path}"))
        .spawn()
        .map_err(|e| format!("打开资源管理器失败：{e}"))?;
    Ok(())
}

/// 用系统默认浏览器打开外链（插件「资料清单」的编制依据）
#[tauri::command(async)]
fn open_url(url: String) -> Result<(), String> {
    urbsafe_core::api::open_url(&url)
}

/* ---------------- 工具独立窗口（在导航里把某个工具拖出宿主） ---------------- */

/// 工具 id → 窗口 label：只留 ASCII 字母数字，再拼一段 FNV 散列。
/// 满足 Tauri 对 label 的字符要求，同一个工具每次算出来都一样——
/// 所以「再拖一次」等于叫到前面，不会开出第二份。
fn tool_window_label(tool: &str) -> String {
    let mut hash: u64 = 0xcbf2_9ce4_8422_2325;
    for b in tool.as_bytes() {
        hash ^= *b as u64;
        hash = hash.wrapping_mul(0x0000_0100_0000_01b3);
    }
    let slug: String = tool
        .chars()
        .filter(|c| c.is_ascii_alphanumeric())
        .take(12)
        .collect();
    let slug = if slug.is_empty() {
        "tool".to_string()
    } else {
        slug.to_ascii_lowercase()
    };
    format!("tool-{slug}-{:08x}", hash as u32)
}

/// 工具 id 塞进 URL 的 query：只转义不安全字节（工具 id 形如 `plugin:kb-docs`，冒号留着能用）
fn url_escape(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
    for b in s.bytes() {
        match b {
            b'A'..=b'Z' | b'a'..=b'z' | b'0'..=b'9' | b'-' | b'_' | b'.' | b':' | b'/' => {
                out.push(b as char)
            }
            _ => out.push_str(&format!("%{b:02X}")),
        }
    }
    out
}

/// 把独立窗口摆到指针落点上：落点用**指针在宿主窗口里的 CSS 坐标**，
/// 再用「宿主窗口物理内宽 / 页面 CSS 宽」换算成物理像素——
/// DPI 缩放、最大化、多显示器都不用手工参与计算，和 Windows 自己的坐标空间一致。
fn place_at_pointer(
    app: &tauri::AppHandle,
    win: &tauri::WebviewWindow,
    cx: f64,
    cy: f64,
    inner_w: f64,
) -> Result<(), String> {
    let host = app.get_webview_window("main").ok_or("主窗口不见了")?;
    let hp = host.outer_position().map_err(|e| e.to_string())?;
    let hs = host.inner_size().map_err(|e| e.to_string())?;
    let scale = if inner_w > 0.0 { hs.width as f64 / inner_w } else { 1.0 };
    // 指针压在窗口「左上角偏内一点」：看起来像捏着那张卡片放到这里
    let x = hp.x as f64 + cx * scale - 18.0 * scale;
    let y = hp.y as f64 + cy * scale - 14.0 * scale;
    win.set_position(tauri::PhysicalPosition::new(x.round() as i32, y.round() as i32))
        .map_err(|e| e.to_string())?;
    settle_on_screen(app, win);
    Ok(())
}

/// 独立窗口该摆在哪
enum Place {
    /// 宿主默认位置（居中交给系统）
    Center,
    /// 指针在宿主页面里的 CSS 坐标 + 页面 CSS 宽（换算物理像素用）
    Pointer { cx: f64, cy: f64, inner_w: f64 },
    /// 屏幕上的物理像素坐标（自由拖拽用：光标在哪松手，就在哪开）
    Physical { x: f64, y: f64 },
}

/// 找与这块矩形**重叠最多**的显示器（不能只看中心点：窗口比显示器窄一点时，
/// 中心点会跑到隔壁屏上，窗口就被甩到另一块屏的边缘去了）。
fn best_monitor(
    app: &tauri::AppHandle,
    left: f64,
    top: f64,
    w: f64,
    h: f64,
) -> Option<tauri::Monitor> {
    let mons = app.available_monitors().ok()?;
    let mut best: Option<(f64, tauri::Monitor)> = None;
    for m in mons {
        let p = m.position();
        let s = m.size();
        let ix = (left + w).min((p.x + s.width as i32) as f64) - left.max(p.x as f64);
        let iy = (top + h).min((p.y + s.height as i32) as f64) - top.max(p.y as f64);
        let area = if ix > 0.0 && iy > 0.0 { ix * iy } else { 0.0 };
        if area > 0.0 && best.as_ref().map(|(a, _)| area > *a).unwrap_or(true) {
            best = Some((area, m));
        }
    }
    best.map(|(_, m)| m)
}

/// 把 (x, y) 按「窗口大概这么大」先夹进它所在屏：窗口还没真正生成时只能估尺寸，
/// 所以它只是为了让窗口别先在屏幕外闪一下，精确纠正交给下面的 settle_on_screen。
fn pre_clamp(app: &tauri::AppHandle, x: f64, y: f64, w: f64, h: f64) -> (i32, i32) {
    let Some(mon) = best_monitor(app, x, y, w, h) else {
        return (x.round() as i32, y.round() as i32);
    };
    let mp = mon.position();
    let ms = mon.size();
    let min_x = mp.x as f64 + 8.0;
    let min_y = mp.y as f64 + 8.0;
    let max_x = (mp.x as f64 + ms.width as f64 - w - 8.0).max(min_x);
    let max_y = (mp.y as f64 + ms.height as f64 - h - 8.0).max(min_y);
    (
        x.clamp(min_x, max_x).round() as i32,
        y.clamp(min_y, max_y).round() as i32,
    )
}

/// 摆完之后量一次**真实外框**，探出屏幕就拉回来。
/// 为什么不照「预估尺寸」直接算：窗口还没显示时外框尺寸未必已是最终值（缩放、DPI 都还没落地），
/// 拿它去夹会算错，于是窗口贴着屏幕边被切掉一截。先摆、再量、再挪一格，永远是准的。
fn settle_on_screen(app: &tauri::AppHandle, win: &tauri::WebviewWindow) {
    let (Ok(pos), Ok(size)) = (win.outer_position(), win.outer_size()) else {
        return;
    };
    let left = pos.x as f64;
    let top = pos.y as f64;
    let w = size.width as f64;
    let h = size.height as f64;
    let Some(mon) = best_monitor(app, left, top, w, h) else {
        return;
    };
    let mp = mon.position();
    let ms = mon.size();
    let min_x = mp.x as f64 + 8.0;
    let min_y = mp.y as f64 + 8.0;
    let max_x = (mp.x as f64 + ms.width as f64 - w - 8.0).max(min_x);
    let max_y = (mp.y as f64 + ms.height as f64 - h - 8.0).max(min_y);
    let nx = left.clamp(min_x, max_x);
    let ny = top.clamp(min_y, max_y);
    if (nx - left).abs() > 0.5 || (ny - top).abs() > 0.5 {
        let _ = win.set_position(tauri::PhysicalPosition::new(
            nx.round() as i32,
            ny.round() as i32,
        ));
    }
}

/// 按物理像素摆窗口（自由拖拽的落点就是光标的物理坐标）。
/// 先按「这扇窗大概多大」夹一次（用的是它自己的缩放比），再量真实外框纠正。
fn place_at_physical(app: &tauri::AppHandle, win: &tauri::WebviewWindow, x: f64, y: f64) -> Result<(), String> {
    let s = win.scale_factor().unwrap_or(1.0);
    let (px, py) = pre_clamp(app, x, y, 1134.0 * s, 814.0 * s);
    win.set_position(tauri::PhysicalPosition::new(px, py))
        .map_err(|e| e.to_string())?;
    settle_on_screen(app, win);
    Ok(())
}

/// 开独立窗口的统一实现：`place` 决定摆在哪。
fn tool_window_create(
    app: &tauri::AppHandle,
    tool: &str,
    title: &str,
    place: Place,
) -> Result<String, String> {
    let label = tool_window_label(tool);
    if let Some(win) = app.get_webview_window(&label) {
        // 先把位置摆好、再让它出现：已开着的窗口若是「先在原处 show 一下再挪走」，
        // 屏幕上就会闪过一个旧位置。
        match place {
            Place::Center => {}
            Place::Pointer { cx, cy, inner_w } => {
                let _ = place_at_pointer(app, &win, cx, cy, inner_w);
            }
            Place::Physical { x, y } => {
                let _ = place_at_physical(app, &win, x, y);
            }
        }
        let _ = win.unminimize();
        let _ = win.show();
        let _ = win.set_focus();
        return Ok(label);
    }
    // 同一个前端 bundle，只多一个 `?detach=<工具 id>`：独立窗口里只画这一个工具，
    // 数据、插件、导出全部走同一套底座命令，功能不打折。
    let url = format!("index.html?detach={}", url_escape(tool));
    let win = tauri::WebviewWindowBuilder::new(app, label.clone(), tauri::WebviewUrl::App(url.into()))
        .title(title)
        // 与主窗口同一套壳：无系统边框，交通灯由界面自己画（见 capabilities\tool-windows.json）
        .decorations(false)
        .shadow(true)
        .inner_size(1120.0, 800.0)
        .min_inner_size(760.0, 520.0)
        .disable_drag_drop_handler()
        // **先建好、藏起来**：窗口默认位置由系统给，若先可见再摆位，
        // 屏幕上会先在宿主旁边闪一下，然后才跳到落点。
        .visible(false)
        .build()
        .map_err(|e| format!("打开独立窗口失败：{e}"))?;
    match place {
        Place::Center => {}
        Place::Pointer { cx, cy, inner_w } => {
            if let Err(e) = place_at_pointer(app, &win, cx, cy, inner_w) {
                eprintln!("独立窗口按落点定位失败，留在默认位置：{e}");
            }
        }
        Place::Physical { x, y } => {
            if let Err(e) = place_at_physical(app, &win, x, y) {
                eprintln!("独立窗口按落点定位失败，留在默认位置：{e}");
            }
        }
    }
    let _ = win.show();
    let _ = win.set_focus();
    if let Ok(mut list) = TOOL_WINDOWS.lock() {
        list.retain(|(l, _)| l != &label);
        list.push((label.clone(), tool.to_string()));
    }
    Ok(label)
}

/// 拖出宿主：给这个工具开一个独立窗口；已开着就只叫到前面，绝不开第二份。
#[tauri::command(async)]
fn tool_window_open(app: tauri::AppHandle, tool: String, title: String) -> Result<String, String> {
    tool_window_create(&app, &tool, &title, Place::Center)
}

/// 同上，但把窗口开在「松手的地方」：x / y 是指针在宿主窗口里的 CSS 坐标，
/// inner_w 是宿主窗口的页面 CSS 宽度（换算物理像素用）。
#[tauri::command(async)]
fn tool_window_open_at(
    app: tauri::AppHandle,
    tool: String,
    title: String,
    x: f64,
    y: f64,
    inner_w: f64,
) -> Result<String, String> {
    tool_window_create(&app, &tool, &title, Place::Pointer { cx: x, cy: y, inner_w })
}

/* ---------------- 自由拖拽：跟着光标走的小卡片 + 松手就地开窗 ---------------- */

/// 跟着光标飞的那张小卡片：一个 240×46 的透明、置顶、不抢焦点、点了能穿透的窗口。
/// 它必须在宿主窗口之外也能显示——DOM 里的卡片会被窗口边界裁掉，所以只能另开一扇小窗。
const GHOST_LABEL: &str = "drag-ghost";

fn cursor_physical() -> Option<(i32, i32)> {
    use windows_sys::Win32::Foundation::POINT;
    use windows_sys::Win32::UI::WindowsAndMessaging::GetCursorPos;
    let mut p = POINT { x: 0, y: 0 };
    if unsafe { GetCursorPos(&mut p) } != 0 {
        Some((p.x, p.y))
    } else {
        None
    }
}

/// 左键还按着吗（拖到窗口外面以后收不到 pointerup，只能问系统）
fn lbutton_down() -> bool {
    use windows_sys::Win32::UI::Input::KeyboardAndMouse::{GetAsyncKeyState, VK_LBUTTON};
    unsafe { (GetAsyncKeyState(VK_LBUTTON as i32) as u16 & 0x8000) != 0 }
}

/// 拖动开始时取一次窗口句柄，之后每帧直接用 SetWindowPos 搬。
fn window_handle(win: &tauri::WebviewWindow) -> Option<isize> {
    win.hwnd().ok().map(|h| h.0 as isize)
}

/// **直接**把窗口搬到 (x, y)，绕开事件循环。
/// 跟随卡片 8ms 一帧，若每帧都排进主线程消息队列等它转一圈，手上就会觉得「黏、拖尾」；
/// 而 SetWindowPos 是就地生效的。尺寸不动、层级不动、不抢焦点。
fn move_window_now(hwnd: isize, x: i32, y: i32) {
    use windows_sys::Win32::UI::WindowsAndMessaging::{
        SetWindowPos, SWP_NOACTIVATE, SWP_NOSENDCHANGING, SWP_NOSIZE, SWP_NOZORDER,
    };
    unsafe {
        SetWindowPos(
            hwnd as *mut core::ffi::c_void,
            std::ptr::null_mut(),
            x,
            y,
            0,
            0,
            SWP_NOSIZE | SWP_NOZORDER | SWP_NOACTIVATE | SWP_NOSENDCHANGING,
        );
    }
}

/// 拖动期间把系统计时精度提到 1ms：Windows 默认 ~15.6ms 的计时粒度会把 `sleep(8)`
/// 变成 15~16ms 一跳，拖起来就是一格一格地往前挪。
struct TimerPrecision;

impl TimerPrecision {
    fn begin() -> Self {
        use windows_sys::Win32::Media::timeBeginPeriod;
        unsafe {
            timeBeginPeriod(1);
        }
        TimerPrecision
    }
}

impl Drop for TimerPrecision {
    fn drop(&mut self) {
        use windows_sys::Win32::Media::timeEndPeriod;
        unsafe {
            timeEndPeriod(1);
        }
    }
}

/// 把跟随卡片挪到 (x, y)：有句柄就走 SetWindowPos，没有（理论上不会）才退回 Tauri 的 set_position。
fn ghost_place(gh: Option<isize>, win: &tauri::WebviewWindow, x: i32, y: i32) {
    match gh {
        Some(h) => move_window_now(h, x, y),
        None => {
            let _ = win.set_position(tauri::PhysicalPosition::new(x, y));
        }
    }
}

fn drag_ghost_window(
    app: &tauri::AppHandle,
    name: &str,
    icon: &str,
    visible: bool,
) -> Result<tauri::WebviewWindow, String> {
    if let Some(w) = app.get_webview_window(GHOST_LABEL) {
        return Ok(w);
    }
    let url = format!(
        "index.html?ghost=1&name={}&icon={}",
        url_escape(name),
        url_escape(icon)
    );
    tauri::WebviewWindowBuilder::new(app, GHOST_LABEL, tauri::WebviewUrl::App(url.into()))
        .title("UrbanSafe · 拖动中")
        .decorations(false)
        .transparent(true)
        .shadow(false)
        .always_on_top(true)
        .skip_taskbar(true)
        .focused(false)
        .resizable(false)
        .visible(visible)
        .inner_size(240.0, 46.0)
        .build()
        .map_err(|e| format!("打开跟随卡片失败：{e}"))
}

/// 启动后（等主窗口安顿好）先把跟随卡片悄悄建好、藏起来。
/// 这样第一次拖出去时卡片是**立刻**出现的——现建一扇 WebView2 小窗要三四百毫秒，
/// 那点空白正好落在「手已经拖出侧栏」的瞬间，会被当成没反应。
fn ghost_prewarm(app: tauri::AppHandle) {
    std::thread::spawn(move || {
        std::thread::sleep(std::time::Duration::from_millis(1600));
        if app.get_webview_window(GHOST_LABEL).is_some() {
            return;
        }
        match drag_ghost_window(&app, "工具", "▦", false) {
            Ok(w) => {
                let _ = w.set_ignore_cursor_events(true);
                let _ = w.hide();
            }
            Err(e) => eprintln!("跟随卡片预热失败（不影响拖拽位置是否准确）：{e}"),
        }
    });
}

/// 自由拖拽：光标在哪儿都能拖，松手就地开窗。
///   · 为什么要回 Rust：指针一离开宿主窗口，网页就再收不到 pointermove / pointerup，
///     DOM 里的卡片也会被窗口边界裁掉——所以由宿主线程按系统光标位置搬一张小卡，
///     松手位置直接取系统坐标（物理像素），按显示器 DPI 夹进工作区。
///   · 松手在侧栏那一带 = 放回原处（不开窗、不改导航）。
#[tauri::command(async)]
fn tool_drag_start(
    app: tauri::AppHandle,
    tool: String,
    title: String,
    name: String,
    icon: String,
    sidebar_right: f64,
    inner_w: f64,
) -> Result<(), String> {
    let host = app.get_webview_window("main").ok_or("主窗口不见了")?;
    let hs = host.inner_size().map_err(|e| e.to_string())?;
    let hc = host.inner_position().map_err(|e| e.to_string())?;
    let scale = if inner_w > 0.0 { hs.width as f64 / inner_w } else { 1.0 };
    let ghost = drag_ghost_window(&app, &name, &icon, false)?;
    let _ = ghost.set_ignore_cursor_events(true);
    // 卡片内容换成这次拖的工具（预热时用的是占位文案）
    let payload = serde_json::json!({ "name": name, "icon": icon }).to_string();
    let _ = ghost.eval(&format!("window.__ghostSet && window.__ghostSet({payload});"));
    let gh = window_handle(&ghost);
    if let Some((x, y)) = cursor_physical() {
        ghost_place(gh, &ghost, x - (18.0 * scale).round() as i32, y - (14.0 * scale).round() as i32);
    }
    let _ = ghost.show();
    let scale_thread = scale;
    let sidebar_px = sidebar_right * scale;
    std::thread::spawn(move || {
        // 拖动表现出问题时把 URBSAFE_DRAG_TRACE 置 1 起程序，就能在临时目录看到逐帧记录
        let trace = std::env::var("URBSAFE_DRAG_TRACE").is_ok();
        let trace_path = std::env::temp_dir().join("urbsafe-drag-trace.txt");
        let mut log = String::new();
        let mut n = 0u32;
        let off_x = (18.0 * scale_thread).round() as i32;
        let off_y = (14.0 * scale_thread).round() as i32;
        let _precise = TimerPrecision::begin();
        // 先贴到光标上，避免卡片先在窗口里闪一下
        if let Some((x, y)) = cursor_physical() {
            ghost_place(gh, &ghost, x - off_x, y - off_y);
        }
        if trace {
            log.push_str(&format!(
                "start scale={scale_thread} sidebar_px={sidebar_px} host={hc:?} hs={hs:?} shown={} hwnd={gh:?}\n",
                ghost.is_visible().unwrap_or(false)
            ));
        }
        let mut last = None;
        loop {
            let down = lbutton_down();
            n += 1;
            if trace && n <= 12 {
                log.push_str(&format!("poll#{n} down={down} cursor={:?}\n", cursor_physical()));
            }
            if !down {
                break;
            }
            if let Some((x, y)) = cursor_physical() {
                if last != Some((x, y)) {
                    last = Some((x, y));
                    ghost_place(gh, &ghost, x - off_x, y - off_y);
                }
            }
            std::thread::sleep(std::time::Duration::from_millis(8));
        }
        let end = cursor_physical().unwrap_or((hc.x + 40, hc.y + 40));
        if trace {
            log.push_str(&format!("end polls={n} end={end:?}\n"));
            let _ = std::fs::write(&trace_path, log);
        }
        // 卡片收回藏起来（不销毁：下次拖出去才能立刻出现）
        let _ = ghost.hide();
        // 松手在侧栏那一带 → 放回原处
        let in_sidebar = end.0 >= hc.x
            && end.0 <= hc.x + sidebar_px.round() as i32
            && end.1 >= hc.y
            && end.1 <= hc.y + hs.height as i32;
        use tauri::Emitter;
        if in_sidebar {
            let _ = app.emit_to(
                "main",
                "tool-drag-done",
                serde_json::json!({ "tool": tool.as_str(), "name": name.as_str(), "label": serde_json::Value::Null, "cancelled": true }),
            );
            return;
        }
        match tool_window_create(
            &app,
            &tool,
            &title,
            Place::Physical {
                x: end.0 as f64 - 18.0 * scale_thread,
                y: end.1 as f64 - 14.0 * scale_thread,
            },
        ) {
            Ok(label) => {
                let _ = app.emit_to(
                    "main",
                    "tool-drag-done",
                    serde_json::json!({ "tool": tool.as_str(), "name": name.as_str(), "label": label, "cancelled": false }),
                );
            }
            Err(e) => {
                let _ = app.emit_to(
                    "main",
                    "tool-drag-done",
                    serde_json::json!({ "tool": tool.as_str(), "name": name.as_str(), "label": serde_json::Value::Null, "error": e }),
                );
            }
        }
    });
    Ok(())
}

/// 现在有哪些工具在独立窗口里（宿主启动时对齐一次，之后靠 tool-window-closed 事件）
#[tauri::command(async)]
fn tool_window_list() -> Result<serde_json::Value, String> {
    let list = TOOL_WINDOWS.lock().map_err(|e| e.to_string())?;
    let items: Vec<serde_json::Value> = list
        .iter()
        .map(|(label, tool)| serde_json::json!({ "label": label, "tool": tool }))
        .collect();
    Ok(serde_json::json!(items))
}

/// 把独立窗口收回去（界面上的「收回宿主」用它；点交通灯关闭走同一条 Destroyed 广播）
#[tauri::command(async)]
fn tool_window_close(app: tauri::AppHandle, tool: String) -> Result<(), String> {
    let label = tool_window_label(&tool);
    if let Some(win) = app.get_webview_window(&label) {
        win.close().map_err(|e| e.to_string())?;
    }
    Ok(())
}

/// 软件更新：查最新发布 / 下载更新包。走命令分发层，CLI 也能核对。
#[tauri::command(async)]
fn app_version() -> Result<String, String> {
    Ok(urbsafe_core::api::app_version().to_string())
}

#[tauri::command(async)]
fn update_check() -> Result<serde_json::Value, String> {
    urbsafe_core::api::update_check()
}

#[tauri::command(async)]
fn update_download(
    window: tauri::Window,
    state: tauri::State<'_, AppState>,
    url: String,
    name: String,
) -> Result<serde_json::Value, String> {
    // 每读 64 KB 发一次进度：界面据此画进度条，不额外开轮询
    urbsafe_core::api::update_download_with(&state.db_path, &url, &name, |done, total| {
        use tauri::Emitter;
        let _ = window.emit(
            "update-progress",
            serde_json::json!({ "done": done, "total": total }),
        );
    })
}

/// 把下载好的更新包解压覆盖到程序目录（跳过 data\，旧 exe 留 .old-* 备份）
#[tauri::command(async)]
fn update_apply(
    state: tauri::State<'_, AppState>,
    name: String,
) -> Result<serde_json::Value, String> {
    urbsafe_core::api::update_apply(&state.db_path, &name)
}

/// 重启程序：exe 已被换掉，重启即进入新版本
#[tauri::command]
fn update_restart(app: tauri::AppHandle) {
    app.restart();
}

/// 数据文件位置，供「打开数据目录」「备份」使用
#[tauri::command(async)]
fn db_path(state: tauri::State<'_, AppState>) -> Result<String, String> {
    Ok(state.db_path.to_string_lossy().to_string())
}

/// 数据库最近改动时间（毫秒）：界面靠它发现「库被 CLI / agent 改过」
#[tauri::command(async)]
fn db_stamp(state: tauri::State<'_, AppState>) -> Result<i64, String> {
    Ok(urbsafe_core::api::db_stamp(&state.db_path))
}

/// SQLite 的 `PRAGMA data_version`：**只有别的连接写过库时才会变**，
/// 本进程自己的写入不改变它。用它判断「CLI / agent 改过库」比文件时间戳准，
/// 也不会被自己的保存误触发、把当前页重挂掉（之前靠时间戳 + 12 秒宽限兜着）。
#[tauri::command(async)]
fn db_version(state: tauri::State<'_, AppState>) -> Result<i64, String> {
    let conn = state.conn.lock().map_err(|e| e.to_string())?;
    conn.query_row("PRAGMA data_version", [], |r| r.get(0))
        .map_err(|e| e.to_string())
}

/// 插件与插件存储：这几条直接走命令分发层，界面与 CLI 同一套实现
fn run_api(
    state: &tauri::State<'_, AppState>,
    name: &str,
    args: serde_json::Value,
) -> Result<serde_json::Value, String> {
    let conn = state.conn.lock().map_err(|e| e.to_string())?;
    let ctx = urbsafe_core::api::Ctx {
        conn: &conn,
        db_path: &state.db_path,
        headless: false,
    };
    urbsafe_core::api::dispatch(&ctx, name, &args)
}

#[tauri::command(async)]
fn plugin_list(state: tauri::State<'_, AppState>) -> Result<serde_json::Value, String> {
    run_api(&state, "plugin_list", serde_json::json!({}))
}

#[tauri::command(async)]
fn plugin_data_get(
    state: tauri::State<'_, AppState>,
    plugin: String,
    key: String,
) -> Result<serde_json::Value, String> {
    run_api(&state, "plugin_data_get", serde_json::json!({ "plugin": plugin, "key": key }))
}

#[tauri::command(async)]
fn plugin_data_set(
    state: tauri::State<'_, AppState>,
    plugin: String,
    key: String,
    value: String,
) -> Result<serde_json::Value, String> {
    run_api(
        &state,
        "plugin_data_set",
        serde_json::json!({ "plugin": plugin, "key": key, "value": value }),
    )
}

#[tauri::command(async)]
fn plugin_data_list(
    state: tauri::State<'_, AppState>,
    plugin: String,
) -> Result<serde_json::Value, String> {
    run_api(&state, "plugin_data_list", serde_json::json!({ "plugin": plugin }))
}

#[tauri::command(async)]
fn plugin_data_delete(
    state: tauri::State<'_, AppState>,
    plugin: String,
    key: String,
) -> Result<serde_json::Value, String> {
    run_api(&state, "plugin_data_delete", serde_json::json!({ "plugin": plugin, "key": key }))
}

/// 打开导出目录（界面上的「导出文件夹」按钮）：目录不存在就先建出来
#[tauri::command(async)]
fn open_exports_dir(state: tauri::State<'_, AppState>) -> Result<String, String> {
    /* 去抖（同一目录 1.5 秒只开一次）在 core 里，和 headless 共用一套 */
    urbsafe_core::api::open_exports_dir(&state.db_path, false)
}

/* ============================ 知识库（只读） ============================ */

/// 扫一遍 program 目录 `knowledge\`（或 `data\knowledge\`）里的 markdown。
/// 只读文本，不落盘、不改库；插件 `kb-docs` 拿它渲染「知识合集」。
#[tauri::command(async)]
fn kb_scan(state: tauri::State<'_, AppState>) -> Result<serde_json::Value, String> {
    run_api(&state, "kb_scan", serde_json::json!({}))
}

/// 打开知识库文件夹（「知识合集」里的「打开文件夹」按钮）：目录不存在就先建
#[tauri::command(async)]
fn open_kb_dir(state: tauri::State<'_, AppState>) -> Result<String, String> {
    urbsafe_core::api::open_kb_dir(&state.db_path, false)
}

/// 知识库文件夹改名（「知识合集」左栏里改分类名 = 真改磁盘文件夹名）
#[tauri::command(async)]
fn kb_rename_folder(
    state: tauri::State<'_, AppState>,
    from: String,
    to: String,
) -> Result<serde_json::Value, String> {
    run_api(
        &state,
        "kb_rename_folder",
        serde_json::json!({ "from": from, "to": to }),
    )
}

/* ============================ 资料模板（只列，不预览） ============================ */

/// 扫一遍程序目录 `资料模板\`：分类（子文件夹）与文件清单，文件类型不限。
#[tauri::command(async)]
fn tpl_scan(state: tauri::State<'_, AppState>) -> Result<serde_json::Value, String> {
    run_api(&state, "tpl_scan", serde_json::json!({}))
}

/// 打开资料模板根目录（不存在先建）
#[tauri::command(async)]
fn tpl_open_dir(state: tauri::State<'_, AppState>) -> Result<String, String> {
    run_api(&state, "tpl_open_dir", serde_json::json!({}))
        .and_then(|v| v.as_str().map(|s| s.to_string()).ok_or_else(|| "目录不可用".to_string()))
}

/// 在资源管理器里定位一个模板文件 / 打开一个分类文件夹
#[tauri::command(async)]
fn tpl_reveal(state: tauri::State<'_, AppState>, path: String) -> Result<String, String> {
    run_api(&state, "tpl_reveal", serde_json::json!({ "path": path }))
        .and_then(|v| v.as_str().map(|s| s.to_string()).ok_or_else(|| "路径不可用".to_string()))
}

/// 文件 / 文件夹改名（只改名字，不挪位置）
#[tauri::command(async)]
fn tpl_rename(
    state: tauri::State<'_, AppState>,
    from: String,
    to: String,
) -> Result<serde_json::Value, String> {
    run_api(
        &state,
        "tpl_rename",
        serde_json::json!({ "from": from, "to": to }),
    )
}

/// 删除 = 挪进 `_已删除\`，返回挪过去后的相对路径
#[tauri::command(async)]
fn tpl_delete(
    state: tauri::State<'_, AppState>,
    path: String,
    stamp: Option<String>,
) -> Result<serde_json::Value, String> {
    run_api(
        &state,
        "tpl_delete",
        serde_json::json!({ "path": path, "stamp": stamp.unwrap_or_default() }),
    )
}

/* ============================ 基础数据 ============================ */

#[tauri::command(async)]
fn basic_data(state: tauri::State<'_, AppState>) -> Result<BasicData, String> {
    let conn = state.conn.lock().map_err(|e| e.to_string())?;
    basic::current_basic(&conn).map_err(|e| e.to_string())
}

#[tauri::command(async)]
fn project_save(state: tauri::State<'_, AppState>, input: ProjectInput) -> Result<Project, String> {
    let conn = state.conn.lock().map_err(|e| e.to_string())?;
    let project = basic::save_project(&conn, &input).map_err(|e| e.to_string())?;
    // 新建的工程直接设为当前工程
    repo::set_current_project(&conn, &project.id).map_err(|e| e.to_string())?;
    Ok(project)
}

#[tauri::command(async)]
fn project_list(state: tauri::State<'_, AppState>) -> Result<Vec<Project>, String> {
    let conn = state.conn.lock().map_err(|e| e.to_string())?;
    repo::list_projects(&conn).map_err(|e| e.to_string())
}

#[tauri::command(async)]
fn project_select(state: tauri::State<'_, AppState>, id: String) -> Result<Project, String> {
    let conn = state.conn.lock().map_err(|e| e.to_string())?;
    basic::select_project(&conn, &id).map_err(|e| e.to_string())
}

#[tauri::command(async)]
fn project_archive(
    state: tauri::State<'_, AppState>,
    id: String,
    archived: bool,
) -> Result<Project, String> {
    let conn = state.conn.lock().map_err(|e| e.to_string())?;
    basic::archive_project(&conn, &id, archived).map_err(|e| e.to_string())
}

#[tauri::command(async)]
fn project_usage(state: tauri::State<'_, AppState>, id: String) -> Result<ProjectUsage, String> {
    let conn = state.conn.lock().map_err(|e| e.to_string())?;
    basic::project_usage(&conn, &id).map_err(|e| e.to_string())
}

#[tauri::command(async)]
fn project_delete(state: tauri::State<'_, AppState>, id: String) -> Result<(), String> {
    let conn = state.conn.lock().map_err(|e| e.to_string())?;
    basic::delete_project(&conn, &id).map_err(|e| e.to_string())
}

#[tauri::command(async)]
fn org_save(state: tauri::State<'_, AppState>, input: OrgInput) -> Result<Org, String> {
    let conn = state.conn.lock().map_err(|e| e.to_string())?;
    basic::save_org(&conn, &input).map_err(|e| e.to_string())
}

#[tauri::command(async)]
fn org_delete(state: tauri::State<'_, AppState>, id: String) -> Result<(), String> {
    let conn = state.conn.lock().map_err(|e| e.to_string())?;
    basic::delete_org(&conn, &id).map_err(|e| e.to_string())
}

#[tauri::command(async)]
fn org_structure(state: tauri::State<'_, AppState>, project_id: String) -> Result<OrgStructure, String> {
    let conn = state.conn.lock().map_err(|e| e.to_string())?;
    org_mod::structure(&conn, &project_id).map_err(|e| e.to_string())
}

#[tauri::command(async)]
fn org_dept_save(state: tauri::State<'_, AppState>, input: DeptInput) -> Result<Dept, String> {
    let conn = state.conn.lock().map_err(|e| e.to_string())?;
    org_mod::save_dept(&conn, &input).map_err(|e| e.to_string())
}

#[tauri::command(async)]
fn org_dept_delete(state: tauri::State<'_, AppState>, id: String) -> Result<DeleteReport, String> {
    let conn = state.conn.lock().map_err(|e| e.to_string())?;
    org_mod::delete_dept(&conn, &id).map_err(|e| e.to_string())
}

#[tauri::command(async)]
fn org_post_save(state: tauri::State<'_, AppState>, input: PostInput) -> Result<Post, String> {
    let conn = state.conn.lock().map_err(|e| e.to_string())?;
    org_mod::save_post(&conn, &input).map_err(|e| e.to_string())
}

#[tauri::command(async)]
fn org_post_delete(state: tauri::State<'_, AppState>, id: String) -> Result<DeleteReport, String> {
    let conn = state.conn.lock().map_err(|e| e.to_string())?;
    org_mod::delete_post(&conn, &id).map_err(|e| e.to_string())
}

#[tauri::command(async)]
fn person_save(state: tauri::State<'_, AppState>, input: PersonInput) -> Result<Person, String> {
    let conn = state.conn.lock().map_err(|e| e.to_string())?;
    basic::save_person(&conn, &input).map_err(|e| e.to_string())
}

#[tauri::command(async)]
fn person_delete(state: tauri::State<'_, AppState>, id: String) -> Result<(), String> {
    let conn = state.conn.lock().map_err(|e| e.to_string())?;
    basic::delete_person(&conn, &id).map_err(|e| e.to_string())
}

#[tauri::command(async)]
fn crew_save(state: tauri::State<'_, AppState>, input: CrewInput) -> Result<Crew, String> {
    let conn = state.conn.lock().map_err(|e| e.to_string())?;
    basic::save_crew(&conn, &input).map_err(|e| e.to_string())
}

#[tauri::command(async)]
fn crew_delete(state: tauri::State<'_, AppState>, id: String) -> Result<(), String> {
    let conn = state.conn.lock().map_err(|e| e.to_string())?;
    basic::delete_crew(&conn, &id).map_err(|e| e.to_string())
}

#[tauri::command(async)]
fn location_save(
    state: tauri::State<'_, AppState>,
    input: LocationInput,
) -> Result<Location, String> {
    let conn = state.conn.lock().map_err(|e| e.to_string())?;
    basic::save_location(&conn, &input).map_err(|e| e.to_string())
}

#[tauri::command(async)]
fn location_delete(state: tauri::State<'_, AppState>, id: String) -> Result<(), String> {
    let conn = state.conn.lock().map_err(|e| e.to_string())?;
    basic::delete_location(&conn, &id).map_err(|e| e.to_string())
}

/* ==================== 基础数据导入 / 导出（给 agent 用） ==================== */

/// 导出整库基础数据为 JSON 文本（前端可直接展示/复制）
#[tauri::command(async)]
fn basic_export(state: tauri::State<'_, AppState>) -> Result<String, String> {
    let conn = state.conn.lock().map_err(|e| e.to_string())?;
    pack::export_json(&conn).map_err(|e| e.to_string())
}

/// 导出到数据目录 exports\basic-<时间>.json，返回文件路径
#[tauri::command(async)]
fn basic_export_file(state: tauri::State<'_, AppState>) -> Result<String, String> {
    let conn = state.conn.lock().map_err(|e| e.to_string())?;
    let (path, _json) =
        cli::write_export(&conn, &state.db_path).map_err(|e| e.to_string())?;
    Ok(path.to_string_lossy().to_string())
}

/// 合并导入：按自然键 upsert，dryRun 只报计划不落库
#[tauri::command(async)]
fn basic_import(
    state: tauri::State<'_, AppState>,
    json: String,
    dry_run: bool,
) -> Result<ImportReport, String> {
    let conn = state.conn.lock().map_err(|e| e.to_string())?;
    pack::import_json(&conn, &json, dry_run).map_err(|e| e.to_string())
}

/// 从 Excel（.xlsx）导入人员 / 班组 / 参建单位：
/// 工作簿读成 pack 的结构，再走与 JSON 导入完全相同的 upsert + 试运行 + 报告
#[tauri::command(async)]
fn basic_import_xlsx(
    state: tauri::State<'_, AppState>,
    bytes: Vec<u8>,
    dry_run: bool,
) -> Result<ImportReport, String> {
    // 解析工作簿（CPU 活）先做完再拿锁，别让几百行 Excel 攥着连接
    let (orgs, persons, crews) = xlsx::parse(&bytes).map_err(|e| e.to_string())?;
    let conn = state.conn.lock().map_err(|e| e.to_string())?;
    let project = repo::current_project(&conn).map_err(|e| e.to_string())?;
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
    pack::import_json(&conn, &json, dry_run).map_err(|e| e.to_string())
}

/// 写出 Excel 导入模板（三张表 + 填写说明），返回文件路径
#[tauri::command(async)]
fn basic_import_template(state: tauri::State<'_, AppState>) -> Result<String, String> {
    let dir = pack::export_dir(&state.db_path, "基础数据");
    std::fs::create_dir_all(&dir).map_err(|e| format!("创建导出目录失败：{e}"))?;
    let path = dir.join("基础数据导入模板.xlsx");
    std::fs::write(&path, xlsx::template()).map_err(|e| format!("写模板失败：{e}"))?;
    let shown = path.to_string_lossy().to_string();
    Ok(shown.strip_prefix(r"\\?\").unwrap_or(&shown).to_string())
}

/// 把一段文本（CSV）落到 exports\<类别>\<文件名>：基础数据台账、项目通讯录用
/// Excel 打开中文 CSV 要 BOM，这里统一补 UTF-8 BOM + CRLF
#[tauri::command(async)]
fn save_text_export(
    state: tauri::State<'_, AppState>,
    category: String,
    file_name: String,
    content: String,
) -> Result<String, String> {
    let dir = pack::export_dir(&state.db_path, &category);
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
    let shown = path.to_string_lossy().to_string();
    Ok(shown.strip_prefix(r"\\?\").unwrap_or(&shown).to_string())
}

/// 写一份二进制导出（插件生成的真 .docx 等），内容是 base64
#[tauri::command(async)]
fn save_binary_export(
    state: tauri::State<'_, AppState>,
    category: String,
    file_name: String,
    base64: String,
) -> Result<String, String> {
    run_api(
        &state,
        "save_binary_export",
        serde_json::json!({ "category": category, "fileName": file_name, "base64": base64 }),
    )
    .map(|v| v.as_str().unwrap_or_default().to_string())
}

/// 把一份打印用 HTML 直接渲染成 PDF 落盘（Edge 无头打印，不弹打印窗口）
#[tauri::command(async)]
fn save_pdf_export(
    state: tauri::State<'_, AppState>,
    category: String,
    file_name: String,
    html: String,
) -> Result<String, String> {
    run_api(
        &state,
        "save_pdf_export",
        serde_json::json!({ "category": category, "fileName": file_name, "html": html }),
    )
    .map(|v| v.as_str().unwrap_or_default().to_string())
}

/// 读界面设置（tool_state 键值）
#[tauri::command(async)]
fn ui_state_get(
    state: tauri::State<'_, AppState>,
    tool_id: String,
    key: String,
) -> Result<String, String> {
    run_api(
        &state,
        "ui_state_get",
        serde_json::json!({ "toolId": tool_id, "key": key }),
    )
    .map(|v| v.as_str().unwrap_or_default().to_string())
}

/// 写界面设置（tool_state 键值）
#[tauri::command(async)]
fn ui_state_set(
    state: tauri::State<'_, AppState>,
    tool_id: String,
    key: String,
    value: String,
) -> Result<String, String> {
    run_api(
        &state,
        "ui_state_set",
        serde_json::json!({ "toolId": tool_id, "key": key, "value": value }),
    )
    .map(|v| v.as_str().unwrap_or_default().to_string())
}

/// 一张照片 / 签名换成 data URL（插件贴签名图用，避免插件自己拼自定义协议）
#[tauri::command(async)]
fn media_data_url(state: tauri::State<'_, AppState>, path: String) -> Result<String, String> {
    run_api(&state, "media_data_url", serde_json::json!({ "path": path }))
        .map(|v| v.as_str().unwrap_or_default().to_string())
}

/* ==================== 安全违约处罚单 ==================== */

/// 打开工具时一次取全：抬头 / Logo、收款账户、班组、项目经理、检查人员、下一个编号、历史单据
#[tauri::command(async)]
fn penalty_bootstrap(
    state: tauri::State<'_, AppState>,
    today: String,
) -> Result<PenaltyBootstrap, String> {
    let conn = state.conn.lock().map_err(|e| e.to_string())?;
    let project = repo::current_project(&conn).map_err(|e| e.to_string())?;
    penalty::bootstrap(&conn, &project.id, &today).map_err(|e| e.to_string())
}

#[tauri::command(async)]
fn penalty_save(
    state: tauri::State<'_, AppState>,
    input: PenaltyInput,
) -> Result<Penalty, String> {
    let conn = state.conn.lock().map_err(|e| e.to_string())?;
    penalty::save_penalty(&conn, &input).map_err(|e| e.to_string())
}

#[tauri::command(async)]
fn penalty_delete(state: tauri::State<'_, AppState>, id: String) -> Result<(), String> {
    let conn = state.conn.lock().map_err(|e| e.to_string())?;
    penalty::delete_penalty(&conn, &id).map_err(|e| e.to_string())
}

/// 导出一张单子：kind = word / pdf，返回文件路径
#[tauri::command(async)]
fn penalty_export(
    state: tauri::State<'_, AppState>,
    id: String,
    kind: String,
) -> Result<String, String> {
    let (item, config, sigs) = {
        let conn = state.conn.lock().map_err(|e| e.to_string())?;
        let project = repo::current_project(&conn).map_err(|e| e.to_string())?;
        let item = penalty::find_penalty(&conn, &id).map_err(|e| e.to_string())?;
        let config = penalty::get_config(&conn, &project.id).map_err(|e| e.to_string())?;
        let sigs = repo::list_signatures(&conn, &project.id).map_err(|e| e.to_string())?;
        (item, config, sigs)
    };
    let dir = pack::export_dir(&state.db_path, "违约处罚单");
    let path = if kind == "pdf" {
        penaltypdf::export_pdf_with(&item, &config.header, &config.logo, &dir, &sigs)?
    } else {
        penaltydoc::export_word_with(&item, &config.header, &config.logo, &dir, &sigs)?
    };
    Ok(path.to_string_lossy().to_string())
}

#[tauri::command(async)]
fn penalty_account_save(
    state: tauri::State<'_, AppState>,
    input: PenaltyAccountInput,
) -> Result<PenaltyAccount, String> {
    let conn = state.conn.lock().map_err(|e| e.to_string())?;
    penalty::save_account(&conn, &input).map_err(|e| e.to_string())
}

#[tauri::command(async)]
fn penalty_account_delete(state: tauri::State<'_, AppState>, id: String) -> Result<(), String> {
    let conn = state.conn.lock().map_err(|e| e.to_string())?;
    penalty::delete_account(&conn, &id).map_err(|e| e.to_string())
}

#[tauri::command(async)]
fn penalty_config_save(
    state: tauri::State<'_, AppState>,
    logo: String,
    header: Option<String>,
) -> Result<PenaltyConfig, String> {
    let conn = state.conn.lock().map_err(|e| e.to_string())?;
    let project = repo::current_project(&conn).map_err(|e| e.to_string())?;
    // 没传 header 就沿用库里已存的，避免只改 Logo 时把抬头冲掉
    let header = match header {
        Some(h) => h,
        None => penalty::get_config(&conn, &project.id)
            .map_err(|e| e.to_string())?
            .header,
    };
    penalty::save_config(
        &conn,
        &PenaltyConfig {
            project_id: project.id,
            logo,
            header,
        },
    )
    .map_err(|e| e.to_string())
}

/* ==================== 检查记录 ==================== */

/// 打开工具时一次取全：工程名、单位/人员/部位候选、下一个编号、历史记录
#[tauri::command(async)]
fn inspect_bootstrap(
    state: tauri::State<'_, AppState>,
    today: String,
) -> Result<InspectionBootstrap, String> {
    let conn = state.conn.lock().map_err(|e| e.to_string())?;
    inspect::bootstrap(&conn, &today).map_err(|e| e.to_string())
}

#[tauri::command(async)]
fn inspect_save(
    state: tauri::State<'_, AppState>,
    input: InspectionInput,
) -> Result<Inspection, String> {
    let conn = state.conn.lock().map_err(|e| e.to_string())?;
    inspect::save_inspection(&conn, &input).map_err(|e| e.to_string())
}

/// 改检查日期后要按新日期重取编号（编号跟着日期走）
#[tauri::command(async)]
fn inspect_next_serial(state: tauri::State<'_, AppState>, date: String) -> Result<String, String> {
    let conn = state.conn.lock().map_err(|e| e.to_string())?;
    inspect::serial_for_date(&conn, &date).map_err(|e| e.to_string())
}

#[tauri::command(async)]
fn inspect_delete(state: tauri::State<'_, AppState>, id: String) -> Result<(), String> {
    let conn = state.conn.lock().map_err(|e| e.to_string())?;
    inspect::delete_inspection(&conn, &id).map_err(|e| e.to_string())
}

/// 导出三张表之一：kind = record / notice / reply，format = word / pdf
#[tauri::command(async)]
fn inspect_export(
    state: tauri::State<'_, AppState>,
    id: String,
    kind: String,
    format: Option<String>,
) -> Result<String, String> {
    let (item, sigs) = {
        let conn = state.conn.lock().map_err(|e| e.to_string())?;
        let item = inspect::find_inspection(&conn, &id).map_err(|e| e.to_string())?;
        // 签字位上如果签的人存了电子签名，就直接贴图；没存就留手写下划线
        let sigs = repo::list_signatures(&conn, &item.project_id).map_err(|e| e.to_string())?;
        (item, sigs)
    };
    let dir = pack::export_dir(&state.db_path, "检查记录");
    let path = if format.as_deref() == Some("pdf") {
        inspectpdf::export(&item, &kind, &dir, &sigs)?
    } else {
        inspectdoc::export(&item, &kind, &dir, &sigs)?
    };
    Ok(path.to_string_lossy().to_string())
}

/// 把一条检查记录打包成可导入的文件（发给同事），返回文件路径
#[tauri::command(async)]
fn inspect_share_out(state: tauri::State<'_, AppState>, id: String) -> Result<String, String> {
    let conn = state.conn.lock().map_err(|e| e.to_string())?;
    let path = inspect::export_share(&state.db_path, &conn, &id).map_err(|e| e.to_string())?;
    Ok(path.to_string_lossy().to_string())
}

/// 导入同事发来的记录文件：作为一条新记录存进当前项目
#[tauri::command(async)]
fn inspect_share_in(
    state: tauri::State<'_, AppState>,
    json: String,
) -> Result<Inspection, String> {
    let conn = state.conn.lock().map_err(|e| e.to_string())?;
    let project = repo::current_project(&conn).map_err(|e| e.to_string())?;
    inspect::import_share(&conn, &json, &project.id).map_err(|e| e.to_string())
}

/* ============================ 隐患台账 ============================ */

/// 台账全量：一条隐患一行，前端自己筛
#[tauri::command(async)]
fn hazard_ledger(
    state: tauri::State<'_, AppState>,
) -> Result<Vec<HazardLedgerRow>, String> {
    let conn = state.conn.lock().map_err(|e| e.to_string())?;
    let project = repo::current_project(&conn).map_err(|e| e.to_string())?;
    ledger::list(&conn, &project.id).map_err(|e| e.to_string())
}

/// 点上一条隐患的整改状态（未整改 / 已整改 / 已复核）
#[tauri::command(async)]
fn hazard_review(
    state: tauri::State<'_, AppState>,
    input: HazardReviewInput,
) -> Result<HazardLedgerRow, String> {
    let conn = state.conn.lock().map_err(|e| e.to_string())?;
    ledger::review(&conn, &input).map_err(|e| e.to_string())
}

/// 把安全日志里某一条隐患转进台账（重复点不会多出一行）
#[tauri::command(async)]
fn log_hazard_promote(
    state: tauri::State<'_, AppState>,
    input: LogHazardPromoteInput,
) -> Result<HazardLedgerRow, String> {
    let conn = state.conn.lock().map_err(|e| e.to_string())?;
    ledger::promote(&conn, &input).map_err(|e| e.to_string())
}

/* ============================ 危大工程台账（基础数据） ============================ */

/// 台账全量：8 类判据 + 自建分部分项 + 已录条目 + 统计，一次拉给前端
#[tauri::command(async)]
fn hw_bootstrap(state: tauri::State<'_, AppState>) -> Result<HazardWorkBootstrap, String> {
    let conn = state.conn.lock().map_err(|e| e.to_string())?;
    let project = repo::current_project(&conn).map_err(|e| e.to_string())?;
    hazardwork::bootstrap(&conn, &project.id).map_err(|e| e.to_string())
}

/// 保存一条：等级由后端按判据算，前端只送参数
#[tauri::command(async)]
fn hw_save(
    state: tauri::State<'_, AppState>,
    input: HazardWorkInput,
) -> Result<HazardWorkEntry, String> {
    let conn = state.conn.lock().map_err(|e| e.to_string())?;
    hazardwork::save(&conn, &input).map_err(|e| e.to_string())
}

#[tauri::command(async)]
fn hw_delete(state: tauri::State<'_, AppState>, id: String) -> Result<(), String> {
    let conn = state.conn.lock().map_err(|e| e.to_string())?;
    hazardwork::delete(&conn, &id).map_err(|e| e.to_string())
}

#[tauri::command(async)]
fn hw_def_save(
    state: tauri::State<'_, AppState>,
    input: HazardWorkDefInput,
) -> Result<HazardWorkDef, String> {
    let conn = state.conn.lock().map_err(|e| e.to_string())?;
    hazardwork::save_def(&conn, &input).map_err(|e| e.to_string())
}

#[tauri::command(async)]
fn hw_def_delete(state: tauri::State<'_, AppState>, id: String) -> Result<(), String> {
    let conn = state.conn.lock().map_err(|e| e.to_string())?;
    hazardwork::delete_def(&conn, &id).map_err(|e| e.to_string())
}

/// 判定试算：改参数即时出结论，不写库
#[tauri::command(async)]
fn hw_preview(
    state: tauri::State<'_, AppState>,
    code: String,
    params: std::collections::BTreeMap<String, f64>,
) -> Result<Verdict, String> {
    let _ = &state;
    hazardwork::preview(&code, params).map_err(|e| e.to_string())
}

#[tauri::command(async)]
fn hw_import_xlsx(
    state: tauri::State<'_, AppState>,
    bytes: Vec<u8>,
    dry_run: bool,
) -> Result<hazardwork::ImportReport, String> {
    let conn = state.conn.lock().map_err(|e| e.to_string())?;
    let project = repo::current_project(&conn).map_err(|e| e.to_string())?;
    hazardwork::import_xlsx(&conn, &project.id, &bytes, dry_run).map_err(|e| e.to_string())
}

#[tauri::command(async)]
fn hw_import_template(state: tauri::State<'_, AppState>) -> Result<String, String> {
    let dir = pack::export_dir(&state.db_path, "危大工程台账");
    std::fs::create_dir_all(&dir).map_err(|e| format!("创建导出目录失败：{e}"))?;
    let path = dir.join("危大工程台账-导入模板.xlsx");
    std::fs::write(&path, hazardwork::import_template()).map_err(|e| format!("写模板失败：{e}"))?;
    let shown = path.to_string_lossy().to_string();
    Ok(shown.strip_prefix(r"\\?\").unwrap_or(&shown).to_string())
}

/// 各类工具统一的一套默认值：签字人、可受检单位、管理人员候选、部位
#[tauri::command(async)]
fn seed_defaults(state: tauri::State<'_, AppState>) -> Result<SeedDefaults, String> {
    let conn = state.conn.lock().map_err(|e| e.to_string())?;
    let project = repo::current_project(&conn).map_err(|e| e.to_string())?;
    defaults::seed(&conn, &project.id).map_err(|e| e.to_string())
}

/* ============================ 数据备份 / 恢复 ============================ */

/// 备份页的初始信息
#[tauri::command(async)]
fn backup_info(state: tauri::State<'_, AppState>) -> Result<BackupInfo, String> {
    let (photo_bytes, photo_count) = backup::photos_size(&state.db_path);
    let (media_bytes, media_count) = backup::media_store_size(&state.db_path);
    let shown = state.db_path.to_string_lossy().to_string();
    let shown_dir = backup::dir(&state.db_path).to_string_lossy().to_string();
    Ok(BackupInfo {
        db_path: shown.strip_prefix(r"\\?\").unwrap_or(&shown).to_string(),
        backups_dir: shown_dir.strip_prefix(r"\\?\").unwrap_or(&shown_dir).to_string(),
        db_bytes: backup::file_len(&state.db_path),
        photo_bytes,
        photo_count,
        media_bytes,
        media_count,
        backups: backup::list(&state.db_path),
    })
}

/// 手动备份一次。stamp 是界面给的本地时间 `YYYYMMDD-HHMMSS`
#[tauri::command(async)]
fn backup_create(
    state: tauri::State<'_, AppState>,
    stamp: String,
) -> Result<backup::BackupEntry, String> {
    let conn = state.conn.lock().map_err(|e| e.to_string())?;
    backup::create(&conn, &state.db_path, &stamp, "").map_err(|e| e.to_string())
}

/// 每日首次启动的自动备份：`date` 是界面给的本地日期 `YYYYMMDD`，
/// 当天已经备过就返回 None（不重复备份）
#[tauri::command(async)]
fn backup_daily(
    state: tauri::State<'_, AppState>,
    date: String,
) -> Result<Option<backup::BackupEntry>, String> {
    let conn = state.conn.lock().map_err(|e| e.to_string())?;
    backup::create_daily(&conn, &state.db_path, &date).map_err(|e| e.to_string())
}

/// 选一份备份恢复：只把文件准备好，重启后生效（正在用的库没法热替换）
#[tauri::command(async)]
fn backup_restore(state: tauri::State<'_, AppState>, name: String) -> Result<(), String> {
    backup::prepare_restore(&state.db_path, &name).map_err(|e| e.to_string())
}

/// 打开备份文件夹
#[tauri::command(async)]
fn backup_open_dir(state: tauri::State<'_, AppState>) -> Result<String, String> {
    let dir = backup::dir(&state.db_path);
    std::fs::create_dir_all(&dir).map_err(|e| format!("创建备份目录失败：{e}"))?;
    let shown = dir.to_string_lossy().to_string();
    let shown = shown.strip_prefix(r"\\?\").unwrap_or(&shown).to_string();
    Command::new("explorer.exe")
        .arg(&shown)
        .spawn()
        .map_err(|e| format!("打开备份目录失败：{e}"))?;
    Ok(shown)
}

/// 重启程序：恢复备份之后用，回到干净的启动流程
#[tauri::command(async)]
fn app_restart(app: tauri::AppHandle) {
    app.restart();
}

/* ============================ 照片协议 ============================ */

/// 图片里的百分号编码（`photos%2Fp123.jpg` → `photos/p123.jpg`）
fn percent_decode(s: &str) -> String {
    let bytes = s.as_bytes();
    let mut out: Vec<u8> = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'%' && i + 2 < bytes.len() {
            let hex = std::str::from_utf8(&bytes[i + 1..i + 3]).unwrap_or("");
            if let Ok(v) = u8::from_str_radix(hex, 16) {
                out.push(v);
                i += 3;
                continue;
            }
        }
        out.push(bytes[i]);
        i += 1;
    }
    String::from_utf8_lossy(&out).to_string()
}

fn mime_of(path: &std::path::Path) -> &'static str {
    match path.extension().and_then(|e| e.to_str()) {
        Some("png") => "image/png",
        Some("webp") => "image/webp",
        Some("gif") => "image/gif",
        Some("bmp") => "image/bmp",
        _ => "image/jpeg",
    }
}

/// 前端 `<img src="http://urbsafe.localhost/photos/xxx.jpg">` 走这里，
/// 只服务 `data\photos\` 下的文件，别的路径一律 404。
fn serve_photo(request: tauri::http::Request<Vec<u8>>) -> tauri::http::Response<Vec<u8>> {
    let not_found = || {
        tauri::http::Response::builder()
            .status(404)
            .body(Vec::new())
            .unwrap()
    };
    let decoded = percent_decode(request.uri().path());
    let Some(path) = media::resolve(decoded.trim_start_matches('/')) else {
        return not_found();
    };
    match std::fs::read(&path) {
        Ok(bytes) => tauri::http::Response::builder()
            .status(200)
            .header("Content-Type", mime_of(&path))
            .header("Cache-Control", "private, max-age=31536000, immutable")
            .body(bytes)
            .unwrap(),
        Err(_) => not_found(),
    }
}

/// 插件资源（`plugin://localhost/<id>/main.js`）的 MIME。插件是网页资源，不只是图片。
fn asset_mime(path: &std::path::Path) -> &'static str {
    match path.extension().and_then(|e| e.to_str()) {
        Some("js") | Some("mjs") => "text/javascript; charset=utf-8",
        Some("css") => "text/css; charset=utf-8",
        Some("json") => "application/json; charset=utf-8",
        Some("html") => "text/html; charset=utf-8",
        Some("svg") => "image/svg+xml",
        Some("png") => "image/png",
        Some("webp") => "image/webp",
        Some("gif") => "image/gif",
        Some("bmp") => "image/bmp",
        Some("ico") => "image/x-icon",
        Some("woff2") => "font/woff2",
        Some("woff") => "font/woff",
        Some("ttf") => "font/ttf",
        Some("txt") | Some("md") => "text/plain; charset=utf-8",
        _ => "application/octet-stream",
    }
}

/// 插件资源：只服务 `plugins\<id>\` 里的文件，路径穿越一律 404（校验在 core::plugin）
fn serve_plugin(request: tauri::http::Request<Vec<u8>>) -> tauri::http::Response<Vec<u8>> {
    let not_found = || {
        tauri::http::Response::builder()
            .status(404)
            .body(Vec::new())
            .unwrap()
    };
    let decoded = percent_decode(request.uri().path());
    let Some(path) = urbsafe_core::plugin::resolve(&decoded) else {
        return not_found();
    };
    match std::fs::read(&path) {
        Ok(bytes) => tauri::http::Response::builder()
            .status(200)
            .header("Content-Type", asset_mime(&path))
            // 插件升级时文件名可能不变，别让 WebView 拿旧缓存跑新代码
            .header("Cache-Control", "no-cache")
            .body(bytes)
            .unwrap(),
        Err(_) => not_found(),
    }
}

/// 库打不开（多半是完整性检查没过）时的自愈：把坏库改名留证据，
/// 再用最新一份能通过校验的备份顶上；没有可用备份就留空库，让程序能起来。
fn recover_database(path: &std::path::Path, why: &str) -> String {
    let stamp = urbsafe_core::now_ms();
    let broken = path.with_file_name(format!("urbsafe.corrupt-{stamp}.db"));
    let _ = std::fs::rename(path, &broken);
    for suffix in ["-wal", "-shm"] {
        let extra = PathBuf::from(format!("{}{suffix}", path.display()));
        let _ = std::fs::remove_file(extra);
    }
    match backup::restore_latest_in_place(path) {
        Ok(Some(name)) => format!(
            "数据库打不开（{why}）。原文件已留底为 {}，已用备份 {name} 恢复，请复核最近几条记录。",
            broken.file_name().map(|s| s.to_string_lossy().to_string()).unwrap_or_default()
        ),
        Ok(None) => format!(
            "数据库打不开（{why}）。原文件已留底为 {}，但没有可用备份，已新建空库。",
            broken.file_name().map(|s| s.to_string_lossy().to_string()).unwrap_or_default()
        ),
        Err(e) => format!("数据库打不开（{why}），从备份恢复也失败：{e}"),
    }
}

/// 单实例：同一台机器只允许一个界面进程占着数据目录。
/// 两个实例各持一个连接，会各备一份每日备份、还能互相覆盖同一行数据，
/// 所以第二个实例把已有窗口唤到前台就退出。
#[cfg(windows)]
mod single_instance {
    use std::sync::atomic::{AtomicBool, Ordering};

    use windows_sys::Win32::Foundation::{
        GetLastError, ERROR_ALREADY_EXISTS, HWND, LPARAM, TRUE,
    };
    use windows_sys::Win32::System::Threading::CreateMutexW;
    use windows_sys::Win32::UI::WindowsAndMessaging::{
        EnumWindows, GetWindowTextW, IsWindowVisible, MessageBoxW, SetForegroundWindow, ShowWindow,
        MB_ICONINFORMATION, MB_OK, SW_RESTORE,
    };
    use windows_sys::core::BOOL;

    static mut MUTEX: isize = 0;
    static FOUND: AtomicBool = AtomicBool::new(false);

    /// 抢到锁返回 true；已有实例返回 false。Win32 出错时放行——宁可少一层保护，也别打不开。
    pub fn acquire() -> bool {
        let name: Vec<u16> = "Local\\UrbanSafe.Desktop.SingleInstance\0"
            .encode_utf16()
            .collect();
        unsafe {
            let h = CreateMutexW(std::ptr::null(), TRUE, name.as_ptr());
            if h.is_null() {
                return true;
            }
            MUTEX = h as isize;
            GetLastError() != ERROR_ALREADY_EXISTS
        }
    }

    /// 把已经在跑的窗口还原并上前台；找不到窗口就弹一句提示（不能什么都不发生）
    pub fn wake_existing() {
        unsafe {
            EnumWindows(Some(visit), 0);
        }
        if !FOUND.load(Ordering::Relaxed) {
            let text: Vec<u16> = "UrbanSafe 已经在运行（窗口可能在任务栏里）。\0"
                .encode_utf16()
                .collect();
            let cap: Vec<u16> = "UrbanSafe\0".encode_utf16().collect();
            unsafe {
                MessageBoxW(
                    std::ptr::null_mut(),
                    text.as_ptr(),
                    cap.as_ptr(),
                    MB_OK | MB_ICONINFORMATION,
                );
            }
        }
    }

    unsafe extern "system" fn visit(hwnd: HWND, _param: LPARAM) -> BOOL {
        if IsWindowVisible(hwnd) == 0 {
            return TRUE;
        }
        let mut buf = [0u16; 200];
        let n = GetWindowTextW(hwnd, buf.as_mut_ptr(), buf.len() as i32);
        if n <= 0 {
            return TRUE;
        }
        // 标题被界面改成了「UrbanSafe · 安全日志」，所以按前缀认
        if !String::from_utf16_lossy(&buf[..n as usize]).starts_with("UrbanSafe") {
            return TRUE;
        }
        ShowWindow(hwnd, SW_RESTORE);
        SetForegroundWindow(hwnd);
        FOUND.store(true, Ordering::Relaxed);
        0
    }
}

fn main() {
    #[cfg(windows)]
    {
        // WebView2 的缓存目录（EBWebView）默认跟着数据目录落在 data\ 里，几十上百 MB、
        // 随使用膨胀：手动备份 data 会白白多带一份，误删还会白屏。
        // 挪到 %LOCALAPPDATA%\UrbanSafe\webview2 —— 那里才该放缓存，删了也只是界面偏好回默认。
        // 外部已经指定（调试时想隔离一份干净的会话）就不覆盖。
        if std::env::var_os("WEBVIEW2_USER_DATA_FOLDER").is_none() {
            if let Some(base) = std::env::var_os("LOCALAPPDATA") {
                let dir = std::path::PathBuf::from(base).join("UrbanSafe").join("webview2");
                std::env::set_var("WEBVIEW2_USER_DATA_FOLDER", dir);
            }
        }
        if !single_instance::acquire() {
            single_instance::wake_existing();
            return;
        }
    }

    tauri::Builder::default()
        .register_uri_scheme_protocol("urbsafe", |_ctx, request| serve_photo(request))
        .register_uri_scheme_protocol("plugin", |_ctx, request| serve_plugin(request))
        .setup(|app| {
            let dir = app.path().app_data_dir()?;
            let path = dir.join("urbsafe.db");
            // 照片目录跟着库走，必须在 open 之前绑好（v11 迁移要把存量图搬进去）
            media::init(&path);
            // 插件目录也按数据目录定位：exe\plugins\ 与 data\plugins\ 都会扫
            urbsafe_core::plugin::init(&path);
            // 系统临时目录里单测留下的库副本（urbsafe-bak-*，一份 5～6 MB）后台清掉
            std::thread::spawn(|| backup::prune_temp_artifacts());
            // 旧版备份在 data\backups\：整份搬到「文档\UrbanSafe备份」并留底（只搬一次）
            let mut notice: Option<String> = backup::migrate_legacy_dir(&path);
            // 上次在界面上点了「恢复备份」的话，这里先完成替换
            let applied = match backup::apply_pending(&path) {
                Ok(Some(_)) => Some("已按上次的选择恢复备份，原库留在 backups\\ 里。".to_string()),
                Ok(None) => None,
                Err(e) => Some(format!("恢复备份失败：{e}")),
            };
            if let Some(msg) = applied {
                notice = Some(match notice {
                    Some(prev) => format!("{prev} {msg}"),
                    None => msg,
                });
            }
            // 库比程序新（同时装了两个便携版、用旧版打开了新版升级过的库）：
            // 直接说清楚，别让它落进「升级失败」的兜底文案里被当成坏库。
            if let Some(v) = urbsafe_core::read_version(&path) {
                if v > urbsafe_core::LATEST_VERSION {
                    return Err(format!(
                        "这个数据库是更新版本的程序建的（库 v{v}，本程序只支持到 v{}）。\n\
                         请用最新的 UrbanSafe 打开这个程序目录；用旧版继续写会把数据写坏。",
                        urbsafe_core::LATEST_VERSION
                    )
                    .into());
                }
            }
            let conn = match urbsafe_core::open(&path) {
                Ok(c) => c,
                Err(e) => {
                    // 只有「库真的读不出来」才走换库自愈。若 quick_check 通过，
                    // 说明是这个版本自己出错（迁移 / 建表），换库只会把好库顶掉。
                    if urbsafe_core::db_healthy(&path) {
                        return Err(format!(
                            "数据库升级失败：{e}。数据未改动，升级前的库留在备份目录（文档\\UrbanSafe备份）里，\
                             把这个错误发给开发者即可。"
                        )
                        .into());
                    }
                    let msg = recover_database(&path, &e.to_string());
                    notice = Some(match notice {
                        Some(prev) => format!("{prev} {msg}"),
                        None => msg,
                    });
                    urbsafe_core::open(&path)?
                }
            };
            // 删记录、换图之后留下的孤儿照片，趁启动时清掉
            let _ = media::gc(&conn);
            // 上一轮更新换下来的旧 exe / dll 在「更新那一刻」删不掉（映像被占用），
            // 到了这次启动已经随旧进程退出释放，只留最近 1 份，目录不会越堆越满
            if let Some(app_dir) = path.parent().and_then(|p| p.parent()) {
                urbsafe_core::api::trim_old_copies(app_dir);
            }
            app.manage(AppState {
                conn: Mutex::new(conn),
                db_path: path,
                notice: Mutex::new(notice),
            });
            // 自由拖拽的跟随卡片先悄悄建好藏起来：等用户真拖的时候它能立刻出现
            ghost_prewarm(app.handle().clone());
            Ok(())
        })
        // 工具窗口的生死都从这里过一道：
        //   · 某个工具窗口被关掉 → 摘掉登记、通知宿主把它收回导航、并把主窗口叫到前面；
        //   · 主窗口被关掉（用户点红点）→ 连同所有工具窗口一起收掉。否则按 Tauri 的
        //     「最后一个窗口关闭才退出」规则，程序会只剩几个孤儿工具窗在那儿活着。
        .on_window_event(|window, event| {
            if !matches!(event, tauri::WindowEvent::Destroyed) {
                return;
            }
            use tauri::Emitter;
            let app = window.app_handle();
            let label = window.label().to_string();
            if label == "main" {
                let labels: Vec<String> = app
                    .webview_windows()
                    .keys()
                    .filter(|l| l.starts_with("tool-"))
                    .cloned()
                    .collect();
                for l in labels {
                    if let Some(w) = app.get_webview_window(&l) {
                        let _ = w.close();
                    }
                }
                // 跟随卡片是小窗，主窗口没了它也别留着
                if let Some(g) = app.get_webview_window("drag-ghost") {
                    let _ = g.close();
                }
                return;
            }
            if !label.starts_with("tool-") {
                return;
            }
            if let Ok(mut list) = TOOL_WINDOWS.lock() {
                list.retain(|(l, _)| l != &label);
            }
            let _ = app.emit_to("main", "tool-window-closed", label);
            if let Some(main) = app.get_webview_window("main") {
                let _ = main.unminimize();
                let _ = main.set_focus();
            }
        })
        .invoke_handler(tauri::generate_handler![
            bootstrap,
            dashboard_stats,
            safety_log_list,
            safety_log_save,
            safety_log_delete,
            safety_log_export,
            signature_list,
            signature_save,
            signature_delete,
            reveal_file,
            open_url,
            tool_window_open,
            tool_window_open_at,
            tool_drag_start,
            tool_window_list,
            tool_window_close,
            app_version,
            update_check,
            update_download,
            update_apply,
            update_restart,
            open_exports_dir,
            kb_scan,
            open_kb_dir,
            kb_rename_folder,
            tpl_scan,
            tpl_open_dir,
            tpl_reveal,
            tpl_rename,
            tpl_delete,
            db_path,
            db_stamp,
            db_version,
            plugin_list,
            plugin_data_get,
            plugin_data_set,
            plugin_data_list,
            plugin_data_delete,
            basic_data,
            project_save,
            project_list,
            project_select,
            project_archive,
            project_usage,
            project_delete,
            org_save,
            org_delete,
            org_structure,
            org_dept_save,
            org_dept_delete,
            org_post_save,
            org_post_delete,
            person_save,
            person_delete,
            crew_save,
            crew_delete,
            location_save,
            location_delete,
            basic_export,
            basic_export_file,
            save_text_export,
            save_binary_export,
        ui_state_get,
        ui_state_set,
            save_pdf_export,
            media_data_url,
            basic_import,
            basic_import_xlsx,
            basic_import_template,
            penalty_bootstrap,
            penalty_save,
            penalty_delete,
            penalty_export,
            penalty_account_save,
            penalty_account_delete,
            penalty_config_save,
            inspect_bootstrap,
            inspect_save,
            inspect_next_serial,
            inspect_delete,
            inspect_export,
            inspect_share_out,
            inspect_share_in,
            hazard_ledger,
            hazard_review,
            log_hazard_promote,
            hw_bootstrap,
            hw_save,
            hw_delete,
            hw_def_save,
            hw_def_delete,
            hw_preview,
            hw_import_xlsx,
            hw_import_template,
            seed_defaults,
            backup_info,
            backup_create,
            backup_daily,
            backup_restore,
            backup_open_dir,
            app_restart
        ])
        .run(tauri::generate_context!())
        .expect("UrbanSafe 启动失败");
}