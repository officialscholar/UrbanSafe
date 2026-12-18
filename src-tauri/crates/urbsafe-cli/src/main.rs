//! UrbanSafe 命令行（无界面，给 agent / 脚本用）
//!
//! 为什么单独做一个 exe：GUI 版带 WebView2、体积上百 MB、还和父进程控制台耦合，
//! 当脚本工具用又慢又不稳；agent / 批处理只需要数据底座，所以单独出一个纯控制台程序。
//!
//! 两条用法：
//!   1) 命令桥（推荐）：`--cmd <命令名> --args '{"id":"..."}'`
//!      命令名与前端 `invoke('<名>')` 完全一致，实现走 `urbsafe_core::api::dispatch`，
//!      所以 agent 拿到的能力与界面一模一样（含导出 Word / PDF）。
//!   2) 基础数据包：`--export` / `--import`，纯 JSON，适合批量灌数据。
//!
//! 安全护栏：
//!   * 找不到库就报错退出，**绝不静默新建一个空库**（曾经因此把数据写进了界面看不到的地方）；
//!   * 写库前自动留快照 `data\agent-backups\`（保留最近 20 份，不占界面的手动备份配额）；
//!   * 每次写操作在 `data\agent-log.jsonl` 留一行审计（命令、影响行数、成败）；
//!   * `--dry-run` 只算不写（基础数据导入 / Excel 导入支持）。
//!
//! 退出码：0 成功（含 dry-run 通过），1 执行失败，2 参数错误。

use std::path::PathBuf;
use std::process::ExitCode;
use std::time::Instant;

use serde_json::Value;
use urbsafe_core::{api, pack};

const HELP: &str = r#"UrbanSafe 命令行（无界面，给 agent / 脚本用）

命令桥（与界面同一套实现，能力完全一致）
  urbsafe-cli.exe --cmd hazard_ledger
  urbsafe-cli.exe --cmd inspect_export --args '{"id":"ins-1","kind":"notice","format":"pdf"}'
  urbsafe-cli.exe --cmd basic_import --args '{"json":"...","dryRun":true}'
  urbsafe-cli.exe --list                          列出全部命令
  urbsafe-cli.exe --list --json                   以 JSON 列出（给 agent 读）
  urbsafe-cli.exe --sample penalty_save           打印那条命令的入参骨架（照抄换值即可）
  urbsafe-cli.exe --sample                          打印基础数据包模板

基础数据包
  urbsafe-cli.exe --export [文件]                 导出基础数据 JSON（不给路径则写到 exports\）
  urbsafe-cli.exe --import <文件> [--dry-run]      按自然键合并导入；--dry-run 只算不写

通用
  --db <数据库文件>     指定库（默认 exe 同目录 data\urbsafe.db；找不到就报错，不会新建）
  --args-file <文件>    参数从文件读（比命令行拼 JSON 稳）
  --no-backup          写操作前不留快照（默认留，落在 data\agent-backups\）
  --create             允许 --db 指向不存在的文件，新建空库（慎用）
  --pretty             返回值缩进输出
  --print-db           只打印最终解析到的库路径
  --help               本帮助

匹配规则（基础数据包，自然键，不看内部 id）：
  工程 → 工程编号 code｜单位 → 工程内 name｜班组 → 工程内 name（+ 单位名）｜人员 → 工程内 name + certNo｜部位 → path（1#楼/三层/东侧）

留空即不改：字符串留空、数字写 0 或不写，都表示保留库里原值。
导入明细见 docs\基础数据导入格式.md。"#;

const SAMPLE: &str = r#"{
  "version": 1,
  "note": "把不需要的工程/条目删掉即可，未写的字段保持库里原值",
  "projects": [
    {
      "code": "DZ-2026-017",
      "name": "示例市政道路及安置房工程",
      "category": "房屋建筑",
      "address": "四川省示例市通川区",
      "ownerOrg": "示例城市建设投资有限公司",
      "contractorOrg": "中国五冶集团",
      "supervisorOrg": "四川建科监理",
      "startDate": "2026-03-01",
      "endDate": "2027-10-30",
      "status": "在建",
      "buildArea": 68400,
      "investWan": 32600,
      "permitNo": "川建施许〔2026〕017号",
      "orgs": [
        { "name": "中国五冶集团", "kind": "施工", "contact": "王海涛", "phone": "13900000000",
          "qualification": "建筑工程施工总承包特级", "licenseNo": "（川）JZ安许证字〔2026〕0012", "licenseExpire": "2027-06-30" }
      ],
      "persons": [
        { "name": "王建国", "orgName": "中国五冶集团", "role": "施工经理",
          "idCardNo": "510902199208120011", "idAddress": "四川省示例市船山区育才路 1 号", "age": 34, "ethnicity": "汉族",
          "certType": "安全生产考核合格证（B证）", "certNo": "川建安B2026001", "certExpire": "2027-12-31",
          "trade": "土建", "entryDate": "2026-03-05", "status": "在场" }
      ],
      "crews": [
        { "name": "木工一班", "trade": "木工", "orgName": "中国五冶集团", "leader": "张伟",
          "phone": "13900001234", "headcount": 18, "entryDate": "2026-04-08", "status": "在场" },
        { "name": "钢筋班", "trade": "钢筋工", "orgName": "中国五冶集团", "leader": "何志强",
          "phone": "13900001235", "headcount": 12, "entryDate": "2026-04-10", "status": "在场" }
      ],
      "locations": [
        { "path": "1#楼/三层/东侧作业面", "kind": "部位" },
        { "path": "地下室/配电房", "kind": "部位" }
      ]
    }
  ]
}"#;

