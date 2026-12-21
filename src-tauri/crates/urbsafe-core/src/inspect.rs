//! 检查记录：三张表的共同数据底座
//!
//! 一次检查一条 `inspection`，隐患明细挂在 `hazard`（v16 起与日志立账的隐患同表）：
//!   * 记录表用主表；
//!   * 通知书用主表的受检单位、日期 + 每条隐患的部位与情况；
//!   * 回复单用项目名、日期 + 每条隐患的情况与整改前/后照片。
//!
//! 版式在 `inspectdoc`（Word，按原件模板回填）与 `inspectpdf`（PDF）里。

use rusqlite::{params, Connection};
use serde::{Deserialize, Serialize};

use crate::db::{new_id, AppError, Result};
use crate::models::{
    Inspection, InspectionBootstrap, InspectionHazard, InspectionHazardInput, InspectionInput,
};

/// 检查类型：与记录表顶部那一行一字不差
pub const CHECK_TYPES: [&str; 6] = ["日常", "定期", "经常性", "专项", "季节性", "阶段性"];

/// 检查内容：与记录表里的勾选项一字不差
pub const CHECK_CONTENTS: [&str; 13] = [
    "安全管理",
    "文明施工",
    "脚手架",
    "基坑、基础工程",
    "模板支架",
    "高处作业",
    "施工用电",
    "起重机械",
    "施工机具",
    "起重吊装",
    "道桥施工",
    "地下暗挖",
    "其他",
];

const INSP_COLS: &str = "id, project_id, serial, check_date, check_time, check_types, contents, \
     content_other, org_name, project_name, persons, record_text, opinion, rectify, photos_json, \
     resp_unit, issue_dept, issuer, rectify_days, fine_per_item, verifier, rectifier, supervisor, \
     manager, sig_off";

fn json_vec(s: &str) -> Vec<String> {
    serde_json::from_str(s).unwrap_or_default()
}

fn map_inspection(row: &rusqlite::Row<'_>) -> rusqlite::Result<Inspection> {
    let types: String = row.get(5)?;
    let contents: String = row.get(6)?;
    let persons: String = row.get(10)?;
    let photos: String = row.get(14)?;
    Ok(Inspection {
        id: row.get(0)?,
        project_id: row.get(1)?,
        serial: row.get(2)?,
        check_date: row.get(3)?,
        check_time: row.get(4)?,
        check_types: json_vec(&types),
        contents: json_vec(&contents),
        content_other: row.get(7)?,
        org_name: row.get(8)?,
        project_name: row.get(9)?,
        persons: json_vec(&persons),
        record_text: row.get(11)?,
        opinion: row.get(12)?,
        rectify: row.get(13)?,
        photos: json_vec(&photos),
        resp_unit: row.get(15)?,
        issue_dept: row.get(16)?,
        issuer: row.get(17)?,
        rectify_days: row.get(18)?,
        fine_per_item: row.get(19)?,
        verifier: row.get(20)?,
        rectifier: row.get(21)?,
        supervisor: row.get(22)?,
        manager: row.get(23)?,
        sig_off: row.get(24)?,
        hazards: Vec::new(),
    })
}

fn list_hazards(conn: &Connection, inspection_id: &str) -> Result<Vec<InspectionHazard>> {
    let mut stmt = conn.prepare(
        "SELECT id, inspection_id, sort, location, detail, before_photo, after_photo \
         FROM hazard WHERE inspection_id = ?1 ORDER BY sort ASC",
    )?;
    let rows = stmt.query_map(params![inspection_id], |row| {
        Ok(InspectionHazard {
            id: row.get(0)?,
            inspection_id: row.get(1)?,
            sort: row.get(2)?,
            location: row.get(3)?,
            detail: row.get(4)?,
            before_photo: row.get(5)?,
            after_photo: row.get(6)?,
        })
    })?;
    let mut out = Vec::new();
    for row in rows {
        out.push(row?);
    }
    Ok(out)
}

