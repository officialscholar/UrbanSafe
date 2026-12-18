use rusqlite::{params, params_from_iter, types::Value, Connection, OptionalExtension, Row};

use crate::db::{new_id, AppError, Result};
use crate::models::*;

fn map_project(row: &Row<'_>) -> rusqlite::Result<Project> {
    Ok(Project {
        id: row.get(0)?,
        name: row.get(1)?,
        code: row.get(2)?,
        category: row.get(3)?,
        address: row.get(4)?,
        owner_org: row.get(5)?,
        contractor_org: row.get(6)?,
        supervisor_org: row.get(7)?,
        start_date: row.get(8)?,
        end_date: row.get(9)?,
        status: row.get(10)?,
        build_area: row.get(11)?,
        invest_wan: row.get(12)?,
        permit_no: row.get(13)?,
        archived: row.get(14)?,
        owner_org_id: row.get(15)?,
        contractor_org_id: row.get(16)?,
        supervisor_org_id: row.get(17)?,
        survey_org: row.get(18)?,
        design_org: row.get(19)?,
        unit_count: row.get(20)?,
        structure_types: row.get(21)?,
        site_area: row.get(22)?,
        safety_cost: row.get(23)?,
        contract_scope: row.get(24)?,
        floors_above: row.get(25)?,
        floors_below: row.get(26)?,
    })
}

const PROJECT_COLS: &str = "id, name, code, category, address, owner_org, contractor_org, \
     supervisor_org, start_date, end_date, status, build_area, invest_wan, permit_no, archived, \
     owner_org_id, contractor_org_id, supervisor_org_id, survey_org, design_org, unit_count, \
     structure_types, site_area, safety_cost, contract_scope, floors_above, floors_below";

/* ============================ 工程 ============================ */

pub fn find_project(conn: &Connection, id: &str) -> Result<Option<Project>> {
    let sql = format!("SELECT {PROJECT_COLS} FROM project WHERE id = ?1");
    Ok(conn
        .query_row(&sql, params![id], map_project)
        .optional()?)
}

/// 全部工程（多项目切换用）：在用的排前面，归档的排后面
pub fn list_projects(conn: &Connection) -> Result<Vec<Project>> {
    let sql = format!("SELECT {PROJECT_COLS} FROM project ORDER BY archived, created_at, id");
    let mut stmt = conn.prepare(&sql)?;
    let rows = stmt.query_map(params![], map_project)?;
    let mut out = Vec::new();
    for row in rows {
        out.push(row?);
    }
    Ok(out)
}

/// 记住当前选中的工程（存在 tool_state，重启后仍生效）
pub fn set_current_project(conn: &Connection, id: &str) -> Result<()> {
    conn.execute(
        "INSERT INTO tool_state (tool_id, key, value, updated_at) \
         VALUES ('core', 'current_project', ?1, datetime('now', 'localtime')) \
         ON CONFLICT(tool_id, key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at",
        params![id],
    )?;
    Ok(())
}

/// 取当前工程：优先取上次选中的那条（已归档的跳过），失效或未选过则回落第一条在用工程
pub fn current_project(conn: &Connection) -> Result<Project> {
    if let Some(id) = conn
        .query_row(
            "SELECT value FROM tool_state WHERE tool_id = 'core' AND key = 'current_project'",
            params![],
            |row| row.get::<_, String>(0),
        )
        .optional()?
    {
        if let Some(project) = find_project(conn, &id)? {
            if !project.archived {
                return Ok(project);
            }
        }
    }

    // 优先未归档；若全部归档，退回第一条，避免界面直接空掉
    let sql = format!(
        "SELECT {PROJECT_COLS} FROM project ORDER BY archived, created_at, id LIMIT 1"
    );
    conn.query_row(&sql, params![], map_project)
        .optional()?
        .ok_or_else(|| AppError::NotFound("尚未建立工程档案，请先在「基础数据」中新建工程".into()))
}

/* ============================ 安全日志 ============================ */

const LOG_COLS: &str = "id, project_id, log_date, weather, work_content, main_risk, activity, \
     check_site, check_major, check_machine, check_violation, check_hazard, signer, sig_off, \
     items_json, created_at, updated_at";

