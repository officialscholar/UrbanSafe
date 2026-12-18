//! 安全违约处罚单：单据仓储 + 编号 + 收款账户预设 + 企业 Logo 配置
//!
//! 版式相关的部分（Word / PDF）分别在 `penaltydoc` 与 `penaltypdf`，
//! 这里只负责「这张单子上写了什么」，方便单测和以后给别的工具复用。

use rusqlite::{params, Connection};

use crate::db::{new_id, AppError, Result};
use crate::models::{
    Penalty, PenaltyAccount, PenaltyAccountInput, PenaltyBootstrap, PenaltyConfig, PenaltyInput,
};

/// 内置默认抬头：与公司标准表一致
pub const DEFAULT_HEADER: &str = "中国五冶  项目管理表格";

/// 内置默认 Logo（取自标准表原件，用户没上传时直接用它）
pub const DEFAULT_LOGO: &[u8] = include_bytes!("../assets/penalty/word/media/image1.png");

/// 内置 Logo 的 data URL：界面上「没自定义」时就把这张图显示出来，而不是留空白
pub fn default_logo_data_url() -> String {
    crate::penaltydoc::png_data_url(DEFAULT_LOGO)
}

const PEN_COLS: &str = "id, project_id, serial, occur_date, occur_time, project_name, unit, \
     manager, inspector, amount, reasons_json, photos_json, account_name, account_no, \
     account_bank, created_at, updated_at, hazard_ids, sig_off";

fn map_penalty(row: &rusqlite::Row<'_>) -> rusqlite::Result<Penalty> {
    let reasons: String = row.get(10)?;
    let photos: String = row.get(11)?;
    let hazard_ids: String = row.get(17)?;
    Ok(Penalty {
        id: row.get(0)?,
        project_id: row.get(1)?,
        serial: row.get(2)?,
        occur_date: row.get(3)?,
        occur_time: row.get(4)?,
        project_name: row.get(5)?,
        unit: row.get(6)?,
        manager: row.get(7)?,
        inspector: row.get(8)?,
        amount: row.get(9)?,
        reasons: serde_json::from_str(&reasons).unwrap_or_default(),
        photos: serde_json::from_str(&photos).unwrap_or_default(),
        account_name: row.get(12)?,
        account_no: row.get(13)?,
        account_bank: row.get(14)?,
        created_at: row.get(15)?,
        updated_at: row.get(16)?,
        hazard_ids: serde_json::from_str(&hazard_ids).unwrap_or_default(),
        sig_off: row.get(18)?,
    })
}

pub fn list_penalties(conn: &Connection, project_id: &str) -> Result<Vec<Penalty>> {
    let sql = format!(
        "SELECT {PEN_COLS} FROM penalty WHERE project_id = ?1 ORDER BY occur_date DESC, serial DESC"
    );
    let mut stmt = conn.prepare(&sql)?;
    let rows = stmt.query_map(params![project_id], map_penalty)?;
    let mut out = Vec::new();
    for row in rows {
        out.push(row?);
    }
    Ok(out)
}

pub fn find_penalty(conn: &Connection, id: &str) -> Result<Penalty> {
    let sql = format!("SELECT {PEN_COLS} FROM penalty WHERE id = ?1");
    conn.query_row(&sql, params![id], map_penalty)
        .map_err(|e| match e {
            rusqlite::Error::QueryReturnedNoRows => AppError::NotFound("这张处罚单不存在".into()),
            other => AppError::Db(other),
        })
}

