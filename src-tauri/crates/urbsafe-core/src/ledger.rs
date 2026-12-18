//! 隐患闭环台账
//!
//! v16 起隐患只有一张表 `hazard`，两个来源同表不同 `source`：
//!   * `inspection` —— 检查记录里逐条录的隐患，整改状态挂在同一行（v13）；
//!   * `log` —— 安全日志里立过账的隐患（v15 起），带部位/措施/期限/责任人。
//!
//! 「检查记录」「安全日志」「隐患台账」看的是同一批行，不会出现对不上的数字；
//! 检查记录三份文书的读写路径照旧走 `inspection_id`，导出产物不受影响。
//!
//! 立账是单向动作：转进台账后以台账为准，改日志原文不会悄悄删掉台账行。

use rusqlite::{params, Connection};

use crate::db::{new_id, AppError, Result};
use crate::models::{HazardLedgerRow, HazardReviewInput, LogHazardPromoteInput, SafetyLogItem};

/// 允许的状态值；'' 视同「未整改」，保留是为了兼容 v13 之前的老行
pub const STATUSES: [&str; 4] = ["", "未整改", "已整改", "已复核"];

/// 台账一行的 SQL：列顺序必须与下方 map 一一对应
const LEDGER_SQL: &str = "
    SELECT h.id AS id,
           COALESCE(h.inspection_id, '') AS inspection_id,
           COALESCE(i.serial, '') AS serial,
           h.source_date AS check_date,
           COALESCE(i.check_types, '[]') AS check_types,
           COALESCE(i.resp_unit, '') AS resp_unit,
           COALESCE(i.org_name, '') AS org_name,
           h.location AS location,
           h.detail AS detail,
           COALESCE(i.rectify_days, 0) AS rectify_days,
           COALESCE(i.fine_per_item, 0) AS fine_per_item,
           h.status AS status,
           h.review_date AS review_date,
           h.review_note AS review_note,
           h.before_photo AS before_photo,
           h.after_photo AS after_photo,
           h.sort AS sort,
           h.source AS source,
           h.owner AS owner,
           h.measure AS measure,
           h.penalty_id AS penalty_id,
           h.source_id AS log_id,
           h.deadline AS deadline
    FROM hazard h LEFT JOIN inspection i ON i.id = h.inspection_id
    WHERE h.project_id = ?1
    ORDER BY check_date DESC, serial DESC, sort ASC, id ASC";

/// 台账一行：按检查/日志日期倒序，同一天内按各自序号
pub fn list(conn: &Connection, project_id: &str) -> Result<Vec<HazardLedgerRow>> {
    let mut stmt = conn.prepare(LEDGER_SQL)?;
    let rows = stmt
        .query_map(params![project_id], |row| {
            let resp_unit: String = row.get(5)?;
            let org_name: String = row.get(6)?;
            let rectify_days: i64 = row.get(9)?;
            let check_date: String = row.get(3)?;
            let types: String = row.get(4)?;
            let before: String = row.get(14)?;
            let after: String = row.get(15)?;
            let source: String = row.get(17)?;
            let stored_deadline: String = row.get(22)?;
            // 检查来源没有自己的期限，按「检查日期 + 整改天数」算；日志来源用它自己填的
            let deadline = if stored_deadline.trim().is_empty() {
                crate::inspectdoc::add_days(&check_date, rectify_days)
            } else {
                stored_deadline
            };
            Ok(HazardLedgerRow {
                id: row.get(0)?,
                inspection_id: row.get(1)?,
                serial: row.get(2)?,
                deadline,
                check_date,
                check_types: serde_json::from_str(&types).unwrap_or_default(),
                unit: if resp_unit.trim().is_empty() {
                    org_name
                } else {
                    resp_unit
                },
                location: row.get(7)?,
                detail: row.get(8)?,
                rectify_days,
                fine_per_item: row.get(10)?,
                status: row.get(11)?,
                review_date: row.get(12)?,
                review_note: row.get(13)?,
                has_before: !before.trim().is_empty(),
                has_after: !after.trim().is_empty(),
                source,
                owner: row.get(18)?,
                measure: row.get(19)?,
                penalty_id: row.get(20)?,
                log_id: row.get(21)?,
            })
        })?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    Ok(rows)
}