struct Opt {
    db: Option<PathBuf>,
    cmd: Option<String>,
    args: Value,
    export_to: Option<PathBuf>,
    import_from: Option<PathBuf>,
    list: bool,
    list_json: bool,
    /// `--sample` 后跟命令名 = 打印该命令入参骨架；不带名字 = 基础数据包模板
    sample_cmd: Option<String>,
    pretty: bool,
    dry_run: bool,
    no_backup: bool,
    create: bool,
    print_db: bool,
}

impl Default for Opt {
    fn default() -> Self {
        Opt {
            db: None,
            cmd: None,
            args: Value::Object(Default::default()),
            export_to: None,
            import_from: None,
            list: false,
            list_json: false,
            sample_cmd: None,
            pretty: false,
            dry_run: false,
            no_backup: false,
            create: false,
            print_db: false,
        }
    }
}

fn main() -> ExitCode {
    let args: Vec<String> = std::env::args().skip(1).collect();
    if args.is_empty() {
        println!("{HELP}");
        return ExitCode::from(2);
    }
    match run(&args) {
        Ok(()) => ExitCode::SUCCESS,
        Err(code) => ExitCode::from(code),
    }
}

fn run(argv: &[String]) -> Result<(), u8> {
    if argv.iter().any(|a| a == "--help" || a == "-h") {
        println!("{HELP}");
        return Ok(());
    }

    let opt = parse(argv)?;

    // `--sample`：带命令名给该命令的入参骨架，不带给基础数据包模板
    if let Some(name) = &opt.sample_cmd {
        if name.is_empty() {
            println!("{SAMPLE}");
            return Ok(());
        }
        match api::sample(name) {
            Some(text) => println!("{text}"),
            None => {
                eprintln!("{name} 没有入参骨架。");
                eprintln!("  它要什么参数看：urbsafe-cli.exe --list（args 列）");
                return Err(2);
            }
        }
        return Ok(());
    }

    if opt.list {
        return list_commands(opt.list_json);
    }

    let db = resolve_db(&opt)?;
    if opt.print_db {
        println!("{}", db.display());
        return Ok(());
    }

    let conn = urbsafe_core::open(&db).map_err(|e| die(&format!("打开数据库失败：{e}")))?;
    // 照片 / 签名 / Logo 都是文件，路径按库位置解析；导出文书前必须先绑好
    urbsafe_core::media::init(&db);
    let out_dir = pack::exports_dir(&db);
    std::fs::create_dir_all(&out_dir).map_err(|e| die(&format!("建不了导出目录：{e}")))?;
    println!("数据库：{}", db.display());

    if let Some(name) = opt.cmd.as_deref() {
        return run_command(&conn, &db, name, &opt);
    }

    if let Some(src) = &opt.import_from {
        let text = std::fs::read_to_string(src)
            .map_err(|e| die(&format!("读不到 {}：{e}", src.display())))?;
        // 真导入才需要快照
        let snapshot = if opt.dry_run || opt.no_backup {
            None
        } else {
            Some(api::snapshot_before_write(&conn, &db).map_err(|e| die(&e))?)
        };
        let t0 = Instant::now();
        let before = conn.total_changes();
        let report = pack::import_json(&conn, &text, opt.dry_run)
            .map_err(|e| die(&format!("导入失败：{e}")))?;
        let changes = conn.total_changes() - before;
        let json = serde_json::to_string_pretty(&report).map_err(|e| die(&e.to_string()))?;
        let report_path = out_dir.join(format!("import-report-{}.json", pack::stamp()));
        let _ = std::fs::write(&report_path, &json);

        if !opt.dry_run {
            audit(
                &db,
                "import",
                true,
                t0,
                changes,
                snapshot.as_deref(),
                Ok(()),
            );
        }

        println!("{}", if opt.dry_run { "【试运行】未写入任何数据" } else { "【已导入】" });
        println!("{json}");
        println!("// {}", report.summary());
        println!("// 明细文件：{}", report_path.display());
        if !report.errors.is_empty() {
            eprintln!("注意：有 {} 条问题，见上面 errors，其余条目已照常处理", report.errors.len());
        }
        return Ok(());
    }

    let json = pack::export_json(&conn).map_err(|e| die(&format!("导出失败：{e}")))?;
    let target = opt
        .export_to
        .clone()
        .unwrap_or_else(|| out_dir.join(format!("basic-{}.json", pack::stamp())));
    if let Some(parent) = target.parent() {
        std::fs::create_dir_all(parent).map_err(|e| die(&format!("建不了目录：{e}")))?;
    }
    std::fs::write(&target, &json).map_err(|e| die(&format!("写文件失败：{e}")))?;
    println!("已导出：{}（{} 字节）", target.display(), json.len());
    Ok(())
}