pub fn list_inspections(conn: &Connection, project_id: &str) -> Result<Vec<Inspection>> {
    let sql = format!(
        "SELECT {INSP_COLS} FROM inspection WHERE project_id = ?1 \
         ORDER BY check_date DESC, serial DESC"
    );
    let mut stmt = conn.prepare(&sql)?;
    let rows = stmt.query_map(params![project_id], map_inspection)?;
    let mut out = Vec::new();
    for row in rows {
        let mut item = row?;
        item.hazards = list_hazards(conn, &item.id)?;
        out.push(item);
    }
    Ok(out)
}

pub fn find_inspection(conn: &Connection, id: &str) -> Result<Inspection> {
    let sql = format!("SELECT {INSP_COLS} FROM inspection WHERE id = ?1");
    let mut item = conn
        .query_row(&sql, params![id], map_inspection)
        .map_err(|e| match e {
            rusqlite::Error::QueryReturnedNoRows => {
                AppError::NotFound("这条检查记录不存在".into())
            }
            other => AppError::Db(other),
        })?;
    item.hazards = list_hazards(conn, id)?;
    Ok(item)
}

/// 编号：JC-AQ-<YYYYMMDD>-NN，同一天从 01 往上顺延
pub fn next_serial(conn: &Connection, project_id: &str, date: &str) -> Result<String> {
    let day = date.replace('-', "");
    let prefix = format!("JC-AQ-{day}-");
    let last: Option<String> = conn
        .query_row(
            "SELECT serial FROM inspection WHERE project_id = ?1 AND serial LIKE ?2 \
             ORDER BY serial DESC LIMIT 1",
            params![project_id, format!("{prefix}%")],
            |row| row.get(0),
        )
        .ok();
    let mut n = last
        .as_deref()
        .and_then(|s| s.rsplit('-').next())
        .and_then(|s| s.parse::<i64>().ok())
        .unwrap_or(0)
        + 1;
    loop {
        let candidate = format!("{prefix}{n:02}");
        let used: i64 = conn.query_row(
            "SELECT COUNT(*) FROM inspection WHERE project_id = ?1 AND serial = ?2",
            params![project_id, candidate],
            |row| row.get(0),
        )?;
        if used == 0 {
            return Ok(candidate);
        }
        n += 1;
    }
}

fn clean_photos(input: &[String], what: &str) -> Result<Vec<String>> {
    let mut out: Vec<String> = Vec::new();
    for p in input {
        let p = p.trim();
        if p.is_empty() {
            continue;
        }
        // 只收 data URL（新上传）或 photos/ 相对路径（已落盘、前端回传）
        if !crate::media::is_photo(p) {
            return Err(AppError::Invalid(format!("{what}格式不对，请重新选择 JPG / PNG 图片")));
        }
        if p.len() > 4_000_000 {
            return Err(AppError::Invalid(format!("{what}太大（超过 4MB），请压缩后再试")));
        }
        out.push(crate::media::store(p));
    }
    Ok(out)
}

fn one_photo(input: &str, what: &str) -> Result<String> {
    let p = input.trim();
    if p.is_empty() {
        return Ok(String::new());
    }
    if !crate::media::is_photo(p) {
        return Err(AppError::Invalid(format!("{what}格式不对，请重新选择 JPG / PNG 图片")));
    }
    if p.len() > 4_000_000 {
        return Err(AppError::Invalid(format!("{what}太大（超过 4MB），请压缩后再试")));
    }
    Ok(crate::media::store(p))
}

fn clean_list(input: &[String], allowed: &[&str]) -> Vec<String> {
    input
        .iter()
        .map(|s| s.trim().to_string())
        .filter(|s| allowed.contains(&s.as_str()))
        .collect()
}

fn clean_persons(input: &[String]) -> Vec<String> {
    input
        .iter()
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
        .collect()
}

fn clean_hazards(input: &[InspectionHazardInput]) -> Result<Vec<InspectionHazardInput>> {
    let mut out = Vec::new();
    for h in input {
        let location = h.location.trim().to_string();
        let detail = h.detail.trim().to_string();
        let before = one_photo(&h.before_photo, "整改前照片")?;
        let after = one_photo(&h.after_photo, "整改后照片")?;
        // 部位、情况、照片全空的条目直接丢掉，不占序号
        if location.is_empty() && detail.is_empty() && before.is_empty() && after.is_empty() {
            continue;
        }
        out.push(InspectionHazardInput {
            id: h.id.clone(),
            location,
            detail,
            before_photo: before,
            after_photo: after,
        });
    }
    Ok(out)
}

