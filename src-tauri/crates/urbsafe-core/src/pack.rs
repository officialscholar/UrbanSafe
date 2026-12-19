//! 基础数据交换包（BasicPack）
//!
//! 目的：让 agent 或人工用一份 JSON 就能把工程、参建单位、人员、部位批量灌进底座，
//! 不必手写 SQL，也不必记住内部 id。
//!
//! 约定（都很重要）：
//! 1. **按自然键匹配**，不用内部 id：
//!    * 工程 → `code`（工程编号）
//!    * 单位 → 同一工程内的 `name`
//!    * 人员 → 同一工程内的 `name` + `certNo`（没证号时退化为 `name`）
//!    * 部位 → `path`（如 `1#楼/三层/东侧作业面`，逐级补建）
//! 2. **留空即不改**：字符串省略或为空、数字省略或为 0，表示「保留库里原值」。
//!    因此「导出 → 改几处 → 再导入」是安全的增量更新，不会抹掉别的字段。
//! 3. **整包一个事务**：中途报错不落库；`dryRun` 只报计划不提交。

use rusqlite::{params, Connection, OptionalExtension};
use serde::{Deserialize, Serialize};

use std::path::{Path, PathBuf};

use crate::db::{new_id, AppError, Result};
use crate::models::*;
use crate::{basic, repo};

const PACK_VERSION: u32 = 1;

fn default_version() -> u32 {
    PACK_VERSION
}

/* ============================ 路径约定 ============================ */

/// exe 所在目录
fn exe_dir() -> Option<PathBuf> {
    std::env::current_exe()
        .ok()
        .and_then(|p| p.parent().map(|d| d.to_path_buf()))
}

/// 数据目录的默认位置：`%LOCALAPPDATA%\UrbanSafe\data`
///
/// **程序文件与数据分开**：删掉、覆盖、重装整个程序文件夹都不影响这里的库、照片与备份。
/// 与 WebView2 缓存（`%LOCALAPPDATA%\UrbanSafe\webview2`）同一个父目录。
pub fn user_data_dir() -> PathBuf {
    let base = std::env::var_os("LOCALAPPDATA")
        .map(PathBuf::from)
        .or_else(|| std::env::var_os("APPDATA").map(PathBuf::from))
        .unwrap_or_else(std::env::temp_dir);
    base.join("UrbanSafe").join("data")
}

/// 便携模式：exe 旁放一个空的 `portable.txt` 就仍用 `exe\data`（U 盘、绿色版）
fn portable_mode_dir() -> Option<PathBuf> {
    let dir = exe_dir()?;
    if dir.join("portable.txt").is_file() {
        Some(dir.join("data"))
    } else {
        None
    }
}

/// 旧布局：库就放在 `exe\data` 里（第三十轮以前一直是这个形态）
fn legacy_dir() -> Option<PathBuf> {
    let dir = exe_dir()?;
    let data = dir.join("data");
    if data.join("urbsafe.db").is_file() {
        Some(data)
    } else {
        None
    }
}

/// 数据目录（库、照片、备份、导出、更新包都在里面）。
///
/// 优先级：`URBSAFE_DATA_DIR` 环境变量 > `portable.txt`（便携模式）> `%LOCALAPPDATA%\UrbanSafe\data`。
/// 用户目录里还没有库、程序目录里却有旧库时，先返回旧目录——这样 CLI 在 GUI 搬迁之前
/// 读到的也是真库，不会看到刚建的空库。真正的搬迁由 [`migrate_legacy_data`] 在 GUI 启动时做。
pub fn data_dir() -> PathBuf {
    if let Some(p) = std::env::var_os("URBSAFE_DATA_DIR") {
        return PathBuf::from(p);
    }
    if let Some(p) = portable_mode_dir() {
        return p;
    }
    let target = user_data_dir();
    if target.join("urbsafe.db").is_file() {
        return target;
    }
    if let Some(legacy) = legacy_dir() {
        return legacy;
    }
    target
}

/// 正式库位置。最老的 `%APPDATA%\com.urbsafe.desktop` 只在别处都没有库时才用（读老库）。
pub fn default_db_path() -> PathBuf {
    let db = data_dir().join("urbsafe.db");
    if db.is_file() {
        return db;
    }
    let old = std::env::var_os("APPDATA")
        .map(PathBuf::from)
        .unwrap_or_else(std::env::temp_dir)
        .join("com.urbsafe.desktop")
        .join("urbsafe.db");
    if old.is_file() {
        return old;
    }
    db
}

/// 把程序目录里的旧 `data\` 整份搬到用户目录（GUI 启动时调一次，CLI 不调）。
///
/// 复制 → 用 `db_healthy` 校验搬过去的库 → 旧目录改名成 `data.before-move-<ms>` 留底。
/// 任一步失败都留在旧目录继续用，**绝不删除**用户数据。返回要显示在界面顶部的一句话。
pub fn migrate_legacy_data() -> Option<String> {
    let legacy = legacy_dir()?;
    let target = user_data_dir();
    // 已经搬过 / 用户指定了别的位置 / 便携模式：都不搬
    if target.join("urbsafe.db").is_file()
        || std::env::var_os("URBSAFE_DATA_DIR").is_some()
        || portable_mode_dir().is_some()
    {
        return None;
    }
    if let Some(base) = target.parent() {
        if let Err(e) = std::fs::create_dir_all(base) {
            return Some(format!("数据目录创建失败（{e}），仍在程序目录里使用。"));
        }
    }
    if let Err(e) = copy_dir(&legacy, &target) {
        let _ = std::fs::remove_dir_all(&target);
        return Some(format!("数据搬迁失败（{e}），仍在程序目录里使用。"));
    }
    if !crate::db_healthy(&target.join("urbsafe.db")) {
        let _ = std::fs::remove_dir_all(&target);
        return Some("搬迁后的库自检没通过，已放弃搬迁，仍在程序目录里使用。".into());
    }
    let aside = legacy
        .parent()
        .map(|p| p.join(format!("data.before-move-{}", crate::db::now_ms())))
        .unwrap_or_else(|| PathBuf::from("data.before-move"));
    match std::fs::rename(&legacy, &aside) {
        Ok(()) => Some(format!(
            "数据已搬到 {}，以后删换程序文件夹都不影响这里。程序目录里的旧副本留着（{}），确认没问题后可以删。",
            target.display(),
            aside.display()
        )),
        Err(_) => Some(format!(
            "数据已复制到 {}；程序目录里的旧 data\\ 正被占用、没删，重开软件后可以手工删掉。",
            target.display()
        )),
    }
}