/* ============================ 命令桥 ============================ */

fn run_command(
    conn: &urbsafe_core::Connection,
    db: &PathBuf,
    name: &str,
    opt: &Opt,
) -> Result<(), u8> {
    let Some(spec) = api::find(name) else {
        eprintln!("失败：没有这条命令：{name}");
        eprintln!("      用 --list 看全部命令名");
        return Err(2);
    };

    let mut args = opt.args.clone();
    if opt.dry_run {
        match name {
            "basic_import" | "basic_import_xlsx" => {
                args["dryRun"] = Value::Bool(true);
            }
            _ if spec.write => {
                eprintln!("失败：{name} 不支持 --dry-run（只有基础数据导入支持试运行）");
                return Err(2);
            }
            _ => {}
        }
    }

    let snapshot = if spec.write && !opt.dry_run && !opt.no_backup {
        Some(api::snapshot_before_write(conn, db).map_err(|e| die(&e))?)
    } else {
        None
    };

    let t0 = Instant::now();
    let before = conn.total_changes();
    let ctx = api::Ctx { conn, db_path: db, headless: true };
    let result = api::dispatch(&ctx, name, &args);
    let changes = conn.total_changes().saturating_sub(before);

    // 写命令如果一行都没改成（参数错、业务校验拦下），把刚留的快照删掉，别攒垃圾
    let mut snapshot = snapshot;
    if result.is_err() && changes == 0 {
        if let Some(p) = snapshot.take() {
            let _ = std::fs::remove_file(p);
        }
    }

    if spec.write {
        api::audit(
            db,
            &serde_json::json!({
                "ts": urbsafe_core::now_ms(),
                "cmd": name,
                "ms": t0.elapsed().as_millis() as u64,
                "changes": changes,
                "db": db.to_string_lossy(),
                "backup": snapshot.as_ref().map(|p| p.to_string_lossy().to_string()),
                "ok": result.is_ok(),
                "error": result.as_ref().err().cloned(),
            }),
        );
    }

    match result {
        Ok(v) => {
            let text = if opt.pretty {
                serde_json::to_string_pretty(&v).unwrap_or_else(|_| v.to_string())
            } else {
                v.to_string()
            };
            println!("{text}");
            if spec.write {
                eprintln!(
                    "// {name} 完成：影响 {changes} 行，{} ms{}",
                    t0.elapsed().as_millis(),
                    snapshot
                        .as_ref()
                        .map(|p| format!("，写前快照 {}", p.display()))
                        .unwrap_or_default()
                );
            }
            Ok(())
        }
        Err(e) => {
            eprintln!("失败：{e}");
            Err(1)
        }
    }
}

fn list_commands(as_json: bool) -> Result<(), u8> {
    if as_json {
        let rows: Vec<Value> = api::COMMANDS
            .iter()
            .map(|c| {
                serde_json::json!({
                    "name": c.name,
                    "write": c.write,
                    "args": c.args,
                    "about": c.about,
                })
            })
            .collect();
        println!("{}", serde_json::to_string_pretty(&rows).unwrap_or_default());
        return Ok(());
    }
    println!("{:<22} {:<4} {:<34} {}", "命令", "写", "参数", "说明");
    for c in api::COMMANDS {
        println!(
            "{:<22} {:<4} {:<34} {}",
            c.name,
            if c.write { "写" } else { "" },
            c.args,
            c.about
        );
    }
    println!("\n共 {} 条。参数用 --args '{{...}}' 传，键名与界面 invoke 一致。", api::COMMANDS.len());
    Ok(())
}