pub fn save_inspection(conn: &Connection, input: &InspectionInput) -> Result<Inspection> {
    if input.check_date.trim().is_empty() {
        return Err(AppError::Invalid("先选一下检查日期".into()));
    }
    if input.check_types.is_empty() {
        return Err(AppError::Invalid("「检查类型」至少勾一项".into()));
    }
    let types = clean_list(&input.check_types, &CHECK_TYPES);
    if types.is_empty() {
        return Err(AppError::Invalid("「检查类型」选项不对".into()));
    }
    let contents = clean_list(&input.contents, &CHECK_CONTENTS);
    let photos = clean_photos(&input.photos, "检查过程照片")?;
    let hazards = clean_hazards(&input.hazards)?;

    let project_name = if input.project_name.trim().is_empty() {
        conn.query_row(
            "SELECT name FROM project WHERE id = ?1",
            params![input.project_id],
            |row| row.get::<_, String>(0),
        )
        .unwrap_or_default()
    } else {
        input.project_name.trim().to_string()
    };

    let serial = if input.serial.trim().is_empty() {
        next_serial(conn, &input.project_id, &input.check_date)?
    } else {
        input.serial.trim().to_string()
    };

    let types_json = serde_json::to_string(&types).unwrap_or_else(|_| "[]".into());
    let contents_json = serde_json::to_string(&contents).unwrap_or_else(|_| "[]".into());
    let persons_json =
        serde_json::to_string(&clean_persons(&input.persons)).unwrap_or_else(|_| "[]".into());
    let photos_json = serde_json::to_string(&photos).unwrap_or_else(|_| "[]".into());

    let tx = conn.unchecked_transaction()?;
    let id = match input.id.as_deref() {
        Some(id) if !id.is_empty() => {
            let clash: i64 = tx.query_row(
                "SELECT COUNT(*) FROM inspection WHERE project_id = ?1 AND serial = ?2 \
                 AND id <> ?3",
                params![input.project_id, serial, id],
                |row| row.get(0),
            )?;
            if clash > 0 {
                return Err(AppError::Invalid(format!("编号「{serial}」已经被别的记录占用")));
            }
            let affected = tx.execute(
                "UPDATE inspection SET serial = ?2, check_date = ?3, check_time = ?4, \
                 check_types = ?5, contents = ?6, content_other = ?7, org_name = ?8, \
                 project_name = ?9, persons = ?10, record_text = ?11, opinion = ?12, \
                 rectify = ?13, photos_json = ?14, resp_unit = ?15, issue_dept = ?16, \
                 issuer = ?17, rectify_days = ?18, fine_per_item = ?19, verifier = ?20, \
                 rectifier = ?21, supervisor = ?22, manager = ?23, sig_off = ?24, \
                 updated_at = datetime('now','localtime') WHERE id = ?1",
                params![
                    id,
                    serial,
                    input.check_date,
                    input.check_time,
                    types_json,
                    contents_json,
                    input.content_other.trim(),
                    input.org_name.trim(),
                    project_name,
                    persons_json,
                    input.record_text,
                    input.opinion,
                    input.rectify,
                    photos_json,
                    input.resp_unit.trim(),
                    input.issue_dept.trim(),
                    input.issuer.trim(),
                    input.rectify_days.max(0),
                    input.fine_per_item.max(0),
                    input.verifier.trim(),
                    input.rectifier.trim(),
                    input.supervisor.trim(),
                    input.manager.trim(),
                    input.sig_off,
                ],
            )?;
            if affected == 0 {
                return Err(AppError::NotFound("这条检查记录已经被删掉了".into()));
            }
            id.to_string()
        }
        _ => {
            let id = new_id("ins");
            tx.execute(
                "INSERT INTO inspection (id, project_id, serial, check_date, check_time, \
                 check_types, contents, content_other, org_name, project_name, persons, \
                 record_text, opinion, rectify, photos_json, resp_unit, issue_dept, issuer, \
                 rectify_days, fine_per_item, verifier, rectifier, supervisor, manager, sig_off) \
                 VALUES (?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,?11,?12,?13,?14,?15,?16,?17,?18,?19,?20,\
                 ?21,?22,?23,?24,?25)",
                params![
                    id,
                    input.project_id,
                    serial,
                    input.check_date,
                    input.check_time,
                    types_json,
                    contents_json,
                    input.content_other.trim(),
                    input.org_name.trim(),
                    project_name,
                    persons_json,
                    input.record_text,
                    input.opinion,
                    input.rectify,
                    photos_json,
                    input.resp_unit.trim(),
                    input.issue_dept.trim(),
                    input.issuer.trim(),
                    input.rectify_days.max(0),
                    input.fine_per_item.max(0),
                    input.verifier.trim(),
                    input.rectifier.trim(),
                    input.supervisor.trim(),
                    input.manager.trim(),
                    input.sig_off,
                ],
            )?;
            id
        }
    };

    // 隐患明细按 id 原地更新：行的 id 必须跨保存保持不变，
    // 否则「隐患台账」点出来的整改状态（v13 挂在同一行上）每次保存检查记录就被冲掉。
    // 界面上删掉的条目才真删；没带 id 的是新加的一条。
    let keep: Vec<String> = hazards
        .iter()
        .filter_map(|h| h.id.clone().filter(|id| !id.trim().is_empty()))
        .collect();
    let existing: Vec<String> = {
        let mut stmt = tx.prepare("SELECT id FROM hazard WHERE inspection_id = ?1")?;
        let ids = stmt
            .query_map(params![id], |row| row.get::<_, String>(0))?
            .collect::<rusqlite::Result<Vec<_>>>()?;
        ids
    };
    for old in existing.iter().filter(|old| !keep.contains(old)) {
        tx.execute("DELETE FROM hazard WHERE id = ?1", params![old])?;
    }
    for (i, h) in hazards.iter().enumerate() {
        let sort = i as i64;
        match h.id.as_deref().filter(|x| !x.trim().is_empty()) {
            Some(hid) if existing.iter().any(|e| e == hid) => {
                tx.execute(
                    "UPDATE hazard SET sort = ?2, location = ?3, detail = ?4, \
                     before_photo = ?5, after_photo = ?6 WHERE id = ?1",
                    params![hid, sort, h.location, h.detail, h.before_photo, h.after_photo],
                )?;
            }
            _ => {
                tx.execute(
                    "INSERT INTO hazard (id, project_id, inspection_id, source, source_id, \
                     source_date, sort, location, detail, before_photo, after_photo) \
                     VALUES (?1,?2,?3,'inspection','',?4,?5,?6,?7,?8,?9)",
                    params![
                        new_id("haz"),
                        input.project_id,
                        id,
                        input.check_date,
                        sort,
                        h.location,
                        h.detail,
                        h.before_photo,
                        h.after_photo
                    ],
                )?;
            }
        }
    }
    tx.commit()?;

    find_inspection(conn, &id)
}