fn map_log(row: &Row<'_>) -> rusqlite::Result<SafetyLog> {
    let items_json: String = row.get(14)?;
    let items: Vec<SafetyLogItem> = serde_json::from_str(&items_json).unwrap_or_default();
    Ok(SafetyLog {
        id: row.get(0)?,
        project_id: row.get(1)?,
        log_date: row.get(2)?,
        weather: row.get(3)?,
        work_content: row.get(4)?,
        main_risk: row.get(5)?,
        activity: row.get(6)?,
        check_site: row.get(7)?,
        check_major: row.get(8)?,
        check_machine: row.get(9)?,
        check_violation: row.get(10)?,
        check_hazard: row.get(11)?,
        signer: row.get(12)?,
        sig_off: row.get(13)?,
        items,
        created_at: row.get(15)?,
        updated_at: row.get(16)?,
    })
}

/// 日期必须是 YYYY-MM-DD，避免把「12-10」这类半截值写进库（按字符串排序会乱）
pub fn looks_like_date(s: &str) -> bool {
    let b = s.as_bytes();
    b.len() == 10
        && b[4] == b'-'
        && b[7] == b'-'
        && b.iter()
            .enumerate()
            .all(|(i, c)| matches!(i, 4 | 7) || c.is_ascii_digit())
}

/// 按时间段取日志（含首尾）。from / to 传 None 表示不限。
pub fn list_logs(
    conn: &Connection,
    project_id: &str,
    from: Option<&str>,
    to: Option<&str>,
) -> Result<Vec<SafetyLog>> {
    let mut sql = format!("SELECT {LOG_COLS} FROM safety_log WHERE project_id = ?");
    let mut args: Vec<Value> = vec![Value::Text(project_id.to_string())];
    if let Some(from) = from.map(str::trim).filter(|s| !s.is_empty()) {
        sql.push_str(" AND log_date >= ?");
        args.push(Value::Text(from.to_string()));
    }
    if let Some(to) = to.map(str::trim).filter(|s| !s.is_empty()) {
        sql.push_str(" AND log_date <= ?");
        args.push(Value::Text(to.to_string()));
    }
    sql.push_str(" ORDER BY log_date ASC");

    let mut stmt = conn.prepare(&sql)?;
    let rows = stmt.query_map(params_from_iter(args), map_log)?;
    let mut out = Vec::new();
    for row in rows {
        out.push(row?);
    }
    Ok(out)
}

pub fn get_log(conn: &Connection, id: &str) -> Result<SafetyLog> {
    let sql = format!("SELECT {LOG_COLS} FROM safety_log WHERE id = ?1");
    conn.query_row(&sql, params![id], map_log)
        .optional()?
        .ok_or_else(|| AppError::NotFound(format!("安全日志 {id} 不存在")))
}

pub fn find_log_by_date(conn: &Connection, project_id: &str, date: &str) -> Result<Option<SafetyLog>> {
    let sql = format!(
        "SELECT {LOG_COLS} FROM safety_log WHERE project_id = ?1 AND log_date = ?2"
    );
    Ok(conn
        .query_row(&sql, params![project_id, date], map_log)
        .optional()?)
}

/// 保存（同工程同一天只留一条）：先按 id / 日期找现有记录，有则更新，无则新建
pub fn save_log(conn: &Connection, input: &SafetyLogInput) -> Result<SafetyLog> {
    if !looks_like_date(input.log_date.trim()) {
        return Err(AppError::Invalid("日志日期必须是 YYYY-MM-DD".into()));
    }

    let mut items = input.items.clone();
    for (i, item) in items.iter_mut().enumerate() {
        item.no = (i + 1) as i64;
    }
    let items_json = serde_json::to_string(&items).unwrap_or_else(|_| "[]".into());

    let existing = match input.id.as_deref() {
        Some(id) => Some(get_log(conn, id)?),
        None => find_log_by_date(conn, &input.project_id, input.log_date.trim())?,
    };

    if let Some(old) = existing {
        conn.execute(
            "UPDATE safety_log SET log_date = ?1, weather = ?2, work_content = ?3, main_risk = ?4, \
             activity = ?5, check_site = ?6, check_major = ?7, check_machine = ?8, \
             check_violation = ?9, check_hazard = ?10, signer = ?11, sig_off = ?12, items_json = ?13, \
             updated_at = datetime('now','localtime') WHERE id = ?14",
            params![
                input.log_date.trim(),
                input.weather,
                input.work_content,
                input.main_risk,
                input.activity,
                input.check_site,
                input.check_major,
                input.check_machine,
                input.check_violation,
                input.check_hazard,
                input.signer,
                input.sig_off,
                items_json,
                old.id
            ],
        )?;
        return get_log(conn, &old.id);
    }

    let id = new_id("log");
    conn.execute(
        "INSERT INTO safety_log (id, project_id, log_date, weather, work_content, main_risk, \
         activity, check_site, check_major, check_machine, check_violation, check_hazard, \
         signer, sig_off, items_json) \
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15)",
        params![
            id,
            input.project_id,
            input.log_date.trim(),
            input.weather,
            input.work_content,
            input.main_risk,
            input.activity,
            input.check_site,
            input.check_major,
            input.check_machine,
            input.check_violation,
            input.check_hazard,
            input.signer,
            input.sig_off,
            items_json
        ],
    )?;
    get_log(conn, &id)
}