/// 表格编号：WY-AQ-<YYYYMMDD>-NN，同一天从 01 往上顺延
pub fn next_serial(conn: &Connection, project_id: &str, date: &str) -> Result<String> {
    let day = date.replace('-', "");
    let prefix = format!("WY-AQ-{day}-");
    let last: Option<String> = conn
        .query_row(
            "SELECT serial FROM penalty WHERE project_id = ?1 AND serial LIKE ?2 \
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
    // 手工改过编号也可能撞号，往上找一个没被占的
    loop {
        let candidate = format!("{prefix}{n:02}");
        let used: i64 = conn.query_row(
            "SELECT COUNT(*) FROM penalty WHERE project_id = ?1 AND serial = ?2",
            params![project_id, candidate],
            |row| row.get(0),
        )?;
        if used == 0 {
            return Ok(candidate);
        }
        n += 1;
    }
}

fn clean_reasons(input: &[String]) -> Vec<String> {
    let mut out: Vec<String> = input
        .iter()
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
        .collect();
    out.truncate(9); // 一页放得下的条数，再多就换开一张
    out
}

fn clean_photos(input: &[String]) -> Result<Vec<String>> {
    let mut out: Vec<String> = Vec::new();
    for p in input {
        let p = p.trim();
        if p.is_empty() {
            continue;
        }
        if !crate::media::is_photo(p) {
            return Err(AppError::Invalid("现场照片格式不对，请重新选择 JPG / PNG 图片".into()));
        }
        if p.len() > 4_000_000 {
            return Err(AppError::Invalid("单张现场照片太大（超过 4MB），请压缩后再试".into()));
        }
        out.push(crate::media::store(p));
        if out.len() == 4 {
            break;
        }
    }
    Ok(out)
}

pub fn save_penalty(conn: &Connection, input: &PenaltyInput) -> Result<Penalty> {
    if input.occur_date.trim().is_empty() {
        return Err(AppError::Invalid("先选一下违约日期".into()));
    }
    if input.unit.trim().is_empty() {
        return Err(AppError::Invalid("「责任单位」不能空着，写清楚是哪个班组或分包".into()));
    }
    if input.amount < 0 {
        return Err(AppError::Invalid("罚款金额不能是负数".into()));
    }
    let reasons = clean_reasons(&input.reasons);
    if reasons.is_empty() {
        return Err(AppError::Invalid("「罚款事由」至少写一条".into()));
    }
    let photos = clean_photos(&input.photos)?;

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
        next_serial(conn, &input.project_id, &input.occur_date)?
    } else {
        input.serial.trim().to_string()
    };

    let reasons_json = serde_json::to_string(&reasons).unwrap_or_else(|_| "[]".into());
    let photos_json = serde_json::to_string(&photos).unwrap_or_else(|_| "[]".into());
    let hazard_ids: Vec<String> = input
        .hazard_ids
        .iter()
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
        .collect();
    let hazard_ids_json = serde_json::to_string(&hazard_ids).unwrap_or_else(|_| "[]".into());

    let saved_id = match input.id.as_deref() {
        Some(id) if !id.is_empty() => {
            let clash: i64 = conn.query_row(
                "SELECT COUNT(*) FROM penalty WHERE project_id = ?1 AND serial = ?2 AND id <> ?3",
                params![input.project_id, serial, id],
                |row| row.get(0),
            )?;
            if clash > 0 {
                return Err(AppError::Invalid(format!("编号「{serial}」已经被别的单子占用")));
            }
            let affected = conn.execute(
                "UPDATE penalty SET serial = ?2, occur_date = ?3, occur_time = ?4, \
                 project_name = ?5, unit = ?6, manager = ?7, inspector = ?8, amount = ?9, \
                 reasons_json = ?10, photos_json = ?11, account_name = ?12, account_no = ?13, \
                 account_bank = ?14, updated_at = datetime('now','localtime'), hazard_ids = ?15, sig_off = ?16 \
                 WHERE id = ?1",
                params![
                    id,
                    serial,
                    input.occur_date,
                    input.occur_time,
                    project_name,
                    input.unit.trim(),
                    input.manager,
                    input.inspector,
                    input.amount,
                    reasons_json,
                    photos_json,
                    input.account_name,
                    input.account_no,
                    input.account_bank,
                    hazard_ids_json,
                    input.sig_off,
                ],
            )?;
            if affected == 0 {
                return Err(AppError::NotFound("这张处罚单已经被删掉了".into()));
            }
            id.to_string()
        }
        _ => {
            let id = new_id("pen");
            conn.execute(
                "INSERT INTO penalty (id, project_id, serial, occur_date, occur_time, project_name, \
                 unit, manager, inspector, amount, reasons_json, photos_json, account_name, \
                 account_no, account_bank, hazard_ids, sig_off) \
                 VALUES (?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,?11,?12,?13,?14,?15,?16,?17)",
                params![
                    id,
                    input.project_id,
                    serial,
                    input.occur_date,
                    input.occur_time,
                    project_name,
                    input.unit.trim(),
                    input.manager,
                    input.inspector,
                    input.amount,
                    reasons_json,
                    photos_json,
                    input.account_name,
                    input.account_no,
                    input.account_bank,
                    hazard_ids_json,
                    input.sig_off,
                ],
            )?;
            id
        }
    };

    // 台账上的「已处罚」标记：先擦掉这张单原来的关联，再按本次勾选重写
    crate::ledger::unlink_penalty(conn, &saved_id)?;
    crate::ledger::link_penalty(conn, &hazard_ids, &saved_id)?;
    find_penalty(conn, &saved_id)
}