pub fn delete_inspection(conn: &Connection, id: &str) -> Result<()> {
    conn.execute("DELETE FROM hazard WHERE inspection_id = ?1", params![id])?;
    let affected = conn.execute("DELETE FROM inspection WHERE id = ?1", params![id])?;
    if affected == 0 {
        return Err(AppError::NotFound("这条检查记录已经被删掉了".into()));
    }
    Ok(())
}

/// 界面首屏：工程名、单位、人员、部位候选 + 已有记录
pub fn bootstrap(conn: &Connection, today: &str) -> Result<InspectionBootstrap> {
    let project = crate::repo::current_project(conn)?;
    let seed = crate::defaults::seed(conn, &project.id)?;
    let org_name = if seed.contractor_org.trim().is_empty() {
        seed.org_options.first().cloned().unwrap_or_default()
    } else {
        seed.contractor_org.clone()
    };

    Ok(InspectionBootstrap {
        project_name: project.name,
        org_name,
        org_options: seed.org_options,
        person_options: seed.person_options,
        manager: seed.manager,
        inspector: seed.inspector,
        issue_dept: seed.issue_dept,
        locations: seed.locations,
        next_serial: next_serial(conn, &project.id, today)?,
        inspections: list_inspections(conn, &project.id)?,
    })
}