/// 递归复制目录（文件 + 子目录），同名文件覆盖
fn copy_dir(from: &Path, to: &Path) -> std::io::Result<()> {
    std::fs::create_dir_all(to)?;
    for entry in std::fs::read_dir(from)? {
        let entry = entry?;
        let src = entry.path();
        let dst = to.join(entry.file_name());
        if src.is_dir() {
            copy_dir(&src, &dst)?;
        } else {
            std::fs::copy(&src, &dst)?;
        }
    }
    Ok(())
}

/// 导出/导入明细的落盘目录：库文件旁边的 exports\
pub fn exports_dir(db: &Path) -> PathBuf {
    db.parent()
        .map(|p| p.join("exports"))
        .unwrap_or_else(|| PathBuf::from("exports"))
}

/// 按类别分文件夹存放：exports\安全日志、exports\违约处罚单、exports\检查记录、exports\基础数据
/// 用户要的是「打开一个文件夹就能按业务分堆」，所以每类一个子目录，导出前先建好。
pub fn export_dir(db: &Path, category: &str) -> PathBuf {
    let dir = exports_dir(db).join(category);
    let _ = std::fs::create_dir_all(&dir);
    dir
}

/// 时间戳（毫秒级），给导出/报告文件名用，不引第三方时间库
pub fn stamp() -> String {
    let ms = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis())
        .unwrap_or(0);
    format!("{ms}")
}