pub fn delete_penalty(conn: &Connection, id: &str) -> Result<()> {
    let affected = conn.execute("DELETE FROM penalty WHERE id = ?1", params![id])?;
    if affected == 0 {
        return Err(AppError::NotFound("这张处罚单不存在".into()));
    }
    // 单子没了，台账上不能还挂着「已处罚」
    crate::ledger::unlink_penalty(conn, id)?;
    Ok(())
}

/* ============================ 收款账户预设 ============================ */

const ACC_COLS: &str = "id, project_id, account_name, account_no, bank, sort";

fn map_account(row: &rusqlite::Row<'_>) -> rusqlite::Result<PenaltyAccount> {
    Ok(PenaltyAccount {
        id: row.get(0)?,
        project_id: row.get(1)?,
        account_name: row.get(2)?,
        account_no: row.get(3)?,
        bank: row.get(4)?,
        sort: row.get(5)?,
    })
}

pub fn list_accounts(conn: &Connection, project_id: &str) -> Result<Vec<PenaltyAccount>> {
    let sql = format!(
        "SELECT {ACC_COLS} FROM penalty_account WHERE project_id = ?1 ORDER BY sort, created_at"
    );
    let mut stmt = conn.prepare(&sql)?;
    let rows = stmt.query_map(params![project_id], map_account)?;
    let mut out = Vec::new();
    for row in rows {
        out.push(row?);
    }
    Ok(out)
}

pub fn save_account(conn: &Connection, input: &PenaltyAccountInput) -> Result<PenaltyAccount> {
    if input.account_name.trim().is_empty() && input.account_no.trim().is_empty() {
        return Err(AppError::Invalid("账户名称和账号至少填一项".into()));
    }
    let id = match input.id.as_deref() {
        Some(id) if !id.is_empty() => id.to_string(),
        _ => new_id("pacc"),
    };
    // 放进来的排到最前，开单时列表里第一个就是默认账户
    let sort = if input.make_default {
        let min: i64 = conn
            .query_row(
                "SELECT COALESCE(MIN(sort), 0) FROM penalty_account WHERE project_id = ?1",
                params![input.project_id],
                |row| row.get(0),
            )
            .unwrap_or(0);
        min - 1
    } else {
        input.sort
    };
    conn.execute(
        "INSERT INTO penalty_account (id, project_id, account_name, account_no, bank, sort) \
         VALUES (?1,?2,?3,?4,?5,?6) \
         ON CONFLICT(id) DO UPDATE SET account_name = excluded.account_name, \
         account_no = excluded.account_no, bank = excluded.bank, sort = excluded.sort",
        params![
            id,
            input.project_id,
            input.account_name.trim(),
            input.account_no.trim(),
            input.bank.trim(),
            sort
        ],
    )?;
    Ok(conn.query_row(
        &format!("SELECT {ACC_COLS} FROM penalty_account WHERE id = ?1"),
        params![id],
        map_account,
    )?)
}

pub fn delete_account(conn: &Connection, id: &str) -> Result<()> {
    let affected = conn.execute("DELETE FROM penalty_account WHERE id = ?1", params![id])?;
    if affected == 0 {
        return Err(AppError::NotFound("这个账户不存在".into()));
    }
    Ok(())
}

/* ============================ 企业 Logo 配置 ============================ */