/// 前端把检查日期改成别的日子时，要按新日期重新给一个编号
pub fn serial_for_date(conn: &Connection, date: &str) -> Result<String> {
    let project = crate::repo::current_project(conn)?;
    next_serial(conn, &project.id, date)
}

/* ---------------- 交换文件：一条记录打包发给同事 ---------------- */

/// 交换文件的标识：不认别的 JSON，导错文件当场报错
pub const SHARE_FORMAT: &str = "urbsafe.inspection";
/// 交换文件的结构版本：以后字段大改时靠它拦住老程序
pub const SHARE_VERSION: u32 = 1;

#[derive(Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct SharePack {
    format: String,
    version: u32,
    /// 导出这份文件的程序版本，只用来显示
    #[serde(default)]
    app: String,
    #[serde(default)]
    exported_at: String,
    inspection: Inspection,
}

/// 文件名里不能出现的字符换成下划线（编号正常不含，防手工改过）
fn safe_name(s: &str) -> String {
    let cleaned: String = s
        .chars()
        .map(|c| match c {
            '/' | '\\' | ':' | '*' | '?' | '"' | '<' | '>' | '|' => '_',
            c => c,
        })
        .collect();
    let trimmed = cleaned.trim().trim_matches('.').to_string();
    if trimmed.is_empty() {
        "检查记录".to_string()
    } else {
        trimmed
    }
}

/// 把一条检查记录写成可以发给同事的文件：照片一并装进去，对方机器上不需要原图。
/// 落在 `data\exports\检查记录\共享\` 下，返回文件路径。
pub fn export_share(
    db: &std::path::Path,
    conn: &Connection,
    id: &str,
) -> Result<std::path::PathBuf> {
    let mut item = find_inspection(conn, id)?;
    // 库里存的是 photos\xxx.jpg 相对路径，打包时一律转成 data URL
    item.photos = item
        .photos
        .iter()
        .map(|p| crate::media::to_data_url(p))
        .collect();
    for h in item.hazards.iter_mut() {
        h.before_photo = crate::media::to_data_url(&h.before_photo);
        h.after_photo = crate::media::to_data_url(&h.after_photo);
    }
    let exported_at: String = conn
        .query_row("SELECT datetime('now','localtime')", [], |r| r.get(0))
        .unwrap_or_default();
    let pack = SharePack {
        format: SHARE_FORMAT.to_string(),
        version: SHARE_VERSION,
        app: env!("CARGO_PKG_VERSION").to_string(),
        exported_at,
        inspection: item,
    };
    let json = serde_json::to_string_pretty(&pack)
        .map_err(|e| AppError::Invalid(format!("这份记录打包失败：{e}")))?;
    let dir = crate::pack::export_dir(db, "检查记录").join("共享");
    std::fs::create_dir_all(&dir)
        .map_err(|e| AppError::Invalid(format!("建不了导出目录：{e}")))?;
    let base = format!(
        "{}（{}）检查记录",
        safe_name(&pack.inspection.serial),
        safe_name(&pack.inspection.check_date)
    );
    let mut path = dir.join(format!("{base}.urbsafe.json"));
    let mut n = 2;
    while path.exists() && n < 50 {
        path = dir.join(format!("{base}-{n}.urbsafe.json"));
        n += 1;
    }
    std::fs::write(&path, json)
        .map_err(|e| AppError::Invalid(format!("写不了这个文件：{e}")))?;
    Ok(path)
}

/// 只读信封头：新版把 inspection 结构改了也能先判出版本过新、报得准
#[derive(Deserialize)]
struct ShareHead {
    #[serde(default)]
    format: String,
    #[serde(default)]
    version: u32,
}