/* ============================ 参数解析 ============================ */

fn parse(argv: &[String]) -> Result<Opt, u8> {
    let mut o = Opt::default();
    let mut i = 0;
    while i < argv.len() {
        match argv[i].as_str() {
            "--db" => {
                i += 1;
                let p = argv.get(i).ok_or_else(|| die("--db 后面要跟数据库文件路径"))?;
                o.db = Some(PathBuf::from(p));
            }
            "--cmd" => {
                i += 1;
                let n = argv.get(i).ok_or_else(|| die("--cmd 后面要跟命令名"))?;
                o.cmd = Some(n.clone());
            }
            "--args" => {
                i += 1;
                let raw = argv.get(i).ok_or_else(|| die("--args 后面要跟 JSON 对象"))?;
                o.args = serde_json::from_str(raw)
                    .map_err(|e| die(&format!("--args 不是合法 JSON：{e}")))?;
            }
            "--args-file" => {
                i += 1;
                let p = argv.get(i).ok_or_else(|| die("--args-file 后面要跟文件路径"))?;
                let text = std::fs::read_to_string(p)
                    .map_err(|e| die(&format!("读不到 {p}：{e}")))?;
                o.args = serde_json::from_str(&text)
                    .map_err(|e| die(&format!("{p} 不是合法 JSON：{e}")))?;
            }
            "--export" => match argv.get(i + 1) {
                Some(p) if !p.starts_with("--") => {
                    o.export_to = Some(PathBuf::from(p));
                    i += 1;
                }
                _ => o.export_to = None,
            },
            "--import" => {
                i += 1;
                let p = argv.get(i).ok_or_else(|| die("--import 后面要跟 JSON 文件路径"))?;
                o.import_from = Some(PathBuf::from(p));
            }
            "--list" => o.list = true,
            "--json" => o.list_json = true,
            "--sample" => match argv.get(i + 1) {
                Some(p) if !p.starts_with("--") => {
                    o.sample_cmd = Some(p.clone());
                    i += 1;
                }
                _ => o.sample_cmd = Some(String::new()),
            },
            "--pretty" => o.pretty = true,
            "--dry-run" => o.dry_run = true,
            "--no-backup" => o.no_backup = true,
            "--create" => o.create = true,
            "--print-db" => o.print_db = true,
            other => {
                return Err(die(&format!("不认识的参数：{other}（--help 看用法）")));
            }
        }
        i += 1;
    }

    if !o.list
        && !o.print_db
        && o.sample_cmd.is_none()
        && o.cmd.is_none()
        && o.import_from.is_none()
        && !argv.iter().any(|a| a == "--export")
    {
        println!("{HELP}");
        return Err(2);
    }
    Ok(o)
}

/// 找库：显式 --db 优先；否则 exe 同目录 data\urbsafe.db；都没有就报错。
/// **绝不回退到 APPDATA 再新建一个空库**——那会让 agent 读写到界面看不见的数据。
fn resolve_db(o: &Opt) -> Result<PathBuf, u8> {
    let db = match &o.db {
        Some(p) => p.clone(),
        None => {
            let def = pack::default_db_path();
            if def.is_file() {
                def
            } else {
                eprintln!("失败：找不到数据库 {}", def.display());
                eprintln!("  1) 把 urbsafe-cli.exe 放到 UrbanSafe.exe 同目录（旁边有 data\\urbsafe.db）；");
                eprintln!("  2) 或者用 --db <库文件> 指定");
                return Err(2);
            }
        }
    };
    if !db.is_file() && !o.create {
        eprintln!("失败：库文件不存在 {}", db.display());
        eprintln!("      确认路径；确实要新建空库就加 --create");
        return Err(2);
    }
    Ok(db)
}

fn audit(
    db: &PathBuf,
    cmd: &str,
    write: bool,
    t0: Instant,
    changes: u64,
    snapshot: Option<&std::path::Path>,
    result: Result<(), String>,
) {
    if !write {
        return;
    }
    api::audit(
        db,
        &serde_json::json!({
            "ts": urbsafe_core::now_ms(),
            "cmd": cmd,
            "ms": t0.elapsed().as_millis() as u64,
            "changes": changes,
            "db": db.to_string_lossy(),
            "backup": snapshot.map(|p| p.to_string_lossy().to_string()),
            "ok": result.is_ok(),
            "error": result.err(),
        }),
    );
}

/// 打一条错误到 stderr 并给出退出码 1
fn die(msg: &str) -> u8 {
    eprintln!("失败：{msg}");
    1
}