/// 改一条隐患的整改状态（台账页点出来的）
pub fn review(conn: &Connection, input: &HazardReviewInput) -> Result<HazardLedgerRow> {
    if input.id.trim().is_empty() {
        return Err(AppError::Invalid("这条隐患没有 id，刷新一下页面".into()));
    }
    let status = input.status.trim();
    if !STATUSES.contains(&status) {
        return Err(AppError::Invalid(format!("整改状态「{status}」不认识")));
    }
    // 复核过就一定要有复核日期，空着自动补今天，省得台账里出现「已复核 无日期」
    let mut review_date = input.review_date.trim().to_string();
    if status == "已复核" && review_date.is_empty() {
        review_date = today();
    }
    if status != "已复核" && review_date.is_empty() {
        // 退回未整改时把复核痕迹一起清掉，但保留备注方便追因
        review_date.clear();
    }

    let affected = conn.execute(
        "UPDATE hazard SET status = ?2, review_date = ?3, review_note = ?4 WHERE id = ?1",
        params![
            input.id.trim(),
            status,
            review_date,
            input.review_note.trim()
        ],
    )?;
    if affected == 0 {
        return Err(AppError::NotFound("这条隐患已经被删掉了".into()));
    }
    row_by_id(conn, input.id.trim())
}

/// 日志隐患立账：把 safety_log.items_json 里第 index 条复制成 hazard 行（source='log'）
pub fn promote(conn: &Connection, input: &LogHazardPromoteInput) -> Result<HazardLedgerRow> {
    let (project_id, log_date, items_json): (String, String, String) = conn
        .query_row(
            "SELECT project_id, log_date, items_json FROM safety_log WHERE id = ?1",
            params![input.log_id.trim()],
            |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
        )
        .map_err(|e| match e {
            rusqlite::Error::QueryReturnedNoRows => {
                AppError::NotFound("这条安全日志已经被删掉了".into())
            }
            other => AppError::Db(other),
        })?;
    let items: Vec<SafetyLogItem> = serde_json::from_str(&items_json).unwrap_or_default();
    let item = items
        .get(input.item_index.max(0) as usize)
        .ok_or_else(|| AppError::Invalid("日志里没有这一条隐患，刷新后再试".into()))?;

    // 已经立过账的（同一条日志、同部位同情况）直接返回旧行，避免重复
    let existing: Option<String> = conn
        .query_row(
            "SELECT id FROM hazard WHERE source = 'log' AND source_id = ?1 \
             AND location = ?2 AND detail = ?3 LIMIT 1",
            params![input.log_id.trim(), item.location.trim(), item.hazard.trim()],
            |row| row.get(0),
        )
        .ok();
    if let Some(id) = existing {
        return row_by_id(conn, &id);
    }

    let id = new_id("lhz");
    conn.execute(
        "INSERT INTO hazard (id, project_id, inspection_id, source, source_id, source_date, \
         sort, location, detail, owner, measure, deadline) \
         VALUES (?1,?2,NULL,'log',?3,?4,?5,?6,?7,?8,?9,?10)",
        params![
            id,
            project_id,
            input.log_id.trim(),
            log_date,
            input.item_index.max(0),
            item.location.trim(),
            item.hazard.trim(),
            item.owner.trim(),
            item.measure.trim(),
            item.deadline.trim()
        ],
    )?;
    row_by_id(conn, &id)
}

/// 罚单保存后回写：这几条隐患已经开过单了
pub fn link_penalty(conn: &Connection, hazard_ids: &[String], penalty_id: &str) -> Result<()> {
    for hid in hazard_ids {
        let hid = hid.trim();
        if hid.is_empty() {
            continue;
        }
        conn.execute(
            "UPDATE hazard SET penalty_id = ?2 WHERE id = ?1",
            params![hid, penalty_id],
        )?;
    }
    Ok(())
}

/// 罚单删掉时，把台账上的「已处罚」标记擦掉
pub fn unlink_penalty(conn: &Connection, penalty_id: &str) -> Result<()> {
    conn.execute(
        "UPDATE hazard SET penalty_id = '' WHERE penalty_id = ?1",
        params![penalty_id],
    )?;
    Ok(())
}