pub fn delete_log(conn: &Connection, id: &str) -> Result<()> {
    let affected = conn.execute("DELETE FROM safety_log WHERE id = ?1", params![id])?;
    if affected == 0 {
        return Err(AppError::NotFound(format!("安全日志 {id} 不存在")));
    }
    Ok(())
}

/* ============================ 总览统计 ============================ */

/// 当前月份的 YYYY-MM 前缀
fn this_month(conn: &Connection) -> Result<String> {
    Ok(conn.query_row("SELECT strftime('%Y-%m','now','localtime')", [], |r| r.get(0))?)
}

pub fn dashboard(conn: &Connection, project_id: &str) -> Result<DashboardStats> {
    let month = this_month(conn)?;
    let like = format!("{month}-%");

    let total_logs: i64 = conn.query_row(
        "SELECT COUNT(*) FROM safety_log WHERE project_id = ?1",
        params![project_id],
        |r| r.get(0),
    )?;
    let month_logs: i64 = conn.query_row(
        "SELECT COUNT(*) FROM safety_log WHERE project_id = ?1 AND log_date LIKE ?2",
        params![project_id, like],
        |r| r.get(0),
    )?;
    // 本月应填天数：截至今天（含），若已过完则整月天数
    let month_days: i64 = conn.query_row(
        "SELECT CAST(strftime('%d','now','localtime') AS INTEGER)",
        params![],
        |r| r.get(0),
    )?;

    let mut month_items = 0i64;
    let mut pending_items = 0i64;
    {
        let mut stmt = conn.prepare(
            "SELECT items_json FROM safety_log WHERE project_id = ?1 AND log_date LIKE ?2",
        )?;
        let rows = stmt.query_map(params![project_id, like], |r| r.get::<_, String>(0))?;
        for row in rows {
            let json = row?;
            let items: Vec<SafetyLogItem> = serde_json::from_str(&json).unwrap_or_default();
            for item in items {
                month_items += 1;
                if item.review.trim().is_empty() {
                    pending_items += 1;
                }
            }
        }
    }

    let recent = {
        let mut stmt = conn.prepare(
            "SELECT id, log_date, weather, signer, items_json, work_content, main_risk, activity, \
             check_site, check_major, check_machine, check_violation, check_hazard \
             FROM safety_log WHERE project_id = ?1 ORDER BY log_date DESC LIMIT 5",
        )?;
        let rows = stmt.query_map(params![project_id], |row| {
            let items_json: String = row.get(4)?;
            let items: Vec<SafetyLogItem> = serde_json::from_str(&items_json).unwrap_or_default();
            let filled = (5..13)
                .map(|i| row.get::<_, String>(i))
                .filter(|r| r.as_ref().map(|s| !s.trim().is_empty()).unwrap_or(false))
                .count() as i64;
            Ok(SafetyLogBrief {
                id: row.get(0)?,
                log_date: row.get(1)?,
                weather: row.get(2)?,
                signer: row.get(3)?,
                item_count: items.len() as i64,
                filled_sections: filled,
            })
        })?;
        let mut out = Vec::new();
        for row in rows {
            out.push(row?);
        }
        out
    };

    // 隐患口径：直接数台账（检查记录 + 日志立账），不再只看日志 items，
    // 这样总览、隐患台账、检查记录三处数字是同一个数
    let today_str: String = conn.query_row("SELECT date('now','localtime')", [], |r| r.get(0))?;
    let ledger = crate::ledger::list(conn, project_id)?;
    let hazards_total = ledger.len() as i64;
    let hazards_done = ledger
        .iter()
        .filter(|h| h.status.trim() == "已复核")
        .count() as i64;
    let hazards_pending = ledger
        .iter()
        .filter(|h| {
            let s = h.status.trim();
            s.is_empty() || s == "未整改" || s == "已整改"
        })
        .count() as i64;
    let hazards_overdue = ledger
        .iter()
        .filter(|h| {
            let s = h.status.trim();
            let open = s.is_empty() || s == "未整改" || s == "已整改";
            open && !h.deadline.trim().is_empty() && h.deadline.as_str() < today_str.as_str()
        })
        .count() as i64;

    // 本月罚款：按违约日期算，跟处罚单列表同一口径
    let month_fine: i64 = conn
        .query_row(
            "SELECT COALESCE(SUM(amount), 0) FROM penalty WHERE project_id = ?1 AND occur_date LIKE ?2",
            params![project_id, like],
            |r| r.get(0),
        )
        .unwrap_or(0);

    Ok(DashboardStats {
        total_logs,
        month_logs,
        month_days,
        month_items,
        pending_items,
        hazards_total,
        hazards_pending,
        hazards_overdue,
        hazards_done,
        month_fine,
        recent,
    })
}