pub fn get_config(conn: &Connection, project_id: &str) -> Result<PenaltyConfig> {
    let row: Option<(String, String)> = conn
        .query_row(
            "SELECT logo, header FROM penalty_config WHERE project_id = ?1",
            params![project_id],
            |row| Ok((row.get(0)?, row.get(1)?)),
        )
        .ok();
    let (logo, header) = row.unwrap_or_default();
    Ok(PenaltyConfig {
        project_id: project_id.to_string(),
        logo,
        // 没自定义就回落到内置抬头
        header: if header.trim().is_empty() {
            DEFAULT_HEADER.to_string()
        } else {
            header
        },
    })
}

pub fn save_config(conn: &Connection, config: &PenaltyConfig) -> Result<PenaltyConfig> {
    let logo = config.logo.trim();
    if !logo.is_empty() && !crate::media::is_photo(logo) {
        return Err(AppError::Invalid("Logo 图片格式不对，请重新选择 PNG 图片".into()));
    }
    if crate::media::is_data_url(logo) && logo.len() > 1_500_000 {
        return Err(AppError::Invalid("Logo 图片太大（超过 1.5MB），请裁小一点".into()));
    }
    // 落盘成 photos/ 下的文件，库里只留相对路径（空串保持空串 = 用内置 Logo）
    let logo = if logo.is_empty() {
        String::new()
    } else {
        crate::media::store(logo)
    };
    // 抬头只排一行，太长会把表格右上角挤变形
    let header = config.header.trim();
    if header.chars().count() > 40 {
        return Err(AppError::Invalid("表头最多 40 个字，再长就塞不进第一行了".into()));
    }
    // 与内置文案相同就存空串，方便以后统一改默认值
    let header = if header == DEFAULT_HEADER { "" } else { header };
    conn.execute(
        "INSERT INTO penalty_config (project_id, logo, header) VALUES (?1, ?2, ?3) \
         ON CONFLICT(project_id) DO UPDATE SET logo = excluded.logo, header = excluded.header, \
         updated_at = datetime('now','localtime')",
        params![config.project_id, logo, header],
    )?;
    get_config(conn, &config.project_id)
}

/* ============================ 打开工具时一次取全 ============================ */