fn row_by_id(conn: &Connection, id: &str) -> Result<HazardLedgerRow> {
    let project_id: String = conn
        .query_row(
            "SELECT project_id FROM hazard WHERE id = ?1",
            params![id],
            |row| row.get(0),
        )
        .map_err(|e| match e {
            rusqlite::Error::QueryReturnedNoRows => {
                AppError::NotFound("这条隐患已经被删掉了".into())
            }
            other => AppError::Db(other),
        })?;
    let rows = list(conn, &project_id)?;
    rows.into_iter()
        .find(|r| r.id == id)
        .ok_or_else(|| AppError::NotFound("这条隐患已经被删掉了".into()))
}

/// 本地日期 yyyy-mm-dd（不引 chrono，用 SQLite 自己的 localtime 最省事）
fn today() -> String {
    let conn = rusqlite::Connection::open_in_memory().ok();
    if let Some(conn) = conn {
        if let Ok(s) = conn.query_row(
            "SELECT date('now','localtime')",
            params![],
            |row| row.get::<_, String>(0),
        ) {
            return s;
        }
    }
    String::new()
}

/// 台账导出用的 CSV 行：列顺序固定，前端按同一顺序拼表头
pub fn csv_cell(text: &str) -> String {
    let needs_quote = text
        .chars()
        .any(|c| c == ',' || c == '"' || c == '\n' || c == '\r');
    if needs_quote {
        format!("\"{}\"", text.replace('"', "\"\""))
    } else {
        text.to_string()
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::models::{InspectionHazardInput, InspectionInput};

    fn seed(conn: &Connection) -> (String, String, String) {
        // 一个工程 + 一次检查 + 两条隐患
        let project = crate::repo::current_project(conn).unwrap();
        let ins = crate::inspect::save_inspection(
            conn,
            &InspectionInput {
                id: None,
                project_id: project.id.clone(),
                serial: String::new(),
                check_date: "2026-12-10".into(),
                check_time: String::new(),
                check_types: vec!["日常".into()],
                contents: vec![],
                content_other: String::new(),
                org_name: "总包".into(),
                project_name: String::new(),
                persons: vec![],
                record_text: String::new(),
                opinion: String::new(),
                rectify: String::new(),
                photos: vec![],
                resp_unit: "某劳务".into(),
                issue_dept: String::new(),
                issuer: String::new(),
                rectify_days: 2,
                fine_per_item: 500,
                verifier: String::new(),
                rectifier: String::new(),
                supervisor: String::new(),
                manager: String::new(),
                hazards: vec![
                    InspectionHazardInput {
                        id: None,
                        location: "3#楼二层".into(),
                        detail: "临边无防护".into(),
                        before_photo: String::new(),
                        after_photo: String::new(),
                    },
                    InspectionHazardInput {
                        id: None,
                        location: "钢筋棚".into(),
                        detail: "配电箱未上锁".into(),
                        before_photo: String::new(),
                        after_photo: String::new(),
                    },
                ],
                sig_off: String::new(),
            },
        )
        .unwrap();
        (project.id, ins.id, ins.hazards[0].id.clone())
    }

    #[test]
    fn ledger_lists_hazards_with_deadline() {
        let conn = crate::open_in_memory().unwrap();
        let (project_id, _, _) = seed(&conn);
        let rows = list(&conn, &project_id).unwrap();
        assert_eq!(rows.len(), 2);
        assert_eq!(rows[0].deadline, "2026-12-12");
        assert_eq!(rows[0].unit, "某劳务");
        assert_eq!(rows[0].status, "");
        assert_eq!(rows[0].source, "inspection");
    }

    /// 保存检查记录时不能把台账上的状态冲掉（靠 hazard id 原地更新）
    #[test]
    fn review_survives_inspection_save() {
        let conn = crate::open_in_memory().unwrap();
        let (project_id, ins_id, hazard_id) = seed(&conn);

        let reviewed = review(
            &conn,
            &HazardReviewInput {
                id: hazard_id.clone(),
                status: "已复核".into(),
                review_date: String::new(),
                review_note: "现场复查通过".into(),
            },
        )
        .unwrap();
        assert_eq!(reviewed.status, "已复核");
        assert!(!reviewed.review_date.is_empty(), "已复核要自动补复核日期");

        // 打开检查记录改个正文再存回去
        let mut ins = crate::inspect::find_inspection(&conn, &ins_id).unwrap();
        ins.opinion = "限期整改".into();
        let input = InspectionInput {
            id: Some(ins.id.clone()),
            project_id: project_id.clone(),
            serial: ins.serial.clone(),
            check_date: ins.check_date.clone(),
            check_time: ins.check_time.clone(),
            check_types: ins.check_types.clone(),
            contents: ins.contents.clone(),
            content_other: ins.content_other.clone(),
            org_name: ins.org_name.clone(),
            project_name: ins.project_name.clone(),
            persons: ins.persons.clone(),
            record_text: ins.record_text.clone(),
            opinion: ins.opinion.clone(),
            rectify: ins.rectify.clone(),
            photos: ins.photos.clone(),
            resp_unit: ins.resp_unit.clone(),
            issue_dept: ins.issue_dept.clone(),
            issuer: ins.issuer.clone(),
            rectify_days: ins.rectify_days,
            fine_per_item: ins.fine_per_item,
            verifier: ins.verifier.clone(),
            rectifier: ins.rectifier.clone(),
            supervisor: ins.supervisor.clone(),
            manager: ins.manager.clone(),
            hazards: ins
                .hazards
                .iter()
                .map(|h| InspectionHazardInput {
                    id: Some(h.id.clone()),
                    location: h.location.clone(),
                    detail: h.detail.clone(),
                    before_photo: h.before_photo.clone(),
                    after_photo: h.after_photo.clone(),
                })
                .collect(),
            sig_off: String::new(),
        };
        crate::inspect::save_inspection(&conn, &input).unwrap();

        let rows = list(&conn, &project_id).unwrap();
        let same = rows
            .iter()
            .find(|r| r.id == hazard_id)
            .expect("隐患 id 应保持不变");
        assert_eq!(same.status, "已复核");
        assert_eq!(same.review_note, "现场复查通过");
    }

    /// 日志隐患立账：只立一次、能改状态、能回写罚单号
    #[test]
    fn log_hazard_promotes_once_and_reviews() {
        let conn = crate::open_in_memory().unwrap();
        let project = crate::repo::current_project(&conn).unwrap();
        let log = crate::repo::save_log(
            &conn,
            &crate::models::SafetyLogInput {
                id: None,
                project_id: project.id.clone(),
                log_date: "2026-12-11".into(),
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
                items: vec![SafetyLogItem {
                    no: 1,
                    location: "地下室".into(),
                    hazard: "临边无护栏".into(),
                    measure: "补齐护栏".into(),
                    deadline: "2026-12-13".into(),
                    owner: "张三".into(),
                    review: String::new(),
                }],
                sig_off: String::new(),
            },
        )
        .unwrap();

        let first = promote(
            &conn,
            &LogHazardPromoteInput {
                log_id: log.id.clone(),
                item_index: 0,
            },
        )
        .unwrap();
        assert_eq!(first.source, "log");
        assert_eq!(first.deadline, "2026-12-13");
        assert_eq!(first.owner, "张三");

        // 再点一次不会多一行
        let again = promote(
            &conn,
            &LogHazardPromoteInput {
                log_id: log.id.clone(),
                item_index: 0,
            },
        )
        .unwrap();
        assert_eq!(again.id, first.id);

        let rows = list(&conn, &project.id).unwrap();
        assert_eq!(rows.len(), 1);

        review(
            &conn,
            &HazardReviewInput {
                id: first.id.clone(),
                status: "已整改".into(),
                review_date: "2026-12-14".into(),
                review_note: "已补齐".into(),
            },
        )
        .unwrap();

        link_penalty(&conn, &[first.id.clone()], "pen-x").unwrap();
        let rows = list(&conn, &project.id).unwrap();
        assert_eq!(rows[0].status, "已整改");
        assert_eq!(rows[0].penalty_id, "pen-x");

        unlink_penalty(&conn, "pen-x").unwrap();
        let rows = list(&conn, &project.id).unwrap();
        assert_eq!(rows[0].penalty_id, "");
    }
}