/* ============================ 电子签名 ============================ */

const SIG_COLS: &str = "id, project_id, name, image, updated_at";

fn map_signature(row: &Row<'_>) -> rusqlite::Result<Signature> {
    Ok(Signature {
        id: row.get(0)?,
        project_id: row.get(1)?,
        name: row.get(2)?,
        image: row.get(3)?,
        updated_at: row.get(4)?,
    })
}

pub fn list_signatures(conn: &Connection, project_id: &str) -> Result<Vec<Signature>> {
    let sql = format!("SELECT {SIG_COLS} FROM signature WHERE project_id = ?1 ORDER BY name");
    let mut stmt = conn.prepare(&sql)?;
    let rows = stmt.query_map(params![project_id], map_signature)?;
    let mut out = Vec::new();
    for row in rows {
        out.push(row?);
    }
    Ok(out)
}

/// 保存签名图片：同工程同姓名只留一张（再传就是替换）
pub fn save_signature(conn: &Connection, input: &SignatureInput) -> Result<Signature> {
    let name = input.name.trim();
    if name.is_empty() {
        return Err(AppError::Invalid("先在「专职安全员签名」里填上本人姓名，再上传签名图片".into()));
    }
    let image = input.image.trim();
    if !crate::media::is_photo(image) {
        return Err(AppError::Invalid("签名图片格式不对，请重新选择 PNG / JPG 图片".into()));
    }
    // 签名单张控制在 1.5MB 以内：正常手写签名压完只有几十 KB，超了多半是传了照片
    if crate::media::is_data_url(image) && image.len() > 1_500_000 {
        return Err(AppError::Invalid("签名图片太大（超过 1.5MB），请裁到只剩签名部分再上传".into()));
    }
    // 落盘成 photos/ 下的文件，库里只留相对路径
    let image = crate::media::store(image);

    let id = new_id("sig");
    conn.execute(
        "INSERT INTO signature (id, project_id, name, image) VALUES (?1, ?2, ?3, ?4) \
         ON CONFLICT(project_id, name) DO UPDATE SET image = excluded.image, \
         updated_at = datetime('now','localtime')",
        params![id, input.project_id, name, image],
    )?;
    Ok(conn.query_row(
        &format!("SELECT {SIG_COLS} FROM signature WHERE project_id = ?1 AND name = ?2"),
        params![input.project_id, name],
        map_signature,
    )?)
}