/// 导入同事发来的交换文件：作为一条新记录存进当前项目。
/// 编号按检查日期重新生成（不沿用对方那台的号，免得与本机撞号），隐患行一律当新行插入。
pub fn import_share(conn: &Connection, json: &str, project_id: &str) -> Result<Inspection> {
    let text = json.trim();
    if text.is_empty() {
        return Err(AppError::Invalid("这个文件是空的".into()));
    }
    // 先看信封头：带 format 就按交换文件处理，坏在哪一步说得清
    let head: ShareHead = match serde_json::from_str(text) {
        Ok(h) => h,
        Err(_) => {
            return Err(AppError::Invalid(
                "读不懂这个文件，请确认选的是检查记录导出的 .urbsafe.json".into(),
            ))
        }
    };
    if !head.format.is_empty() {
        if head.format != SHARE_FORMAT {
            return Err(AppError::Invalid(format!(
                "这不是检查记录的交换文件（format={}）",
                head.format
            )));
        }
        if head.version > SHARE_VERSION {
            return Err(AppError::Invalid(format!(
                "这份文件来自更新的版本（v{}），请先升级软件再导入",
                head.version
            )));
        }
        let pack: SharePack = serde_json::from_str(text)
            .map_err(|e| AppError::Invalid(format!("文件里的记录读不动：{e}")))?;
        return import_into(conn, pack.inspection, project_id);
    }
    // 没带信封：也可能直接就是一份记录 JSON（手工拼的、以后别的工具导出的）
    let item: Inspection = serde_json::from_str(text).map_err(|_| {
        AppError::Invalid("读不懂这个文件，请确认选的是检查记录导出的 .urbsafe.json".into())
    })?;
    import_into(conn, item, project_id)
}