/* ============================ 结构 ============================ */

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BasicPack {
    #[serde(default = "default_version")]
    pub version: u32,
    /// 备注，随便写，导入时不看
    #[serde(default)]
    pub note: String,
    pub projects: Vec<ProjectPack>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ProjectPack {
    /// 工程编号：唯一键，必填
    pub code: String,
    #[serde(default)]
    pub name: String,
    #[serde(default)]
    pub category: String,
    #[serde(default)]
    pub address: String,
    #[serde(default)]
    pub owner_org: String,
    #[serde(default)]
    pub contractor_org: String,
    #[serde(default)]
    pub supervisor_org: String,
    #[serde(default)]
    pub start_date: String,
    #[serde(default)]
    pub end_date: String,
    #[serde(default)]
    pub status: String,
    #[serde(default)]
    pub build_area: Option<f64>,
    #[serde(default)]
    pub invest_wan: Option<f64>,
    #[serde(default)]
    pub permit_no: String,
    /// 不写则保持原状（新建默认在用）
    #[serde(default)]
    pub archived: Option<bool>,
    /* v27 工程概况相关字段：不写则保持原状，写了才覆盖 */
    #[serde(default)]
    pub survey_org: Option<String>,
    #[serde(default)]
    pub design_org: Option<String>,
    #[serde(default)]
    pub unit_count: Option<i64>,
    #[serde(default)]
    pub structure_types: Option<String>,
    #[serde(default)]
    pub site_area: Option<f64>,
    #[serde(default)]
    pub safety_cost: Option<f64>,
    #[serde(default)]
    pub contract_scope: Option<String>,
    #[serde(default)]
    pub floors_above: Option<i64>,
    #[serde(default)]
    pub floors_below: Option<i64>,
    #[serde(default)]
    pub orgs: Vec<OrgPack>,
    #[serde(default)]
    pub persons: Vec<PersonPack>,
    #[serde(default)]
    pub crews: Vec<CrewPack>,
    #[serde(default)]
    pub locations: Vec<LocationPack>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct OrgPack {
    pub name: String,
    #[serde(default)]
    pub kind: String,
    #[serde(default)]
    pub contact: String,
    #[serde(default)]
    pub phone: String,
    #[serde(default)]
    pub qualification: String,
    #[serde(default)]
    pub license_no: String,
    #[serde(default)]
    pub license_expire: String,
    /// 业务范围（如「商品混凝土、砂浆供应」）
    #[serde(default)]
    pub business_scope: String,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PersonPack {
    pub name: String,
    /// 所属单位名称（不是 id），导入时自动换算
    #[serde(default)]
    pub org_name: String,
    #[serde(default)]
    pub role: String,
    #[serde(default)]
    pub phone: String,
    /// 身份证号码
    #[serde(default)]
    pub id_card_no: String,
    /// 身份证地址
    #[serde(default)]
    pub id_address: String,
    /// 年龄：不写或写 0 表示保留原值
    #[serde(default)]
    pub age: Option<i64>,
    /// 民族
    #[serde(default)]
    pub ethnicity: String,
    #[serde(default)]
    pub cert_type: String,
    #[serde(default)]
    pub cert_no: String,
    #[serde(default)]
    pub cert_expire: String,
    #[serde(default)]
    pub trade: String,
    #[serde(default)]
    pub entry_date: String,
    #[serde(default)]
    pub status: String,
    /// 归口部门（与机构图部门名对齐；空 = 按岗位归口推断）
    #[serde(default)]
    pub dept: String,
    /// 归口部门 id（org_dept.id）；导出包里有就优先按 id 归口
    #[serde(default)]
    pub dept_id: String,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CrewPack {
    pub name: String,
    /// 班组类别/工种，如 木工、钢筋工、架子工
    #[serde(default)]
    pub trade: String,
    /// 所属单位名称（不是 id），导入时自动换算
    #[serde(default)]
    pub org_name: String,
    /// 班组负责人
    #[serde(default)]
    pub leader: String,
    /// 负责人电话
    #[serde(default)]
    pub phone: String,
    /// 当前总人数：不写或写 0 表示保留原值
    #[serde(default)]
    pub headcount: Option<i64>,
    #[serde(default)]
    pub entry_date: String,
    #[serde(default)]
    pub status: String,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LocationPack {
    /// 层级路径，用 `/` 分隔：`1#楼/三层/东侧作业面`
    pub path: String,
    /// 只作用于路径最后一级
    #[serde(default)]
    pub kind: String,
}

/// 导入结果：新建 / 更新 / 命中已有 各多少，哪里有问题
#[derive(Debug, Clone, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ImportReport {
    pub dry_run: bool,
    pub projects_created: i64,
    pub projects_updated: i64,
    pub orgs_created: i64,
    pub orgs_updated: i64,
    pub persons_created: i64,
    pub persons_updated: i64,
    pub crews_created: i64,
    pub crews_updated: i64,
    pub locations_created: i64,
    pub locations_matched: i64,
    /// 逐条问题说明；有内容不代表整包失败，其余条目照常写入
    pub errors: Vec<String>,
}

impl ImportReport {
    /// 给命令行/界面用的一句话总结
    pub fn summary(&self) -> String {
        format!(
            "工程 +{} ~{}｜单位 +{} ~{}｜班组 +{} ~{}｜人员 +{} ~{}｜部位 +{} ={}",
            self.projects_created,
            self.projects_updated,
            self.orgs_created,
            self.orgs_updated,
            self.crews_created,
            self.crews_updated,
            self.persons_created,
            self.persons_updated,
            self.locations_created,
            self.locations_matched
        )
    }
}

/* ============================ 导出 ============================ */

/// 把整库基础数据导成包（含已归档工程，`archived` 原样带出）
pub fn export(conn: &Connection) -> Result<BasicPack> {
    let mut projects = Vec::new();
    for project in repo::list_projects(conn)? {
        let orgs = basic::list_orgs(conn, &project.id)?
            .into_iter()
            .map(|o| OrgPack {
                name: o.name,
                kind: o.kind,
                contact: o.contact,
                phone: o.phone,
                qualification: o.qualification,
                license_no: o.license_no,
                license_expire: o.license_expire,
                business_scope: o.business_scope,
            })
            .collect::<Vec<_>>();

        // 人员里的 org_id 换成单位名称，人工/agent 看一眼就知道是谁的人
        let org_names = basic::list_orgs(conn, &project.id)?;
        let name_of = |id: &Option<String>| -> String {
            id.as_deref()
                .and_then(|id| org_names.iter().find(|o| o.id == id).map(|o| o.name.clone()))
                .unwrap_or_default()
        };
        let persons = basic::list_persons(conn, &project.id)?
            .into_iter()
            .map(|p| PersonPack {
                name: p.name,
                org_name: name_of(&p.org_id),
                role: p.role,
                phone: p.phone,
                id_card_no: p.id_card_no,
                id_address: p.id_address,
                age: Some(p.age),
                ethnicity: p.ethnicity,
                cert_type: p.cert_type,
                cert_no: p.cert_no,
                cert_expire: p.cert_expire,
                trade: p.trade,
                entry_date: p.entry_date,
                status: p.status,
                dept: p.dept,
                dept_id: p.dept_id,
            })
            .collect::<Vec<_>>();

        let locations = basic::list_locations(conn, &project.id)?
            .into_iter()
            .map(|l| LocationPack {
                path: location_path(conn, &l),
                kind: l.kind,
            })
            .collect::<Vec<_>>();

        let crews = basic::list_crews(conn, &project.id)?
            .into_iter()
            .map(|c| CrewPack {
                name: c.name,
                trade: c.trade,
                org_name: name_of(&c.org_id),
                leader: c.leader,
                phone: c.phone,
                headcount: Some(c.headcount),
                entry_date: c.entry_date,
                status: c.status,
            })
            .collect::<Vec<_>>();

        projects.push(ProjectPack {
            code: project.code,
            name: project.name,
            category: project.category,
            address: project.address,
            owner_org: project.owner_org,
            contractor_org: project.contractor_org,
            supervisor_org: project.supervisor_org,
            start_date: project.start_date,
            end_date: project.end_date,
            status: project.status,
            build_area: Some(project.build_area),
            invest_wan: Some(project.invest_wan),
            permit_no: project.permit_no,
            archived: Some(project.archived),
            survey_org: Some(project.survey_org),
            design_org: Some(project.design_org),
            unit_count: Some(project.unit_count),
            structure_types: Some(project.structure_types),
            site_area: Some(project.site_area),
            safety_cost: Some(project.safety_cost),
            contract_scope: Some(project.contract_scope),
            floors_above: Some(project.floors_above),
            floors_below: Some(project.floors_below),
            orgs,
            persons,
            crews,
            locations,
        });
    }

    Ok(BasicPack {
        version: PACK_VERSION,
        note: "UrbanSafe 基础数据交换包；按自然键合并导入，留空即不改".into(),
        projects,
    })
}

/// 部位从根到当前节点的名称路径
fn location_path(conn: &Connection, loc: &Location) -> String {
    let mut names = vec![loc.name.clone()];
    let mut cursor = loc.parent_id.clone();
    let mut guard = 0;
    while let Some(parent_id) = cursor {
        guard += 1;
        if guard > 32 {
            break;
        }
        let parent: Option<(String, Option<String>)> = conn
            .query_row(
                "SELECT name, parent_id FROM location WHERE id = ?1",
                params![parent_id],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )
            .optional()
            .unwrap_or(None);
        match parent {
            Some((name, next)) => {
                names.push(name);
                cursor = next;
            }
            None => break,
        }
    }
    names.reverse();
    names.join("/")
}

/// 导出为格式化 JSON 文本
pub fn export_json(conn: &Connection) -> Result<String> {
    let pack = export(conn)?;
    serde_json::to_string_pretty(&pack)
        .map_err(|e| AppError::Invalid(format!("导出序列化失败：{e}")))
}

/* ============================ 导入 ============================ */

/// 合并导入：按自然键 upsert，空字段不覆盖。`dry_run` 只算不落库。
pub fn import_json(conn: &Connection, json: &str, dry_run: bool) -> Result<ImportReport> {
    let pack: BasicPack = serde_json::from_str(json)
        .map_err(|e| AppError::Invalid(format!("JSON 解析失败：{e}（请看 docs/基础数据导入格式.md）")))?;

    let tx = conn.unchecked_transaction()?;
    let mut report = ImportReport {
        dry_run,
        ..Default::default()
    };

    for (idx, p) in pack.projects.iter().enumerate() {
        let tag = format!("第 {} 条工程", idx + 1);
        let code = p.code.trim();
        if code.is_empty() {
            report.errors.push(format!("{tag}没有 code（工程编号），已跳过"));
            continue;
        }

        let project_id = match find_project_by_code(&tx, code)? {
            Some(existing) => {
                let merged = ProjectInput {
                    id: Some(existing.id.clone()),
                    name: pick(&p.name, &existing.name).to_string(),
                    code: code.to_string(),
                    category: pick(&p.category, &existing.category).to_string(),
                    address: pick(&p.address, &existing.address).to_string(),
                    owner_org: pick(&p.owner_org, &existing.owner_org).to_string(),
                    contractor_org: pick(&p.contractor_org, &existing.contractor_org).to_string(),
                    supervisor_org: pick(&p.supervisor_org, &existing.supervisor_org).to_string(),
                    owner_org_id: existing.owner_org_id.clone(),
                    contractor_org_id: existing.contractor_org_id.clone(),
                    supervisor_org_id: existing.supervisor_org_id.clone(),
                    start_date: pick(&p.start_date, &existing.start_date).to_string(),
                    end_date: pick(&p.end_date, &existing.end_date).to_string(),
                    status: pick(&p.status, &existing.status).to_string(),
                    build_area: p.build_area.unwrap_or(existing.build_area),
                    invest_wan: p.invest_wan.unwrap_or(existing.invest_wan),
                    permit_no: pick(&p.permit_no, &existing.permit_no).to_string(),
                    survey_org: p
                        .survey_org
                        .clone()
                        .unwrap_or_else(|| existing.survey_org.clone()),
                    design_org: p
                        .design_org
                        .clone()
                        .unwrap_or_else(|| existing.design_org.clone()),
                    unit_count: p.unit_count.unwrap_or(existing.unit_count),
                    structure_types: p
                        .structure_types
                        .clone()
                        .unwrap_or_else(|| existing.structure_types.clone()),
                    site_area: p.site_area.unwrap_or(existing.site_area),
                    safety_cost: p.safety_cost.unwrap_or(existing.safety_cost),
                    contract_scope: p
                        .contract_scope
                        .clone()
                        .unwrap_or_else(|| existing.contract_scope.clone()),
                    floors_above: p.floors_above.unwrap_or(existing.floors_above),
                    floors_below: p.floors_below.unwrap_or(existing.floors_below),
                };
                basic::save_project(&tx, &merged)?;
                report.projects_updated += 1;
                existing.id
            }
            None => {
                let input = ProjectInput {
                    id: None,
                    name: if p.name.trim().is_empty() {
                        code.to_string()
                    } else {
                        p.name.clone()
                    },
                    code: code.to_string(),
                    category: p.category.clone(),
                    address: p.address.clone(),
                    owner_org: p.owner_org.clone(),
                    contractor_org: p.contractor_org.clone(),
                    supervisor_org: p.supervisor_org.clone(),
                    owner_org_id: String::new(),
                    contractor_org_id: String::new(),
                    supervisor_org_id: String::new(),
                    start_date: p.start_date.clone(),
                    end_date: p.end_date.clone(),
                    status: if p.status.trim().is_empty() {
                        "在建".into()
                    } else {
                        p.status.clone()
                    },
                    build_area: p.build_area.unwrap_or(0.0),
                    invest_wan: p.invest_wan.unwrap_or(0.0),
                    permit_no: p.permit_no.clone(),
                    survey_org: p.survey_org.clone().unwrap_or_default(),
                    design_org: p.design_org.clone().unwrap_or_default(),
                    unit_count: p.unit_count.unwrap_or(0),
                    structure_types: p.structure_types.clone().unwrap_or_default(),
                    site_area: p.site_area.unwrap_or(0.0),
                    safety_cost: p.safety_cost.unwrap_or(0.0),
                    contract_scope: p.contract_scope.clone().unwrap_or_default(),
                    floors_above: p.floors_above.unwrap_or(0),
                    floors_below: p.floors_below.unwrap_or(0),
                };
                let created = basic::save_project(&tx, &input)?;
                report.projects_created += 1;
                created.id
            }
        };

        // 归档状态单独处理（save_project 不碰这一列）
        if let Some(archived) = p.archived {
            basic::archive_project(&tx, &project_id, archived)?;
        }

        /* ---- 单位 ---- */
        for o in &p.orgs {
            let name = o.name.trim();
            if name.is_empty() {
                report.errors.push(format!("工程 {code}：有一条单位没有 name，已跳过"));
                continue;
            }
            match find_org_id(&tx, &project_id, name)? {
                Some(id) => {
                    let old = basic::list_orgs(&tx, &project_id)?
                        .into_iter()
                        .find(|x| x.id == id)
                        .ok_or_else(|| AppError::NotFound("单位消失".into()))?;
                    basic::save_org(
                        &tx,
                        &OrgInput {
                            id: Some(id),
                            project_id: project_id.clone(),
                            name: name.to_string(),
                            kind: pick(&o.kind, &old.kind).to_string(),
                            contact: pick(&o.contact, &old.contact).to_string(),
                            phone: pick(&o.phone, &old.phone).to_string(),
                            qualification: pick(&o.qualification, &old.qualification).to_string(),
                            license_no: pick(&o.license_no, &old.license_no).to_string(),
                            license_expire: pick(&o.license_expire, &old.license_expire).to_string(),
                            business_scope: pick(&o.business_scope, &old.business_scope).to_string(),
                        },
                    )?;
                    report.orgs_updated += 1;
                }
                None => {
                    basic::save_org(
                        &tx,
                        &OrgInput {
                            id: None,
                            project_id: project_id.clone(),
                            name: name.to_string(),
                            kind: o.kind.clone(),
                            contact: o.contact.clone(),
                            phone: o.phone.clone(),
                            qualification: o.qualification.clone(),
                            license_no: o.license_no.clone(),
                            license_expire: o.license_expire.clone(),
                            business_scope: o.business_scope.clone(),
                        },
                    )?;
                    report.orgs_created += 1;
                }
            }
        }

        /* ---- 人员 ---- */
        for per in &p.persons {
            let name = per.name.trim();
            if name.is_empty() {
                report.errors.push(format!("工程 {code}：有一条人员没有 name，已跳过"));
                continue;
            }
            // orgName → orgId；没匹配到就置空，不阻断
            let org_id = if per.org_name.trim().is_empty() {
                None
            } else {
                let found = find_org_id(&tx, &project_id, per.org_name.trim())?;
                if found.is_none() {
                    report
                        .errors
                        .push(format!("人员 {name}：单位「{}」在该工程里没找到，按无单位导入", per.org_name.trim()));
                }
                found
            };

            match find_person(&tx, &project_id, name, per.cert_no.trim())? {
                Some(old) => {
                    basic::save_person(
                        &tx,
                        &PersonInput {
                            id: Some(old.id),
                            project_id: project_id.clone(),
                            org_id: org_id.or(old.org_id),
                            name: name.to_string(),
                            role: pick(&per.role, &old.role).to_string(),
                            phone: pick(&per.phone, &old.phone).to_string(),
                            id_card_no: pick(&per.id_card_no, &old.id_card_no).to_string(),
                            id_address: pick(&per.id_address, &old.id_address).to_string(),
                            // 年龄写 0 或省略都当成「不动」
                            age: per.age.filter(|n| *n > 0).unwrap_or(old.age),
                            ethnicity: pick(&per.ethnicity, &old.ethnicity).to_string(),
                            cert_type: pick(&per.cert_type, &old.cert_type).to_string(),
                            cert_no: pick(&per.cert_no, &old.cert_no).to_string(),
                            cert_expire: pick(&per.cert_expire, &old.cert_expire).to_string(),
                            trade: pick(&per.trade, &old.trade).to_string(),
                            entry_date: pick(&per.entry_date, &old.entry_date).to_string(),
                            status: pick(&per.status, &old.status).to_string(),
                            dept: pick(&per.dept, &old.dept).to_string(),
                            dept_id: pick(&per.dept_id, &old.dept_id).to_string(),
                        },
                    )?;
                    report.persons_updated += 1;
                }
                None => {
                    basic::save_person(
                        &tx,
                        &PersonInput {
                            id: None,
                            project_id: project_id.clone(),
                            org_id,
                            name: name.to_string(),
                            role: per.role.clone(),
                            phone: per.phone.clone(),
                            id_card_no: per.id_card_no.clone(),
                            id_address: per.id_address.clone(),
                            age: per.age.unwrap_or(0),
                            ethnicity: per.ethnicity.clone(),
                            cert_type: per.cert_type.clone(),
                            cert_no: per.cert_no.clone(),
                            cert_expire: per.cert_expire.clone(),
                            trade: per.trade.clone(),
                            entry_date: per.entry_date.clone(),
                            status: if per.status.trim().is_empty() {
                                "在场".into()
                            } else {
                                per.status.clone()
                            },
                            dept: per.dept.trim().to_string(),
                            dept_id: per.dept_id.trim().to_string(),
                        },
                    )?;
                    report.persons_created += 1;
                }
            }
        }

        /* ---- 作业班组 ---- */
        for c in &p.crews {
            let name = c.name.trim();
            if name.is_empty() {
                report.errors.push(format!("工程 {code}：有一个班组没有 name，已跳过"));
                continue;
            }
            // orgName → orgId；没匹配到就置空，不阻断
            let org_id = if c.org_name.trim().is_empty() {
                None
            } else {
                let found = find_org_id(&tx, &project_id, c.org_name.trim())?;
                if found.is_none() {
                    report.errors.push(format!(
                        "班组 {name}：单位「{}」在该工程里没找到，按未指定单位导入",
                        c.org_name.trim()
                    ));
                }
                found
            };

            match find_crew(&tx, &project_id, name, org_id.as_deref())? {
                Some((old_id, old)) => {
                    basic::save_crew(
                        &tx,
                        &CrewInput {
                            id: Some(old_id),
                            project_id: project_id.clone(),
                            name: name.to_string(),
                            trade: pick(&c.trade, &old.trade).to_string(),
                            org_id: org_id.or(old.org_id),
                            leader: pick(&c.leader, &old.leader).to_string(),
                            phone: pick(&c.phone, &old.phone).to_string(),
                            // 人数写 0 或省略都当成「不动」，避免导入时把在册人数清零
                            headcount: c.headcount.filter(|n| *n > 0).unwrap_or(old.headcount),
                            entry_date: pick(&c.entry_date, &old.entry_date).to_string(),
                            status: pick(&c.status, &old.status).to_string(),
                        },
                    )?;
                    report.crews_updated += 1;
                }
                None => {
                    basic::save_crew(
                        &tx,
                        &CrewInput {
                            id: None,
                            project_id: project_id.clone(),
                            name: name.to_string(),
                            trade: c.trade.clone(),
                            org_id,
                            leader: c.leader.clone(),
                            phone: c.phone.clone(),
                            headcount: c.headcount.unwrap_or(0),
                            entry_date: c.entry_date.clone(),
                            status: if c.status.trim().is_empty() {
                                "在场".into()
                            } else {
                                c.status.clone()
                            },
                        },
                    )?;
                    report.crews_created += 1;
                }
            }
        }

        /* ---- 部位（按路径逐级补建） ---- */
        for l in &p.locations {
            let path = l.path.trim().trim_matches('/');
            if path.is_empty() {
                report.errors.push(format!("工程 {code}：有一条部位没有 path，已跳过"));
                continue;
            }
            let mut parent: Option<String> = None;
            let nodes: Vec<&str> = path.split('/').map(|s| s.trim()).filter(|s| !s.is_empty()).collect();
            for (i, node) in nodes.iter().enumerate() {
                let is_last = i + 1 == nodes.len();
                let existing = find_location(&tx, &project_id, parent.as_deref(), node)?;
                match existing {
                    Some(id) => {
                        if is_last && !l.kind.trim().is_empty() {
                            basic::save_location(
                                &tx,
                                &LocationInput {
                                    id: Some(id.clone()),
                                    project_id: project_id.clone(),
                                    parent_id: parent.clone(),
                                    name: node.to_string(),
                                    kind: l.kind.clone(),
                                },
                            )?;
                        }
                        parent = Some(id);
                        if is_last {
                            report.locations_matched += 1;
                        }
                    }
                    None => {
                        let created = basic::save_location(
                            &tx,
                            &LocationInput {
                                id: None,
                                project_id: project_id.clone(),
                                parent_id: parent.clone(),
                                name: node.to_string(),
                                kind: if is_last { l.kind.clone() } else { String::new() },
                            },
                        )?;
                        report.locations_created += 1;
                        parent = Some(created.id);
                    }
                }
            }
        }
    }

    if dry_run {
        tx.rollback()?;
    } else {
        tx.commit()?;
    }
    Ok(report)
}

/// 空值不覆盖：pack 里留空就沿用库里原值
fn pick<'a>(incoming: &'a str, current: &'a str) -> &'a str {
    if incoming.trim().is_empty() {
        current
    } else {
        incoming
    }
}

fn find_project_by_code(conn: &Connection, code: &str) -> Result<Option<Project>> {
    let id: Option<String> = conn
        .query_row("SELECT id FROM project WHERE code = ?1", params![code], |r| r.get(0))
        .optional()?;
    match id {
        Some(id) => repo::find_project(conn, &id),
        None => Ok(None),
    }
}

fn find_org_id(conn: &Connection, project_id: &str, name: &str) -> Result<Option<String>> {
    Ok(conn
        .query_row(
            "SELECT id FROM org WHERE project_id = ?1 AND name = ?2 LIMIT 1",
            params![project_id, name],
            |r| r.get(0),
        )
        .optional()?)
}

fn find_person(conn: &Connection, project_id: &str, name: &str, cert_no: &str) -> Result<Option<Person>> {
    let sql = if cert_no.is_empty() {
        "SELECT id, project_id, org_id, name, role, phone, id_card_no, id_address, age, ethnicity, \
         cert_type, cert_no, cert_expire, trade, entry_date, status, dept, dept_id \
         FROM person WHERE project_id = ?1 AND name = ?2 LIMIT 1"
    } else {
        "SELECT id, project_id, org_id, name, role, phone, id_card_no, id_address, age, ethnicity, \
         cert_type, cert_no, cert_expire, trade, entry_date, status, dept, dept_id \
         FROM person WHERE project_id = ?1 AND name = ?2 AND cert_no = ?3 LIMIT 1"
    };
    let map = |r: &rusqlite::Row<'_>| -> rusqlite::Result<Person> {
        Ok(Person {
            id: r.get(0)?,
            project_id: r.get(1)?,
            org_id: r.get(2)?,
            name: r.get(3)?,
            role: r.get(4)?,
            phone: r.get(5)?,
            id_card_no: r.get(6)?,
            id_address: r.get(7)?,
            age: r.get(8)?,
            ethnicity: r.get(9)?,
            cert_type: r.get(10)?,
            cert_no: r.get(11)?,
            cert_expire: r.get(12)?,
            trade: r.get(13)?,
            entry_date: r.get(14)?,
            status: r.get(15)?,
            dept: r.get(16)?,
            dept_id: r.get(17)?,
        })
    };
    let found = if cert_no.is_empty() {
        conn.query_row(sql, params![project_id, name], map).optional()?
    } else {
        conn.query_row(sql, params![project_id, name, cert_no], map).optional()?
    };
    Ok(found)
}

/// 班组按「工程内名称」匹配；写了单位名称时再要求单位一致，
/// 这样同一个劳务公司下的「木工班」和另一家公司下的「木工班」不会被并成一条。
///
/// 例外：库里同名班组还没挂单位（org_id 为空）时，认领这一条并把单位补上，
/// 而不是新建一条——先录班组、后补单位是常见顺序，不能让台账出现重名两条。
fn find_crew(
    conn: &Connection,
    project_id: &str,
    name: &str,
    org_id: Option<&str>,
) -> Result<Option<(String, Crew)>> {
    let cols = "id, project_id, name, trade, org_id, leader, phone, headcount, entry_date, status";
    let sql = match org_id {
        Some(_) => format!(
            "SELECT {cols} FROM crew WHERE project_id = ?1 AND name = ?2 AND org_id = ?3 LIMIT 1"
        ),
        None => format!("SELECT {cols} FROM crew WHERE project_id = ?1 AND name = ?2 LIMIT 1"),
    };
    let map = |r: &rusqlite::Row<'_>| -> rusqlite::Result<Crew> {
        Ok(Crew {
            id: r.get(0)?,
            project_id: r.get(1)?,
            name: r.get(2)?,
            trade: r.get(3)?,
            org_id: r.get(4)?,
            leader: r.get(5)?,
            phone: r.get(6)?,
            headcount: r.get(7)?,
            entry_date: r.get(8)?,
            status: r.get(9)?,
        })
    };
    let found = match org_id {
        Some(oid) => {
            let exact = conn
                .query_row(&sql, params![project_id, name, oid], map)
                .optional()?;
            match exact {
                Some(c) => Some(c),
                None => {
                    let adopt = format!(
                        "SELECT {cols} FROM crew WHERE project_id = ?1 AND name = ?2 \
                         AND org_id IS NULL LIMIT 1"
                    );
                    conn.query_row(&adopt, params![project_id, name], map)
                        .optional()?
                }
            }
        }
        None => conn
            .query_row(&sql, params![project_id, name], map)
            .optional()?,
    };
    Ok(found.map(|c| (c.id.clone(), c)))
}

fn find_location(
    conn: &Connection,
    project_id: &str,
    parent_id: Option<&str>,
    name: &str,
) -> Result<Option<String>> {
    let found: Option<String> = match parent_id {
        Some(pid) => conn
            .query_row(
                "SELECT id FROM location WHERE project_id = ?1 AND parent_id = ?2 AND name = ?3 LIMIT 1",
                params![project_id, pid, name],
                |r| r.get(0),
            )
            .optional()?,
        None => conn
            .query_row(
                "SELECT id FROM location WHERE project_id = ?1 AND parent_id IS NULL AND name = ?2 LIMIT 1",
                params![project_id, name],
                |r| r.get(0),
            )
            .optional()?,
    };
    Ok(found)
}

/// 新建工程时用的默认 id 前缀（供 CLI 直接建空库时调用）
#[allow(dead_code)]
pub fn new_project_id() -> String {
    new_id("prj")
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::db::open_in_memory;

    const PACK: &str = r#"{
      "version": 1,
      "note": "测试包",
      "projects": [
        {
          "code": "T-001",
          "name": "导入测试工程",
          "category": "房屋建筑",
          "buildArea": 12000,
          "investWan": 5600,
          "permitNo": "测施许001",
          "orgs": [
            { "name": "中国五冶集团", "kind": "施工", "qualification": "总承包特级" }
          ],
          "persons": [
            { "name": "王建国", "orgName": "中国五冶集团", "role": "安全经理", "certType": "安全生产考核合格证（B证）", "certNo": "川建安B2026001",
              "idCardNo": "510902199208120011", "idAddress": "四川省示例市船山区育才路", "age": 34, "ethnicity": "汉族" }
          ],
          "locations": [
            { "path": "1#楼/三层/东侧作业面", "kind": "部位" }
          ],
          "crews": [
            { "name": "木工一班", "trade": "木工", "orgName": "中国五冶集团", "leader": "张伟",
              "phone": "13900001234", "headcount": 18, "entryDate": "2026-04-08", "status": "在场" },
            { "name": "钢筋班", "trade": "钢筋工", "leader": "王海涛", "headcount": 12 }
          ]
        }
      ]
    }"#;

    #[test]
    fn import_then_reimport_is_upsert() {
        let conn = open_in_memory().unwrap();
        let before = repo::list_projects(&conn).unwrap().len();

        let report = import_json(&conn, PACK, false).unwrap();
        assert_eq!(report.projects_created, 1);
        assert_eq!(report.orgs_created, 1);
        assert_eq!(report.persons_created, 1);
        assert_eq!(report.crews_created, 2);
        assert_eq!(report.crews_updated, 0);
        assert!(
            report.locations_created >= 2,
            "路径应逐级补建，实际 {}",
            report.locations_created
        );
        assert!(report.errors.is_empty(), "{:?}", report.errors);
        assert_eq!(repo::list_projects(&conn).unwrap().len(), before + 1);

        // 人员单位应已按名称挂到单位上
        let project = find_project_by_code(&conn, "T-001").unwrap().unwrap();
        let persons = basic::list_persons(&conn, &project.id).unwrap();
        assert_eq!(persons.len(), 1);
        assert!(persons[0].org_id.is_some());
        assert_eq!(persons[0].id_card_no, "510902199208120011");
        assert_eq!(persons[0].age, 34);
        assert_eq!(persons[0].ethnicity, "汉族");

        // 再导一次：全部命中，计数为更新/匹配
        let again = import_json(&conn, PACK, false).unwrap();
        assert_eq!(again.projects_created, 0);
        assert_eq!(again.projects_updated, 1);
        assert_eq!(again.orgs_updated, 1);
        assert_eq!(again.persons_updated, 1);
        assert_eq!(again.crews_created, 0);
        assert_eq!(again.crews_updated, 2);
        assert_eq!(again.locations_created, 0);

        // 导出 → 再导入 应完全幂等
        let exported = export_json(&conn).unwrap();
        let third = import_json(&conn, &exported, false).unwrap();
        assert_eq!(third.projects_created, 0);
        assert_eq!(third.persons_created, 0);
        assert_eq!(third.crews_created, 0);
        assert_eq!(third.locations_created, 0);
    }

    #[test]
    fn crew_import_links_org_and_keeps_headcount() {
        let conn = open_in_memory().unwrap();
        import_json(&conn, PACK, false).unwrap();
        let project = find_project_by_code(&conn, "T-001").unwrap().unwrap();

        let crews = basic::list_crews(&conn, &project.id).unwrap();
        let mut joiner = crews.iter().find(|c| c.name == "木工一班").cloned().unwrap();
        assert_eq!(joiner.headcount, 18);
        assert_eq!(joiner.status, "在场");
        assert!(joiner.org_id.is_some(), "orgName 应换算成单位 id");
        // 没写 status 的班组默认「在场」
        let rebar = crews.iter().find(|c| c.name == "钢筋班").unwrap();
        assert_eq!(rebar.status, "在场");

        // 只改负责人电话：人数、单位、类别都不能被清掉
        let patch = r#"{"projects":[{"code":"T-001","crews":[
            {"name":"木工一班","phone":"13900009999"}]}]}"#;
        let report = import_json(&conn, patch, false).unwrap();
        assert_eq!(report.crews_updated, 1);
        assert_eq!(report.crews_created, 0);
        joiner = basic::list_crews(&conn, &project.id)
            .unwrap()
            .into_iter()
            .find(|c| c.name == "木工一班")
            .unwrap();
        assert_eq!(joiner.phone, "13900009999");
        assert_eq!(joiner.headcount, 18, "人数留空不应清零");
        assert!(joiner.org_id.is_some());

        // 单位写错时按未指定单位导入，并给出提示
        let bad = r#"{"projects":[{"code":"T-001","crews":[
            {"name":"架子班","trade":"架子工","orgName":"不存在的劳务公司","headcount":9}]}]}"#;
        let report = import_json(&conn, bad, false).unwrap();
        assert_eq!(report.crews_created, 1);
        assert!(report.errors.iter().any(|e| e.contains("不存在的劳务公司")));
    }

    #[test]
    fn crew_import_adopts_crew_without_org() {
        let conn = open_in_memory().unwrap();
        import_json(&conn, PACK, false).unwrap();
        let project = find_project_by_code(&conn, "T-001").unwrap().unwrap();

        // 先建一个没挂单位的班组（模拟先录班组、后补单位）
        basic::save_crew(
            &conn,
            &CrewInput {
                id: None,
                project_id: project.id.clone(),
                name: "瓦工班".into(),
                trade: "镶贴（瓦工）".into(),
                org_id: None,
                leader: "张文华".into(),
                phone: "13900001111".into(),
                headcount: 12,
                entry_date: "2026-12-03".into(),
                status: "在场".into(),
            },
        )
        .unwrap();

        // 带单位再导一次：应认领原记录、补上单位，而不是新建重名班组
        let patch = r#"{"projects":[{"code":"T-001","crews":[
            {"name":"瓦工班","orgName":"中国五冶集团"}]}]}"#;
        let report = import_json(&conn, patch, false).unwrap();
        assert_eq!(report.crews_created, 0, "不应新建重复班组");
        assert_eq!(report.crews_updated, 1);

        let crews = basic::list_crews(&conn, &project.id).unwrap();
        let adopted: Vec<_> = crews.iter().filter(|c| c.name == "瓦工班").collect();
        assert_eq!(adopted.len(), 1);
        assert!(adopted[0].org_id.is_some(), "单位应被补上");
        assert_eq!(adopted[0].headcount, 12, "人数不应被清掉");
        assert_eq!(adopted[0].phone, "13900001111");
    }

    #[test]
    fn dry_run_leaves_db_untouched() {
        let conn = open_in_memory().unwrap();
        let before = repo::list_projects(&conn).unwrap().len();
        let report = import_json(&conn, PACK, true).unwrap();
        assert!(report.dry_run);
        assert_eq!(report.projects_created, 1);
        assert_eq!(repo::list_projects(&conn).unwrap().len(), before);
    }

    #[test]
    fn empty_fields_do_not_wipe() {
        let conn = open_in_memory().unwrap();
        import_json(&conn, PACK, false).unwrap();

        // 只改名称，其余留空
        let patch = r#"{"projects":[{"code":"T-001","name":"改名后的工程"}]}"#;
        let report = import_json(&conn, patch, false).unwrap();
        assert_eq!(report.projects_updated, 1);
        let project = find_project_by_code(&conn, "T-001").unwrap().unwrap();
        assert_eq!(project.name, "改名后的工程");
        assert_eq!(project.build_area, 12000.0, "留空不应把面积清零");
        assert_eq!(project.permit_no, "测施许001");

        // 人员只改一处时，身份证号、年龄、民族不应被清空
        let patch_person = r#"{"projects":[{"code":"T-001","persons":[
            {"name":"王建国","certNo":"川建安B2026001","role":"安全总监"}]}]}"#;
        import_json(&conn, patch_person, false).unwrap();
        let persons = basic::list_persons(&conn, &project.id).unwrap();
        assert_eq!(persons[0].role, "安全总监");
        assert_eq!(persons[0].id_card_no, "510902199208120011");
        assert_eq!(persons[0].age, 34);
        assert_eq!(persons[0].ethnicity, "汉族");
    }
}