pub fn delete_signature(conn: &Connection, project_id: &str, name: &str) -> Result<()> {
    let affected = conn.execute(
        "DELETE FROM signature WHERE project_id = ?1 AND name = ?2",
        params![project_id, name.trim()],
    )?;
    if affected == 0 {
        return Err(AppError::NotFound(format!("「{name}」还没有上传过签名")));
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::db::open_in_memory;

    fn draft(project_id: &str, date: &str) -> SafetyLogInput {
        SafetyLogInput {
            id: None,
            project_id: project_id.into(),
            log_date: date.into(),
            weather: "晴".into(),
            work_content: "1#楼三层模板安装，木工 12 人".into(),
            main_risk: "高处作业、起重吊装".into(),
            activity: "班前教育".into(),
            check_site: "临边防护到位".into(),
            check_major: "模板支撑验收".into(),
            check_machine: "塔吊限位正常".into(),
            check_violation: "无".into(),
            check_hazard: "无重大隐患".into(),
            signer: "李建国".into(),
            items: vec![SafetyLogItem {
                no: 0,
                location: "1#楼三层东侧".into(),
                hazard: "临边防护栏杆缺失".into(),
                measure: "补齐栏杆".into(),
                deadline: "2026-12-12".into(),
                owner: "张伟".into(),
                review: String::new(),
            }],
            sig_off: String::new(),
        }
    }

    #[test]
    fn migrate_creates_default_project() {
        let conn = open_in_memory().unwrap();
        let project = current_project(&conn).unwrap();
        assert_eq!(project.id, "prj-001");
    }

    #[test]
    fn log_crud_upsert_and_items() {
        let conn = open_in_memory().unwrap();
        let project = current_project(&conn).unwrap();

        let first = save_log(&conn, &draft(&project.id, "2026-12-10")).unwrap();
        assert_eq!(first.items.len(), 1);
        assert_eq!(first.items[0].no, 1);

        // 同一天再存一次：应更新而不是新增
        let mut edit = draft(&project.id, "2026-12-10");
        edit.weather = "小雨".into();
        let updated = save_log(&conn, &edit).unwrap();
        assert_eq!(updated.id, first.id);
        assert_eq!(updated.weather, "小雨");
        assert_eq!(
            list_logs(&conn, &project.id, None, None).unwrap().len(),
            1
        );

        // 日期范围筛选
        save_log(&conn, &draft(&project.id, "2026-12-01")).unwrap();
        let dec = list_logs(&conn, &project.id, Some("2026-12-01"), Some("2026-12-31")).unwrap();
        assert_eq!(dec.len(), 2);
        assert_eq!(dec[0].log_date, "2026-12-01");
        let narrow = list_logs(&conn, &project.id, Some("2026-12-05"), None).unwrap();
        assert_eq!(narrow.len(), 1);

        let stats = dashboard(&conn, &project.id).unwrap();
        assert!(stats.total_logs >= 2);
        assert!(!stats.recent.is_empty());

        delete_log(&conn, &first.id).unwrap();
        assert_eq!(list_logs(&conn, &project.id, None, None).unwrap().len(), 1);
    }

    #[test]
    fn log_rejects_bad_date() {
        let conn = open_in_memory().unwrap();
        let project = current_project(&conn).unwrap();
        let err = save_log(&conn, &draft(&project.id, "2026-12")).unwrap_err();
        assert!(err.to_string().contains("YYYY-MM-DD"), "{err}");
    }

    #[test]
    fn signature_upsert_replace_and_delete() {
        let conn = open_in_memory().unwrap();
        let project = current_project(&conn).unwrap();
        let png = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUg==";

        let first = save_signature(
            &conn,
            &SignatureInput {
                project_id: project.id.clone(),
                name: "李建国".into(),
                image: png.into(),
            },
        )
        .unwrap();
        assert_eq!(first.name, "李建国");

        // 同名再传：替换图片，不新增第二条
        let second = save_signature(
            &conn,
            &SignatureInput {
                project_id: project.id.clone(),
                name: "李建国".into(),
                image: format!("{png}AAA"),
            },
        )
        .unwrap();
        assert!(second.image.ends_with("AAA"));
        assert_eq!(list_signatures(&conn, &project.id).unwrap().len(), 1);

        // 没写姓名 / 不是 data URL：都拦住
        assert!(save_signature(
            &conn,
            &SignatureInput {
                project_id: project.id.clone(),
                name: "  ".into(),
                image: png.into(),
            }
        )
        .is_err());
        assert!(save_signature(
            &conn,
            &SignatureInput {
                project_id: project.id.clone(),
                name: "王海涛".into(),
                image: "C:\\签名.png".into(),
            }
        )
        .is_err());

        delete_signature(&conn, &project.id, "李建国").unwrap();
        assert!(list_signatures(&conn, &project.id).unwrap().is_empty());
        assert!(delete_signature(&conn, &project.id, "李建国").is_err());
    }
}