/// 打开工具时一次取全：单位候选与默认签字人统一走 defaults，跟检查记录同一套口径
pub fn bootstrap(conn: &Connection, project_id: &str, today: &str) -> Result<PenaltyBootstrap> {
    let units_detail = crate::defaults::unit_options(conn, project_id)?;
    let units = units_detail.iter().map(|u| u.name.clone()).collect();

    Ok(PenaltyBootstrap {
        config: get_config(conn, project_id)?,
        default_logo: default_logo_data_url(),
        accounts: list_accounts(conn, project_id)?,
        units,
        unit_details: units_detail,
        manager: crate::defaults::manager(conn, project_id),
        inspector: crate::defaults::inspector(conn, project_id),
        next_serial: next_serial(conn, project_id, today)?,
        penalties: list_penalties(conn, project_id)?,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::db::open_in_memory;
    use crate::repo;

    fn seed(conn: &Connection) -> String {
        let project = repo::current_project(conn).unwrap();
        project.id
    }

    fn draft(project_id: &str) -> PenaltyInput {
        PenaltyInput {
            id: None,
            project_id: project_id.into(),
            serial: String::new(),
            occur_date: "2026-12-10".into(),
            occur_time: "16:51".into(),
            project_name: String::new(),
            unit: "砌筑班组".into(),
            manager: "李伟".into(),
            inspector: "王建国".into(),
            amount: 2000,
            reasons: vec![" 高处作业人员未佩戴安全带 ".into(), "".into()],
            photos: vec![],
            account_name: "中国五冶集团示例分公司".into(),
            account_no: "5100 1234 5678".into(),
            account_bank: "建行示例分行".into(),
            hazard_ids: vec![],
            sig_off: String::new(),
        }
    }

    #[test]
    fn serial_numbering_rolls_per_day() {
        let conn = open_in_memory().unwrap();
        let project_id = seed(&conn);
        let a = save_penalty(&conn, &draft(&project_id)).unwrap();
        assert_eq!(a.serial, "WY-AQ-20261210-01");
        let b = save_penalty(&conn, &draft(&project_id)).unwrap();
        assert_eq!(b.serial, "WY-AQ-20261210-02");
        // 换一天从 01 重新开始
        let mut d = draft(&project_id);
        d.occur_date = "2026-12-11".into();
        let c = save_penalty(&conn, &d).unwrap();
        assert_eq!(c.serial, "WY-AQ-20261211-01");
        // 空事由被清掉，只剩一条
        assert_eq!(a.reasons, vec!["高处作业人员未佩戴安全带".to_string()]);
        assert_eq!(a.project_name, repo::current_project(&conn).unwrap().name);
    }

    #[test]
    fn serial_can_be_edited_but_not_duplicated() {
        let conn = open_in_memory().unwrap();
        let project_id = seed(&conn);
        let a = save_penalty(&conn, &draft(&project_id)).unwrap();
        let mut d = draft(&project_id);
        d.serial = "WY-AQ-20261210-01".into();
        assert!(save_penalty(&conn, &d).is_err(), "重复编号必须被拒绝");
        d.serial = "WY-AQ-20261210-09".into();
        let b = save_penalty(&conn, &d).unwrap();
        assert_eq!(b.serial, "WY-AQ-20261210-09");
        // 编辑 A 改成 B 的编号也要被拒
        let mut edit = draft(&project_id);
        edit.id = Some(a.id.clone());
        edit.serial = "WY-AQ-20261210-09".into();
        assert!(save_penalty(&conn, &edit).is_err());
    }

    #[test]
    fn rejects_empty_unit_and_reason() {
        let conn = open_in_memory().unwrap();
        let project_id = seed(&conn);
        let mut d = draft(&project_id);
        d.unit = "  ".into();
        assert!(save_penalty(&conn, &d).is_err());
        let mut d = draft(&project_id);
        d.reasons = vec!["   ".into()];
        assert!(save_penalty(&conn, &d).is_err());
    }

    #[test]
    fn accounts_default_first_and_config_roundtrip() {
        let conn = open_in_memory().unwrap();
        let project_id = seed(&conn);
        let a = save_account(
            &conn,
            &PenaltyAccountInput {
                id: None,
                project_id: project_id.clone(),
                account_name: "中国五冶".into(),
                account_no: "6222".into(),
                bank: "工行".into(),
                sort: 0,
                make_default: false,
            },
        )
        .unwrap();
        let b = save_account(
            &conn,
            &PenaltyAccountInput {
                id: None,
                project_id: project_id.clone(),
                account_name: "四川分公司".into(),
                account_no: "5100".into(),
                bank: "建行".into(),
                sort: 0,
                make_default: true,
            },
        )
        .unwrap();
        let list = list_accounts(&conn, &project_id).unwrap();
        assert_eq!(list[0].id, b.id, "设为默认的账户要排第一");
        assert_eq!(list[1].id, a.id);

        let cfg = save_config(
            &conn,
            &PenaltyConfig {
                project_id: project_id.clone(),
                logo: "data:image/png;base64,AAAA".into(),
                header: DEFAULT_HEADER.into(),
            },
        )
        .unwrap();
        assert_eq!(cfg.logo, "data:image/png;base64,AAAA");
        assert_eq!(get_config(&conn, &project_id).unwrap().logo, cfg.logo);
        assert_eq!(cfg.header, DEFAULT_HEADER, "没改抬头时回落成内置文案");

        // 自定义抬头要能存下来，改回内置文案时存空串
        let custom = save_config(
            &conn,
            &PenaltyConfig {
                project_id: project_id.clone(),
                logo: String::new(),
                header: "  五冶集团  安全检查表  ".into(),
            },
        )
        .unwrap();
        assert_eq!(custom.header, "五冶集团  安全检查表");
        assert_eq!(get_config(&conn, &project_id).unwrap().header, custom.header);

        let back = save_config(
            &conn,
            &PenaltyConfig {
                project_id: project_id.clone(),
                logo: String::new(),
                header: format!("  {DEFAULT_HEADER} "),
            },
        )
        .unwrap();
        assert_eq!(back.header, DEFAULT_HEADER);
        let stored: String = conn
            .query_row(
                "SELECT header FROM penalty_config WHERE project_id = ?1",
                params![project_id],
                |row| row.get(0),
            )
            .unwrap();
        assert_eq!(stored, "", "内置文案存空串，方便以后统一改默认值");
    }
}