/// 把一份记录落到当前工程：换 id、换编号、隐患行全部当新行
fn import_into(conn: &Connection, item: Inspection, project_id: &str) -> Result<Inspection> {
    // 照片原样交给 save_inspection：data URL 会在那边落成 data\photos\ 下的文件
    let hazards: Vec<InspectionHazardInput> = item
        .hazards
        .into_iter()
        .map(|h| InspectionHazardInput {
            // 不能带对方的行 id：带上会 UPDATE 本机同 id 的那一行
            id: None,
            location: h.location,
            detail: h.detail,
            before_photo: h.before_photo,
            after_photo: h.after_photo,
        })
        .collect();
    let check_types = if item.check_types.is_empty() {
        vec!["日常".to_string()]
    } else {
        item.check_types
    };
    let input = InspectionInput {
        id: None,
        project_id: project_id.to_string(),
        // 编号留空 = 后端按 check_date 重新给号
        serial: String::new(),
        check_date: item.check_date,
        check_time: item.check_time,
        check_types,
        contents: item.contents,
        content_other: item.content_other,
        org_name: item.org_name,
        project_name: item.project_name,
        persons: item.persons,
        record_text: item.record_text,
        opinion: item.opinion,
        rectify: item.rectify,
        photos: item.photos,
        resp_unit: item.resp_unit,
        issue_dept: item.issue_dept,
        issuer: item.issuer,
        rectify_days: item.rectify_days,
        fine_per_item: item.fine_per_item,
        verifier: item.verifier,
        rectifier: item.rectifier,
        supervisor: item.supervisor,
        manager: item.manager,
        sig_off: item.sig_off,
        hazards,
    };
    save_inspection(conn, &input)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::db::open_in_memory;

    fn input(project_id: &str) -> InspectionInput {
        InspectionInput {
            id: None,
            project_id: project_id.to_string(),
            serial: String::new(),
            check_date: "2026-12-04".into(),
            check_time: "09:30".into(),
            check_types: vec!["日常".into(), "专项".into()],
            contents: vec!["安全管理".into(), "高处作业".into(), "乱填的".into()],
            content_other: "临时用电".into(),
            org_name: "中国五冶集团有限公司".into(),
            project_name: String::new(),
            persons: vec!["王建国".into(), " 李伟 ".into(), "".into()],
            record_text: "1、外架立杆缺失\n2、电缆沟缺少防护".into(),
            opinion: "限期整改".into(),
            rectify: "已整改".into(),
            photos: vec![],
            resp_unit: "四川竖珩建中建筑工程有限公司".into(),
            issue_dept: "安全监督管理部".into(),
            issuer: "王建国".into(),
            rectify_days: 2,
            fine_per_item: 500,
            verifier: String::new(),
            rectifier: "张三".into(),
            supervisor: "王建国".into(),
            manager: "李伟".into(),
            hazards: vec![
                InspectionHazardInput {
                    id: None,
                    location: "沸腾炉".into(),
                    detail: "外架立杆缺失".into(),
                    before_photo: String::new(),
                    after_photo: String::new(),
                },
                InspectionHazardInput::default(),
            ],
            sig_off: String::new(),
        }
    }

    #[test]
    fn saves_with_serial_and_hazards() {
        let conn = open_in_memory().unwrap();
        let project = crate::repo::current_project(&conn).unwrap();
        let mut inp = input(&project.id);
        inp.project_name = "测试工程".into();
        let saved = save_inspection(&conn, &inp).unwrap();
        assert_eq!(saved.serial, "JC-AQ-20261204-01");
        assert_eq!(saved.check_types, vec!["日常".to_string(), "专项".to_string()]);
        // 乱填的检查内容被过滤
        assert_eq!(saved.contents, vec!["安全管理".to_string(), "高处作业".to_string()]);
        assert_eq!(saved.persons, vec!["王建国".to_string(), "李伟".to_string()]);
        // 空条目自动丢掉
        assert_eq!(saved.hazards.len(), 1);
        assert_eq!(saved.hazards[0].location, "沸腾炉");
        assert_eq!(saved.hazards[0].sort, 0);

        // 同一天再开一条，编号顺延
        let mut again = input(&project.id);
        again.project_name = "测试工程".into();
        let second = save_inspection(&conn, &again).unwrap();
        assert_eq!(second.serial, "JC-AQ-20261204-02");
    }

    #[test]
    fn updates_hazards_in_place() {
        let conn = open_in_memory().unwrap();
        let project = crate::repo::current_project(&conn).unwrap();
        let mut inp = input(&project.id);
        inp.project_name = "测试工程".into();
        let saved = save_inspection(&conn, &inp).unwrap();
        let mut edit = input(&project.id);
        edit.id = Some(saved.id.clone());
        edit.serial = saved.serial.clone();
        edit.hazards = vec![InspectionHazardInput {
            id: None,
            location: "水泵房".into(),
            detail: "电缆沟缺少防护".into(),
            before_photo: String::new(),
            after_photo: String::new(),
        }];
        let updated = save_inspection(&conn, &edit).unwrap();
        assert_eq!(updated.hazards.len(), 1);
        assert_eq!(updated.hazards[0].location, "水泵房");
        // 老明细没有残留
        let total: i64 = conn
            .query_row("SELECT COUNT(*) FROM hazard", params![], |row| row.get(0))
            .unwrap();
        assert_eq!(total, 1);
    }

    #[test]
    fn rejects_empty_types() {
        let conn = open_in_memory().unwrap();
        let project = crate::repo::current_project(&conn).unwrap();
        let mut inp = input(&project.id);
        inp.check_types.clear();
        assert!(save_inspection(&conn, &inp).is_err());
    }

    #[test]
    fn keeps_all_photos() {
        let conn = open_in_memory().unwrap();
        let project = crate::repo::current_project(&conn).unwrap();
        let mut inp = input(&project.id);
        inp.project_name = "测试工程".into();
        inp.photos = vec![
            "data:image/jpeg;base64,AAAA".into(),
            "data:image/jpeg;base64,BBBB".into(),
            "data:image/jpeg;base64,CCCC".into(),
        ];
        let saved = save_inspection(&conn, &inp).unwrap();
        // 过程照片不再限制 2 张
        assert_eq!(saved.photos.len(), 3);
    }

    #[test]
    fn keeps_more_than_eight_hazards() {
        let conn = open_in_memory().unwrap();
        let project = crate::repo::current_project(&conn).unwrap();
        let mut inp = input(&project.id);
        inp.hazards = (1..=10)
            .map(|i| InspectionHazardInput {
                id: None,
                location: format!("{i}#楼"),
                detail: format!("第 {i} 条隐患"),
                before_photo: String::new(),
                after_photo: String::new(),
            })
            .collect();
        let saved = save_inspection(&conn, &inp).unwrap();
        // 隐患条目不再卡 8 条
        assert_eq!(saved.hazards.len(), 10);
    }

    #[test]
    fn import_share_makes_a_fresh_record() {
        let conn = open_in_memory().unwrap();
        let project = crate::repo::current_project(&conn).unwrap();
        // 本机先有一条别的记录，占住编号 01
        let mut mine = input(&project.id);
        mine.project_name = "测试工程".into();
        mine.check_date = "2026-12-21".into();
        mine.hazards = vec![
            InspectionHazardInput {
                id: None,
                location: "基坑".into(),
                detail: "无临边防护".into(),
                before_photo: String::new(),
                after_photo: String::new(),
            },
            InspectionHazardInput {
                id: None,
                location: "塔吊".into(),
                detail: "限位失效".into(),
                before_photo: String::new(),
                after_photo: String::new(),
            },
        ];
        let local = save_inspection(&conn, &mine).unwrap();

        // 同事那份：编号与隐患行 id 都带过来（真实导出就是这样），日期同一天
        let mut theirs = local.clone();
        theirs.id = "ins-remote".into();
        theirs.serial = local.serial.clone();
        theirs.project_id = "p-other".into();
        theirs.record_text = "1、水泵房电缆沟缺少防护".into();
        for h in theirs.hazards.iter_mut() {
            h.location = "水泵房".into();
            h.detail = "电缆沟缺少防护".into();
        }
        let pack = SharePack {
            format: SHARE_FORMAT.to_string(),
            version: SHARE_VERSION,
            app: "0.1.7".into(),
            exported_at: "2026-12-21 09:00:00".into(),
            inspection: theirs.clone(),
        };
        let json = serde_json::to_string(&pack).unwrap();

        let got = import_share(&conn, &json, &project.id).unwrap();
        assert_ne!(got.id, "ins-remote", "导入要新建一条，不能沿用对方的 id");
        assert_ne!(got.serial, theirs.serial, "同一天要重新给号，不能撞号");
        assert_eq!(got.project_id, project.id, "一律落在当前工程");
        assert_eq!(got.hazards.len(), theirs.hazards.len());
        assert_eq!(got.hazards[0].location, "水泵房");
        for h in &got.hazards {
            assert!(!theirs.hazards.iter().any(|t| t.id == h.id), "隐患行要用本地新 id");
        }
        // 本机原来那条没被改：两条并存，隐患行 2 + 2
        let total: i64 = conn
            .query_row("SELECT COUNT(*) FROM inspection", params![], |r| r.get(0))
            .unwrap();
        assert_eq!(total, 2);
        let hz: i64 = conn
            .query_row("SELECT COUNT(*) FROM hazard", params![], |r| r.get(0))
            .unwrap();
        assert_eq!(hz, 4);
    }

    #[test]
    fn import_share_rejects_junk() {
        let conn = open_in_memory().unwrap();
        let project = crate::repo::current_project(&conn).unwrap();
        assert!(import_share(&conn, "   ", &project.id).is_err());
        assert!(import_share(&conn, "{\"hello\":1}", &project.id).is_err());

        // 版本过新：信封头先认出来，提示升级而不是「读不懂」
        let mut one = input(&project.id);
        one.project_name = "测试工程".into();
        let real = save_inspection(&conn, &one).unwrap();
        let too_new = format!(
            "{{\"format\":\"{SHARE_FORMAT}\",\"version\":{},\"inspection\":{}}}",
            SHARE_VERSION + 1,
            serde_json::to_string(&real).unwrap()
        );
        let err = import_share(&conn, &too_new, &project.id)
            .unwrap_err()
            .to_string();
        assert!(err.contains("升级"), "版本过新要提示升级：{err}");
    }
}
