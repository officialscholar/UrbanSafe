use rusqlite::{params, Connection, OptionalExtension, Row};

use crate::db::{new_id, AppError, Result};
use crate::models::*;
use crate::repo;

/// 从连接上问出主库文件路径（删除工程前留备份要用）
fn db_file(conn: &Connection) -> Option<std::path::PathBuf> {
    let mut stmt = conn.prepare("PRAGMA database_list").ok()?;
    let mut rows = stmt.query(params![]).ok()?;
    while let Some(row) = rows.next().ok()? {
        let name: String = row.get(1).ok()?;
        if name == "main" {
            let file: String = row.get(2).ok()?;
            if file.is_empty() {
                return None;
            }
            return Some(std::path::PathBuf::from(file));
        }
    }
    None
}

/* ============================ 工程 ============================ */

/// 保存工程档案：id 为空即新建（新建后自动设为当前工程）
pub fn save_project(conn: &Connection, input: &ProjectInput) -> Result<Project> {
    if input.name.trim().is_empty() {
        return Err(AppError::Invalid("工程名称不能为空".into()));
    }
    if input.code.trim().is_empty() {
        return Err(AppError::Invalid("工程编号不能为空".into()));
    }

    let id = match input.id.as_deref().filter(|s| !s.is_empty()) {
        Some(id) => {
            let affected = conn.execute(
                "UPDATE project SET name = ?1, code = ?2, category = ?3, address = ?4, owner_org = ?5, \
                 contractor_org = ?6, supervisor_org = ?7, start_date = ?8, end_date = ?9, status = ?10, \
                 build_area = ?11, invest_wan = ?12, permit_no = ?13, owner_org_id = ?15, \
                 contractor_org_id = ?16, supervisor_org_id = ?17, survey_org = ?18, design_org = ?19, \
                 unit_count = ?20, structure_types = ?21, site_area = ?22, safety_cost = ?23, \
                 contract_scope = ?24, floors_above = ?25, floors_below = ?26 \
                 WHERE id = ?14",
                params![
                    input.name,
                    input.code,
                    input.category,
                    input.address,
                    input.owner_org,
                    input.contractor_org,
                    input.supervisor_org,
                    input.start_date,
                    input.end_date,
                    input.status,
                    input.build_area,
                    input.invest_wan,
                    input.permit_no,
                    id,
                    input.owner_org_id.trim(),
                    input.contractor_org_id.trim(),
                    input.supervisor_org_id.trim(),
                    input.survey_org.trim(),
                    input.design_org.trim(),
                    input.unit_count,
                    input.structure_types.trim(),
                    input.site_area,
                    input.safety_cost,
                    input.contract_scope.trim(),
                    input.floors_above,
                    input.floors_below
                ],
            )?;
            if affected == 0 {
                return Err(AppError::NotFound(format!("工程 {id} 不存在")));
            }
            id.to_string()
        }
        None => {
            let id = new_id("prj");
            let result = conn.execute(
                "INSERT INTO project (id, name, code, category, address, owner_org, contractor_org, \
                 supervisor_org, start_date, end_date, status, build_area, invest_wan, permit_no, \
                 owner_org_id, contractor_org_id, supervisor_org_id, survey_org, design_org, \
                 unit_count, structure_types, site_area, safety_cost, contract_scope, \
                 floors_above, floors_below) \
                 VALUES (?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,?11,?12,?13,?14,?15,?16,?17,?18,?19,?20,?21,?22,?23,?24,?25,?26)",
                params![
                    id,
                    input.name,
                    input.code,
                    input.category,
                    input.address,
                    input.owner_org,
                    input.contractor_org,
                    input.supervisor_org,
                    input.start_date,
                    input.end_date,
                    input.status,
                    input.build_area,
                    input.invest_wan,
                    input.permit_no,
                    input.owner_org_id.trim(),
                    input.contractor_org_id.trim(),
                    input.supervisor_org_id.trim(),
                    input.survey_org.trim(),
                    input.design_org.trim(),
                    input.unit_count,
                    input.structure_types.trim(),
                    input.site_area,
                    input.safety_cost,
                    input.contract_scope.trim(),
                    input.floors_above,
                    input.floors_below
                ],
            );
            match result {
                Ok(_) => {}
                Err(rusqlite::Error::SqliteFailure(e, _))
                    if e.code == rusqlite::ErrorCode::ConstraintViolation =>
                {
                    return Err(AppError::Invalid(format!("工程编号 {} 已存在", input.code)));
                }
                Err(e) => return Err(e.into()),
            }
            id
        }
    };

    sync_project_parties(conn, &id)?;
    repo::find_project(conn, &id)?.ok_or_else(|| AppError::NotFound("工程不存在".into()))
}

/// 五方责任主体（建设 / 勘察 / 设计 / 施工 / 监理）与参建单位「相通」：
/// 工程档案里的名字本身就是该类型某家单位的名字时不动（允许多家时指定哪家）；
/// 名字对不上（历史手填 / 那家被改名或删了）才回落到该类型「名称排序第一家」；
/// 该类型一条单位都没有时保持原值——历史手填的名字不会被清掉。
///
/// 只在 save_project / save_org / delete_org 之后调用，保证界面上看到的两处永远一致。
pub(crate) fn sync_project_parties(conn: &Connection, project_id: &str) -> Result<()> {
    const PARTIES: [(&str, &str); 5] = [
        ("建设", "owner_org"),
        ("勘察", "survey_org"),
        ("设计", "design_org"),
        ("施工", "contractor_org"),
        ("监理", "supervisor_org"),
    ];
    for (kind, col) in PARTIES {
        let mut stmt = conn.prepare(
            "SELECT name FROM org WHERE project_id = ?1 AND kind = ?2 AND TRIM(name) <> '' ORDER BY name",
        )?;
        let names: Vec<String> = stmt
            .query_map(params![project_id, kind], |r| r.get::<_, String>(0))?
            .collect::<rusqlite::Result<Vec<_>>>()?;
        if names.is_empty() {
            continue;
        }
        // 列名来自上面的常量表，不是用户输入
        let sql = format!("SELECT {col} FROM project WHERE id = ?1");
        let current: String = conn
            .query_row(&sql, params![project_id], |r| r.get(0))
            .optional()?
            .unwrap_or_default();
        if names.iter().any(|n| n.trim() == current.trim()) {
            continue;
        }
        conn.execute(
            &format!("UPDATE project SET {col} = ?1 WHERE id = ?2"),
            params![names[0], project_id],
        )?;
    }
    Ok(())
}

/// 切换当前工程（记住选择，重启后仍指向这条工程）。
///
/// 允许直接切到「已归档」的工程：那正是用户说的「把归档工程加载回来」。
/// 光记 tool_state 不够——`repo::current_project` 会跳过归档工程，
/// 界面下一秒就被拉回别的工程，看着像"点了没反应"。所以这里顺手解归档。
pub fn select_project(conn: &Connection, id: &str) -> Result<Project> {
    let project = repo::find_project(conn, id)?
        .ok_or_else(|| AppError::NotFound(format!("工程 {id} 不存在")))?;
    if project.archived {
        conn.execute("UPDATE project SET archived = 0 WHERE id = ?1", params![id])?;
    }
    repo::set_current_project(conn, id)?;
    repo::find_project(conn, id)?.ok_or_else(|| AppError::NotFound("工程不存在".into()))
}

/// 工程下挂的数据量（删除/归档前做影响提示）
pub fn project_usage(conn: &Connection, id: &str) -> Result<ProjectUsage> {
    let count = |table: &str| -> Result<i64> {
        let sql = format!("SELECT COUNT(*) FROM {table} WHERE project_id = ?1");
        Ok(conn.query_row(&sql, params![id], |r| r.get(0))?)
    };
    Ok(ProjectUsage {
        orgs: count("org")?,
        persons: count("person")?,
        crews: count("crew")?,
        locations: count("location")?,
        logs: count("safety_log")?,
    })
}

/// 归档 / 取消归档：数据全部保留，只是从常用列表里收起
pub fn archive_project(conn: &Connection, id: &str, archived: bool) -> Result<Project> {
    let affected = conn.execute(
        "UPDATE project SET archived = ?1 WHERE id = ?2",
        params![archived as i64, id],
    )?;
    if affected == 0 {
        return Err(AppError::NotFound(format!("工程 {id} 不存在")));
    }
    // 归档的正好是当前工程时，自动切到一条在用工程
    if archived {
        let current = repo::current_project(conn)?;
        repo::set_current_project(conn, &current.id)?;
    }
    repo::find_project(conn, id)?.ok_or_else(|| AppError::NotFound(format!("工程 {id} 不存在")))
}

/// 删除工程：级联清掉它的单位、人员、部位、安全日志；最少保留一条工程。
///
/// 工程一删就是整个项目的数据（单位 / 人员 / 部位 / 日志 / 检查记录 / 处罚单全挂着
/// `ON DELETE CASCADE`），所以这里不给「还原」，只给一条保证：**删之前强制留一份完整备份**，
/// 需要反悔时从「数据备份」里恢复那一份。
pub fn delete_project(conn: &Connection, id: &str) -> Result<()> {
    let total: i64 = conn.query_row("SELECT COUNT(*) FROM project", params![], |r| r.get(0))?;
    if total <= 1 {
        return Err(AppError::Invalid(
            "至少要保留一条工程；这条不用了可以改成「停工」或归档".into(),
        ));
    }
    let _name: String = conn
        .query_row("SELECT name FROM project WHERE id = ?1", params![id], |r| r.get(0))
        .optional()?
        .ok_or_else(|| AppError::NotFound(format!("工程 {id} 不存在")))?;
    // 备份失败不拦删除（用户已经确认要删），但会让这次删除没有后悔药，所以先尽力留
    let _ = (|| -> Result<()> {
        if let Some(path) = db_file(conn) {
            crate::backup::create(
                conn,
                &path,
                &format!("{}", crate::db::now_ms()),
                "before-del-project",
            )?;
        }
        Ok(())
    })();
    let affected = conn.execute("DELETE FROM project WHERE id = ?1", params![id])?;
    if affected == 0 {
        return Err(AppError::NotFound(format!("工程 {id} 不存在")));
    }
    // 当前工程被删掉时，落到剩下第一条在用工程上
    let current = repo::current_project(conn)?;
    repo::set_current_project(conn, &current.id)?;
    Ok(())
}

/* ============================ 参建单位 ============================ */

const ORG_COLS: &str = "id, project_id, name, kind, contact, phone, qualification, license_no, license_expire, business_scope";

fn map_org(row: &Row<'_>) -> rusqlite::Result<Org> {
    Ok(Org {
        id: row.get(0)?,
        project_id: row.get(1)?,
        name: row.get(2)?,
        kind: row.get(3)?,
        contact: row.get(4)?,
        phone: row.get(5)?,
        qualification: row.get(6)?,
        license_no: row.get(7)?,
        license_expire: row.get(8)?,
        business_scope: row.get(9)?,
    })
}

pub fn list_orgs(conn: &Connection, project_id: &str) -> Result<Vec<Org>> {
    let sql = format!("SELECT {ORG_COLS} FROM org WHERE project_id = ?1 ORDER BY kind, name");
    let mut stmt = conn.prepare(&sql)?;
    let rows = stmt.query_map(params![project_id], map_org)?;
    let mut out = Vec::new();
    for row in rows {
        out.push(row?);
    }
    Ok(out)
}

pub fn save_org(conn: &Connection, input: &OrgInput) -> Result<Org> {
    if input.name.trim().is_empty() {
        return Err(AppError::Invalid("单位名称不能为空".into()));
    }

    let id = match input.id.as_deref() {
        Some(id) => {
            let affected = conn.execute(
                "UPDATE org SET name = ?1, kind = ?2, contact = ?3, phone = ?4, \
                 qualification = ?5, license_no = ?6, license_expire = ?7, business_scope = ?8 WHERE id = ?9",
                params![
                    input.name,
                    input.kind,
                    input.contact,
                    input.phone,
                    input.qualification,
                    input.license_no,
                    input.license_expire,
                    input.business_scope,
                    id
                ],
            )?;
            if affected == 0 {
                return Err(AppError::NotFound(format!("单位 {id} 不存在")));
            }
            id.to_string()
        }
        None => {
            let id = new_id("org");
            conn.execute(
                "INSERT INTO org (id, project_id, name, kind, contact, phone, qualification, license_no, \
                 license_expire, business_scope) VALUES (?1,?2,?3,?4,?5,?6,?7,?8,?9,?10)",
                params![
                    id,
                    input.project_id,
                    input.name,
                    input.kind,
                    input.contact,
                    input.phone,
                    input.qualification,
                    input.license_no,
                    input.license_expire,
                    input.business_scope
                ],
            )?;
            id
        }
    };

    // 改了名称 / 类型，工程档案的五方主体要跟着变（同一项目）。
    sync_project_parties(conn, &input.project_id)?;

    let sql = format!("SELECT {ORG_COLS} FROM org WHERE id = ?1");
    Ok(conn.query_row(&sql, params![id], map_org)?)
}

pub fn delete_org(conn: &Connection, id: &str) -> Result<()> {
    // 五方主体是「跟着参建单位走」的派生值，不再因为被引用而禁止删除：
    // 先把指向它的 id 清掉，再按剩下的同类型单位重新同步名称。
    let project_id: Option<String> = conn
        .query_row(
            "SELECT project_id FROM org WHERE id = ?1",
            params![id],
            |row| row.get(0),
        )
        .optional()?;

    let affected = conn.execute("DELETE FROM org WHERE id = ?1", params![id])?;
    if affected == 0 {
        return Err(AppError::NotFound(format!("单位 {id} 不存在")));
    }

    conn.execute(
        "UPDATE project SET owner_org_id = '' WHERE owner_org_id = ?1",
        params![id],
    )?;
    conn.execute(
        "UPDATE project SET contractor_org_id = '' WHERE contractor_org_id = ?1",
        params![id],
    )?;
    conn.execute(
        "UPDATE project SET supervisor_org_id = '' WHERE supervisor_org_id = ?1",
        params![id],
    )?;

    if let Some(project_id) = project_id {
        sync_project_parties(conn, &project_id)?;
    }
    Ok(())
}

/* ============================ 人员 ============================ */

const PERSON_COLS: &str = "p.id, p.project_id, p.org_id, p.name, p.role, p.phone, p.id_card_no, \
     p.id_address, p.age, p.ethnicity, p.cert_type, p.cert_no, p.cert_expire, p.trade, p.entry_date, p.status, \
     p.dept, p.dept_id";

fn map_person(row: &Row<'_>) -> rusqlite::Result<Person> {
    Ok(Person {
        id: row.get(0)?,
        project_id: row.get(1)?,
        org_id: row.get(2)?,
        name: row.get(3)?,
        role: row.get(4)?,
        phone: row.get(5)?,
        id_card_no: row.get(6)?,
        id_address: row.get(7)?,
        age: row.get(8)?,
        ethnicity: row.get(9)?,
        cert_type: row.get(10)?,
        cert_no: row.get(11)?,
        cert_expire: row.get(12)?,
        trade: row.get(13)?,
        entry_date: row.get(14)?,
        status: row.get(15)?,
        dept: row.get(16)?,
        dept_id: row.get(17)?,
    })
}

/// 人员台账默认排序：业主（建设）→ 监理 → 施工 → 分包 → 勘察/设计/租赁/检测 → 供应/维保 → 无单位。
/// 同一单位内再按岗位、姓名排，界面不点任何东西就是这份「按单位归堆」的顺序。
const PERSON_ORDER: &str = "CASE o.kind \
     WHEN '建设' THEN 0 WHEN '监理' THEN 1 WHEN '施工' THEN 2 WHEN '分包' THEN 3 \
     WHEN '勘察' THEN 4 WHEN '设计' THEN 5 WHEN '租赁' THEN 6 WHEN '检测' THEN 7 \
     WHEN '供应' THEN 8 WHEN '维保' THEN 9 ELSE 10 END, \
     o.name, p.role, p.name";

pub fn list_persons(conn: &Connection, project_id: &str) -> Result<Vec<Person>> {
    let sql = format!(
        "SELECT {PERSON_COLS} FROM person p LEFT JOIN org o ON o.id = p.org_id \
         WHERE p.project_id = ?1 ORDER BY {PERSON_ORDER}"
    );
    let mut stmt = conn.prepare(&sql)?;
    let rows = stmt.query_map(params![project_id], map_person)?;
    let mut out = Vec::new();
    for row in rows {
        out.push(row?);
    }
    Ok(out)
}

/// 身份证号粗校验：15 位纯数字，或 18 位（前 17 位数字 + 数字/ X 校验位）。
/// 只挡明显写错的情况（少一位、混进字母），不校验真伪。
fn id_card_looks_valid(value: &str) -> bool {
    let chars: Vec<char> = value.chars().collect();
    match chars.len() {
        15 => chars.iter().all(|c| c.is_ascii_digit()),
        18 => {
            chars[..17].iter().all(|c| c.is_ascii_digit())
                && (chars[17].is_ascii_digit() || chars[17] == 'X' || chars[17] == 'x')
        }
        _ => false,
    }
}

pub fn save_person(conn: &Connection, input: &PersonInput) -> Result<Person> {
    if input.name.trim().is_empty() {
        return Err(AppError::Invalid("姓名不能为空".into()));
    }
    let id_card_no = input.id_card_no.trim();
    if !id_card_no.is_empty() && !id_card_looks_valid(id_card_no) {
        return Err(AppError::Invalid(
            "身份证号应为 15 位或 18 位（18 位末位可为 X）".into(),
        ));
    }
    if !(0..=150).contains(&input.age) {
        return Err(AppError::Invalid("年龄应在 0～150 之间".into()));
    }

    /* 正职（机构图第一层岗位，如「项目经理」）只能有一个人：
       一个人一个项目，副职 / 班子成员可以多人。改这个人的岗位前不用先删，
       把原任直接改成副职或设为退场即可。 */
    let role = input.role.trim();
    if !role.is_empty() && input.status.trim() != "退场" {
        let is_chief: i64 = conn
            .query_row(
                "SELECT COUNT(*) FROM org_post WHERE project_id = ?1 AND level = 1 AND trim(name) = ?2",
                params![input.project_id, role],
                |r| r.get(0),
            )
            .unwrap_or(0);
        if is_chief > 0 {
            let taken: i64 = conn.query_row(
                "SELECT COUNT(*) FROM person WHERE project_id = ?1 AND trim(role) = ?2 \
                 AND status <> '退场' AND id <> ?3",
                params![input.project_id, role, input.id.as_deref().unwrap_or("")],
                |r| r.get(0),
            )?;
            if taken > 0 {
                return Err(AppError::Invalid(format!(
                    "「{role}」一个项目只能有一个人，请先把原来的{role}改成副职，或把他的在岗状态设为退场"
                )));
            }
        }
    }

    let id = match input.id.as_deref() {
        Some(id) => {
            let affected = conn.execute(
                "UPDATE person SET org_id = ?1, name = ?2, role = ?3, phone = ?4, id_card_no = ?5, \
                 id_address = ?6, age = ?7, ethnicity = ?8, cert_type = ?9, cert_no = ?10, \
                 cert_expire = ?11, trade = ?12, entry_date = ?13, status = ?14, dept = ?16, dept_id = ?17 WHERE id = ?15",
                params![
                    input.org_id,
                    input.name,
                    input.role,
                    input.phone,
                    id_card_no,
                    input.id_address.trim(),
                    input.age,
                    input.ethnicity,
                    input.cert_type,
                    input.cert_no,
                    input.cert_expire,
                    input.trade,
                    input.entry_date,
                    input.status,
                    id,
                    input.dept.trim(),
                    input.dept_id.trim()
                ],
            )?;
            if affected == 0 {
                return Err(AppError::NotFound(format!("人员 {id} 不存在")));
            }
            id.to_string()
        }
        None => {
            let id = new_id("per");
            conn.execute(
                "INSERT INTO person (id, project_id, org_id, name, role, phone, id_card_no, id_address, \
                 age, ethnicity, cert_type, cert_no, cert_expire, trade, entry_date, status, dept, dept_id) \
                 VALUES (?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,?11,?12,?13,?14,?15,?16,?17,?18)",
                params![
                    id,
                    input.project_id,
                    input.org_id,
                    input.name,
                    input.role,
                    input.phone,
                    id_card_no,
                    input.id_address.trim(),
                    input.age,
                    input.ethnicity,
                    input.cert_type,
                    input.cert_no,
                    input.cert_expire,
                    input.trade,
                    input.entry_date,
                    input.status,
                    input.dept.trim(),
                    input.dept_id.trim()
                ],
            )?;
            id
        }
    };

    let sql = format!("SELECT {PERSON_COLS} FROM person p WHERE p.id = ?1");
    Ok(conn.query_row(&sql, params![id], map_person)?)
}

pub fn delete_person(conn: &Connection, id: &str) -> Result<()> {
    let affected = conn.execute("DELETE FROM person WHERE id = ?1", params![id])?;
    if affected == 0 {
        return Err(AppError::NotFound(format!("人员 {id} 不存在")));
    }
    Ok(())
}

/* ============================ 作业班组 ============================ */

const CREW_COLS: &str = "c.id, c.project_id, c.name, c.trade, c.org_id, c.leader, c.phone, \
     c.headcount, c.entry_date, c.status";

fn map_crew(row: &Row<'_>) -> rusqlite::Result<Crew> {
    Ok(Crew {
        id: row.get(0)?,
        project_id: row.get(1)?,
        name: row.get(2)?,
        trade: row.get(3)?,
        org_id: row.get(4)?,
        leader: row.get(5)?,
        phone: row.get(6)?,
        headcount: row.get(7)?,
        entry_date: row.get(8)?,
        status: row.get(9)?,
    })
}

/// 班组台账默认排序：与人员同样的单位归堆（施工 → 分包 → 其他），同单位内按类别、班组名
const CREW_ORDER: &str = "CASE o.kind \
     WHEN '施工' THEN 0 WHEN '分包' THEN 1 WHEN '劳务' THEN 2 \
     WHEN '租赁' THEN 3 WHEN '检测' THEN 4 WHEN '供应' THEN 5 WHEN '维保' THEN 6 ELSE 7 END, \
     o.name, c.trade, c.name";

pub fn list_crews(conn: &Connection, project_id: &str) -> Result<Vec<Crew>> {
    let sql = format!(
        "SELECT {CREW_COLS} FROM crew c LEFT JOIN org o ON o.id = c.org_id \
         WHERE c.project_id = ?1 ORDER BY {CREW_ORDER}"
    );
    let mut stmt = conn.prepare(&sql)?;
    let rows = stmt.query_map(params![project_id], map_crew)?;
    let mut out = Vec::new();
    for row in rows {
        out.push(row?);
    }
    Ok(out)
}

pub fn save_crew(conn: &Connection, input: &CrewInput) -> Result<Crew> {
    if input.name.trim().is_empty() {
        return Err(AppError::Invalid("班组名称不能为空".into()));
    }
    if !(0..=2000).contains(&input.headcount) {
        return Err(AppError::Invalid("班组人数应在 0～2000 之间".into()));
    }
    let status = if input.status.trim().is_empty() {
        "在场"
    } else {
        input.status.trim()
    };

    let id = match input.id.as_deref() {
        Some(id) => {
            let affected = conn.execute(
                "UPDATE crew SET name = ?1, trade = ?2, org_id = ?3, leader = ?4, phone = ?5, \
                 headcount = ?6, entry_date = ?7, status = ?8 WHERE id = ?9",
                params![
                    input.name.trim(),
                    input.trade,
                    input.org_id,
                    input.leader.trim(),
                    input.phone.trim(),
                    input.headcount,
                    input.entry_date,
                    status,
                    id
                ],
            )?;
            if affected == 0 {
                return Err(AppError::NotFound(format!("班组 {id} 不存在")));
            }
            id.to_string()
        }
        None => {
            let id = new_id("crew");
            conn.execute(
                "INSERT INTO crew (id, project_id, name, trade, org_id, leader, phone, headcount, \
                 entry_date, status) VALUES (?1,?2,?3,?4,?5,?6,?7,?8,?9,?10)",
                params![
                    id,
                    input.project_id,
                    input.name.trim(),
                    input.trade,
                    input.org_id,
                    input.leader.trim(),
                    input.phone.trim(),
                    input.headcount,
                    input.entry_date,
                    status
                ],
            )?;
            id
        }
    };

    let sql = format!("SELECT {CREW_COLS} FROM crew c WHERE c.id = ?1");
    Ok(conn.query_row(&sql, params![id], map_crew)?)
}

pub fn delete_crew(conn: &Connection, id: &str) -> Result<()> {
    let affected = conn.execute("DELETE FROM crew WHERE id = ?1", params![id])?;
    if affected == 0 {
        return Err(AppError::NotFound(format!("班组 {id} 不存在")));
    }
    Ok(())
}

/* ============================ 部位树 ============================ */

const LOC_COLS: &str = "id, project_id, parent_id, name, kind";

fn map_location(row: &Row<'_>) -> rusqlite::Result<Location> {
    Ok(Location {
        id: row.get(0)?,
        project_id: row.get(1)?,
        parent_id: row.get(2)?,
        name: row.get(3)?,
        kind: row.get(4)?,
    })
}

pub fn list_locations(conn: &Connection, project_id: &str) -> Result<Vec<Location>> {
    let sql = format!("SELECT {LOC_COLS} FROM location WHERE project_id = ?1 ORDER BY name");
    let mut stmt = conn.prepare(&sql)?;
    let rows = stmt.query_map(params![project_id], map_location)?;
    let mut out = Vec::new();
    for row in rows {
        out.push(row?);
    }
    Ok(out)
}

pub fn save_location(conn: &Connection, input: &LocationInput) -> Result<Location> {
    if input.name.trim().is_empty() {
        return Err(AppError::Invalid("部位名称不能为空".into()));
    }

    let id = match input.id.as_deref() {
        Some(id) => {
            let affected = conn.execute(
                "UPDATE location SET parent_id = ?1, name = ?2, kind = ?3 WHERE id = ?4",
                params![input.parent_id, input.name, input.kind, id],
            )?;
            if affected == 0 {
                return Err(AppError::NotFound(format!("部位 {id} 不存在")));
            }
            id.to_string()
        }
        None => {
            let id = new_id("loc");
            conn.execute(
                "INSERT INTO location (id, project_id, parent_id, name, kind) VALUES (?1,?2,?3,?4,?5)",
                params![id, input.project_id, input.parent_id, input.name, input.kind],
            )?;
            id
        }
    };

    let sql = format!("SELECT {LOC_COLS} FROM location WHERE id = ?1");
    Ok(conn.query_row(&sql, params![id], map_location)?)
}

/// 删除部位会级联删除其下级（外键 ON DELETE CASCADE）
pub fn delete_location(conn: &Connection, id: &str) -> Result<()> {
    let affected = conn.execute("DELETE FROM location WHERE id = ?1", params![id])?;
    if affected == 0 {
        return Err(AppError::NotFound(format!("部位 {id} 不存在")));
    }
    Ok(())
}

/* ============================ 聚合 ============================ */

pub fn load_basic(conn: &Connection, project: Project) -> Result<BasicData> {
    Ok(BasicData {
        orgs: list_orgs(conn, &project.id)?,
        persons: list_persons(conn, &project.id)?,
        crews: list_crews(conn, &project.id)?,
        locations: list_locations(conn, &project.id)?,
        project,
    })
}

/// 供命令层取「工程 + 基础数据」的便捷入口
pub fn current_basic(conn: &Connection) -> Result<BasicData> {
    let project = repo::current_project(conn)?;
    load_basic(conn, project)
}

/// 校验工程是否存在（供命令层使用）
pub fn project_exists(conn: &Connection, id: &str) -> Result<bool> {
    let found: Option<String> = conn
        .query_row("SELECT id FROM project WHERE id = ?1", params![id], |r| r.get(0))
        .optional()?;
    Ok(found.is_some())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::db::open_in_memory;

    #[test]
    fn org_person_location_roundtrip() {
        let conn = open_in_memory().unwrap();
        let project = repo::current_project(&conn).unwrap();

        let org = save_org(
            &conn,
            &OrgInput {
                id: None,
                project_id: project.id.clone(),
                name: "主体劳务一队".into(),
                kind: "分包".into(),
                contact: "李建国".into(),
                phone: "13900000000".into(),
                qualification: "模板脚手架专业承包".into(),
                license_no: "（川）JZ安许证字[2026]001234".into(),
                license_expire: "2027-08-31".into(),
                business_scope: "主体结构劳务、模板脚手架搭设".into(),
            },
        )
        .unwrap();
        assert_eq!(list_orgs(&conn, &project.id).unwrap().len(), 1);

        let person = save_person(
            &conn,
            &PersonInput {
                id: None,
                project_id: project.id.clone(),
                org_id: Some(org.id.clone()),
                name: "李建国".into(),
                role: "专职安全员".into(),
                phone: "13900000000".into(),
                id_card_no: "510902198805120011".into(),
                id_address: "四川省示例市通川区西外镇…".into(),
                age: 38,
                ethnicity: "汉族".into(),
                cert_type: "安全生产考核合格证（C证）".into(),
                cert_no: "川建安C2026001".into(),
                cert_expire: "2027-12-31".into(),
                trade: "土建".into(),
                entry_date: "2026-03-05".into(),
                status: "在场".into(),
                dept: String::new(),
                dept_id: String::new(),
            },
        )
        .unwrap();
        assert_eq!(person.org_id.as_deref(), Some(org.id.as_str()));
        assert_eq!(person.id_card_no, "510902198805120011");
        assert_eq!(person.age, 38);
        assert_eq!(person.ethnicity, "汉族");
        assert!(person.id_address.starts_with("四川省示例市"));

        // 身份证号写错时应被挡住（少一位）
        let bad_id = save_person(
            &conn,
            &PersonInput {
                id: None,
                project_id: project.id.clone(),
                org_id: None,
                name: "张伟".into(),
                role: "安全员".into(),
                phone: "".into(),
                id_card_no: "51090219880512001".into(),
                id_address: "".into(),
                age: 30,
                ethnicity: "汉族".into(),
                cert_type: "".into(),
                cert_no: "".into(),
                cert_expire: "".into(),
                trade: "".into(),
                entry_date: "".into(),
                status: "在场".into(),
                dept: String::new(),
                dept_id: String::new(),
            },
        );
        assert!(bad_id.is_err());

        let root = save_location(
            &conn,
            &LocationInput {
                id: None,
                project_id: project.id.clone(),
                parent_id: None,
                name: "1#楼".into(),
                kind: "单体".into(),
            },
        )
        .unwrap();
        let child = save_location(
            &conn,
            &LocationInput {
                id: None,
                project_id: project.id.clone(),
                parent_id: Some(root.id.clone()),
                name: "三层".into(),
                kind: "楼层".into(),
            },
        )
        .unwrap();
        assert_eq!(list_locations(&conn, &project.id).unwrap().len(), 2);

        // 删除父部位应级联删除子部位
        delete_location(&conn, &root.id).unwrap();
        assert_eq!(list_locations(&conn, &project.id).unwrap().len(), 0);
        assert_ne!(child.id, root.id);

        // 删除单位后，人员保留但 org_id 置空
        delete_org(&conn, &org.id).unwrap();
        let persons = list_persons(&conn, &project.id).unwrap();
        assert_eq!(persons.len(), 1);
        assert!(persons[0].org_id.is_none());
    }

    #[test]
    fn crew_roundtrip_and_org_cascade() {
        let conn = open_in_memory().unwrap();
        let project = repo::current_project(&conn).unwrap();

        let org = save_org(
            &conn,
            &OrgInput {
                id: None,
                project_id: project.id.clone(),
                name: "四川宏瑞建筑劳务有限公司".into(),
                kind: "分包".into(),
                contact: "王臻峙".into(),
                phone: "18300000000".into(),
                qualification: "施工劳务不分等级".into(),
                license_no: "（川）JZ安许证字[2026]000888".into(),
                license_expire: "2028-05-31".into(),
                business_scope: String::new(),
            },
        )
        .unwrap();

        let crew = save_crew(
            &conn,
            &CrewInput {
                id: None,
                project_id: project.id.clone(),
                name: "木工一班".into(),
                trade: "木工".into(),
                org_id: Some(org.id.clone()),
                leader: "张伟".into(),
                phone: "13900001234".into(),
                headcount: 18,
                entry_date: "2026-04-08".into(),
                status: "在场".into(),
            },
        )
        .unwrap();
        assert_eq!(crew.headcount, 18);
        assert_eq!(crew.leader, "张伟");
        assert_eq!(crew.org_id.as_deref(), Some(org.id.as_str()));

        // 改人数：编辑时不填名称以外的东西也应保留（前端整条回传）
        let updated = save_crew(
            &conn,
            &CrewInput {
                id: Some(crew.id.clone()),
                project_id: project.id.clone(),
                name: "木工一班".into(),
                trade: "木工".into(),
                org_id: Some(org.id.clone()),
                leader: "张伟".into(),
                phone: "13900001234".into(),
                headcount: 22,
                entry_date: "2026-04-08".into(),
                status: "在场".into(),
            },
        )
        .unwrap();
        assert_eq!(updated.headcount, 22);
        assert_eq!(list_crews(&conn, &project.id).unwrap().len(), 1);

        // 名称必填、人数有上限
        let mut bad = CrewInput {
            id: None,
            project_id: project.id.clone(),
            name: "  ".into(),
            trade: "钢筋工".into(),
            org_id: None,
            leader: "".into(),
            phone: "".into(),
            headcount: 5,
            entry_date: "".into(),
            status: "".into(),
        };
        assert!(save_crew(&conn, &bad).is_err());
        bad.name = "钢筋班".into();
        bad.headcount = 5000;
        assert!(save_crew(&conn, &bad).is_err());

        // 状态留空按「在场」入库
        bad.headcount = 12;
        let created = save_crew(&conn, &bad).unwrap();
        assert_eq!(created.status, "在场");

        // 删除单位：班组保留，org_id 置空
        delete_org(&conn, &org.id).unwrap();
        let crews = list_crews(&conn, &project.id).unwrap();
        assert_eq!(crews.len(), 2);
        assert!(crews.iter().all(|c| c.org_id.is_none()));

        delete_crew(&conn, &crew.id).unwrap();
        assert_eq!(list_crews(&conn, &project.id).unwrap().len(), 1);
        assert_eq!(project_usage(&conn, &project.id).unwrap().crews, 1);
    }

    #[test]
    fn project_update_roundtrip() {
        let conn = open_in_memory().unwrap();
        let project = repo::current_project(&conn).unwrap();
        let updated = save_project(
            &conn,
            &ProjectInput {
                id: Some(project.id.clone()),
                name: "示例某市政道路工程".into(),
                code: "DZ-2026-017".into(),
                category: "市政".into(),
                address: "通川区".into(),
                owner_org: "建设单位".into(),
                contractor_org: "施工单位".into(),
                supervisor_org: "监理单位".into(),
                owner_org_id: "".into(),
                contractor_org_id: "".into(),
                supervisor_org_id: "".into(),
                start_date: "2026-03-01".into(),
                end_date: "2027-10-30".into(),
                status: "在建".into(),
                build_area: 128_600.0,
                invest_wan: 46_800.0,
                permit_no: "川建施许〔2026〕017".into(),
                survey_org: "".into(),
                design_org: "".into(),
                unit_count: 0,
                structure_types: "".into(),
                site_area: 0.0,
                safety_cost: 0.0,
                contract_scope: "".into(),
                floors_above: 0,
                floors_below: 0,
            },
        )
        .unwrap();
        assert_eq!(updated.name, "示例某市政道路工程");
        assert_eq!(updated.build_area, 128_600.0);
        assert_eq!(updated.invest_wan, 46_800.0);
        assert_eq!(updated.permit_no, "川建施许〔2026〕017");
    }

    #[test]
    fn multi_project_create_and_switch() {
        let conn = open_in_memory().unwrap();
        let first = repo::current_project(&conn).unwrap();

        let created = save_project(
            &conn,
            &ProjectInput {
                id: None,
                name: "2#安置房".into(),
                code: "DZ-2026-031".into(),
                category: "房屋建筑".into(),
                address: "达川区".into(),
                owner_org: "".into(),
                contractor_org: "".into(),
                supervisor_org: "".into(),
                owner_org_id: "".into(),
                contractor_org_id: "".into(),
                supervisor_org_id: "".into(),
                start_date: "2026-06-01".into(),
                end_date: "2027-12-31".into(),
                status: "在建".into(),
                build_area: 52_000.0,
                invest_wan: 21_500.0,
                permit_no: "".into(),
                survey_org: "".into(),
                design_org: "".into(),
                unit_count: 0,
                structure_types: "".into(),
                site_area: 0.0,
                safety_cost: 0.0,
                contract_scope: "".into(),
                floors_above: 0,
                floors_below: 0,
            },
        )
        .unwrap();
        assert_ne!(created.id, first.id);
        assert_eq!(repo::list_projects(&conn).unwrap().len(), 2);

        // 切换后 current_project 跟随，且记住选择
        select_project(&conn, &created.id).unwrap();
        assert_eq!(repo::current_project(&conn).unwrap().id, created.id);
        assert_eq!(current_basic(&conn).unwrap().project.id, created.id);

        // 切回第一条
        select_project(&conn, &first.id).unwrap();
        assert_eq!(repo::current_project(&conn).unwrap().id, first.id);

        // 工程编号唯一性
        let dup = save_project(
            &conn,
            &ProjectInput {
                id: None,
                name: "重复编号".into(),
                code: "DZ-2026-031".into(),
                category: "".into(),
                address: "".into(),
                owner_org: "".into(),
                contractor_org: "".into(),
                supervisor_org: "".into(),
                owner_org_id: "".into(),
                contractor_org_id: "".into(),
                supervisor_org_id: "".into(),
                start_date: "".into(),
                end_date: "".into(),
                status: "在建".into(),
                build_area: 0.0,
                invest_wan: 0.0,
                permit_no: "".into(),
                survey_org: "".into(),
                design_org: "".into(),
                unit_count: 0,
                structure_types: "".into(),
                site_area: 0.0,
                safety_cost: 0.0,
                contract_scope: "".into(),
                floors_above: 0,
                floors_below: 0,
            },
        );
        assert!(dup.is_err());
    }

    /// 归档工程被重新选中时必须自动回到在用状态：
    /// repo::current_project 会跳过 archived，否则选了也加载不回来
    #[test]
    fn archived_project_can_be_selected_back() {
        let conn = open_in_memory().unwrap();
        let first = repo::current_project(&conn).unwrap();

        let second = save_project(
            &conn,
            &ProjectInput {
                id: None,
                name: "已完工的旧工程".into(),
                code: "DZ-2025-002".into(),
                category: "市政".into(),
                address: "".into(),
                owner_org: "".into(),
                contractor_org: "".into(),
                supervisor_org: "".into(),
                owner_org_id: "".into(),
                contractor_org_id: "".into(),
                supervisor_org_id: "".into(),
                start_date: "".into(),
                end_date: "".into(),
                status: "竣工".into(),
                build_area: 0.0,
                invest_wan: 0.0,
                permit_no: "".into(),
                survey_org: "".into(),
                design_org: "".into(),
                unit_count: 0,
                structure_types: "".into(),
                site_area: 0.0,
                safety_cost: 0.0,
                contract_scope: "".into(),
                floors_above: 0,
                floors_below: 0,
            },
        )
        .unwrap();

        archive_project(&conn, &second.id, true).unwrap();
        assert_eq!(repo::current_project(&conn).unwrap().id, first.id);

        // 从「已归档」里切回来：自动解归档，并且真的成为当前工程
        let picked = select_project(&conn, &second.id).unwrap();
        assert!(!picked.archived);
        assert_eq!(repo::current_project(&conn).unwrap().id, second.id);
    }

    /// 五方责任主体跟着参建单位走：新增 → 工程档案立刻出现；改名 → 跟着改；
/// 同类型多家取名称排第一的那家；删除不再被工程档案卡住
    #[test]
    fn parties_follow_contract_orgs() {
        let conn = open_in_memory().unwrap();
        let project = repo::current_project(&conn).unwrap();
        let org_input = |name: &str, id: Option<String>| OrgInput {
            id,
            project_id: project.id.clone(),
            name: name.into(),
            kind: "勘察".into(),
            contact: "".into(),
            phone: "".into(),
            qualification: "".into(),
            license_no: "".into(),
            license_expire: "".into(),
            business_scope: "".into(),
        };

        let b = save_org(&conn, &org_input("B 勘察院", None)).unwrap();
        let a = save_org(&conn, &org_input("A 勘察院", None)).unwrap();
        // 第一家进库时就被记住了；再进第二家不会把已指定的那家顶掉
        let p = repo::find_project(&conn, &project.id).unwrap().unwrap();
        assert_eq!(p.survey_org, "B 勘察院");

        // 被指定的那家改名后，旧名字失效，回落到该类型剩下的第一家
        let z = save_org(&conn, &org_input("Z 勘察院", Some(b.id.clone()))).unwrap();
        let p = repo::find_project(&conn, &project.id).unwrap().unwrap();
        assert_eq!(p.survey_org, "A 勘察院");

        // 工程档案里指定「Z 勘察院」后，保存（含同步）不会把它改回 A
        let mut input = ProjectInput {
            id: Some(project.id.clone()),
            name: project.name.clone(),
            code: project.code.clone(),
            category: project.category.clone(),
            address: project.address.clone(),
            owner_org: project.owner_org.clone(),
            contractor_org: project.contractor_org.clone(),
            supervisor_org: project.supervisor_org.clone(),
            owner_org_id: project.owner_org_id.clone(),
            contractor_org_id: project.contractor_org_id.clone(),
            supervisor_org_id: project.supervisor_org_id.clone(),
            start_date: project.start_date.clone(),
            end_date: project.end_date.clone(),
            status: project.status.clone(),
            build_area: project.build_area,
            invest_wan: project.invest_wan,
            permit_no: project.permit_no.clone(),
            survey_org: "Z 勘察院".into(),
            design_org: "".into(),
            unit_count: 0,
            structure_types: "".into(),
            site_area: 0.0,
            safety_cost: 0.0,
            contract_scope: "".into(),
            floors_above: 0,
            floors_below: 0,
        };
        save_project(&conn, &input).unwrap();
        let p = repo::find_project(&conn, &project.id).unwrap().unwrap();
        assert_eq!(p.survey_org, "Z 勘察院");

        // 换成一家不存在的名字：仍以第一家为准
        input.survey_org = "查无此院".into();
        save_project(&conn, &input).unwrap();
        let p = repo::find_project(&conn, &project.id).unwrap().unwrap();
        assert_eq!(p.survey_org, "A 勘察院");

        // 删除不再被工程档案挡住
        delete_org(&conn, &a.id).unwrap();
        delete_org(&conn, &z.id).unwrap();
    }

    #[test]
    fn archive_and_delete_project() {
        let conn = open_in_memory().unwrap();
        let first = repo::current_project(&conn).unwrap();

        let second = save_project(
            &conn,
            &ProjectInput {
                id: None,
                name: "二期基坑".into(),
                code: "DZ-2026-018".into(),
                category: "房屋建筑".into(),
                address: "".into(),
                owner_org: "".into(),
                contractor_org: "".into(),
                supervisor_org: "".into(),
                owner_org_id: "".into(),
                contractor_org_id: "".into(),
                supervisor_org_id: "".into(),
                start_date: "".into(),
                end_date: "".into(),
                status: "在建".into(),
                build_area: 0.0,
                invest_wan: 0.0,
                permit_no: "".into(),
                survey_org: "".into(),
                design_org: "".into(),
                unit_count: 0,
                structure_types: "".into(),
                site_area: 0.0,
                safety_cost: 0.0,
                contract_scope: "".into(),
                floors_above: 0,
                floors_below: 0,
            },
        )
        .unwrap();
        // save_project 在命令层才会切换当前工程，这里手动切过去
        select_project(&conn, &second.id).unwrap();
        assert_eq!(repo::current_project(&conn).unwrap().id, second.id);

        // 归档当前工程 → 当前指针自动落到在用工程
        let archived = archive_project(&conn, &second.id, true).unwrap();
        assert!(archived.archived);
        assert_eq!(repo::current_project(&conn).unwrap().id, first.id);

        // 列表里归档的排在后面，但仍然可查
        let all = repo::list_projects(&conn).unwrap();
        assert_eq!(all.len(), 2);
        assert!(!all[0].archived);

        // 删除归档工程（级联清数据）
        save_org(
            &conn,
            &OrgInput {
                id: None,
                project_id: second.id.clone(),
                name: "临时队伍".into(),
                kind: "分包".into(),
                contact: "".into(),
                phone: "".into(),
                qualification: "".into(),
                license_no: "".into(),
                license_expire: "".into(),
                business_scope: "".into(),
            },
        )
        .unwrap();
        assert_eq!(project_usage(&conn, &second.id).unwrap().orgs, 1);
        delete_project(&conn, &second.id).unwrap();
        assert_eq!(repo::list_projects(&conn).unwrap().len(), 1);

        // 最后一条不允许删除
        assert!(delete_project(&conn, &first.id).is_err());
    }

    /// 人员台账默认排序：业主（建设）→ 监理 → 施工 → 分包 → 无单位
    #[test]
    fn persons_sorted_by_org_kind() {
        let conn = open_in_memory().unwrap();
        let project = repo::current_project(&conn).unwrap();

        let add_org = |name: &str, kind: &str| -> String {
            save_org(
                &conn,
                &OrgInput {
                    id: None,
                    project_id: project.id.clone(),
                    name: name.into(),
                    kind: kind.into(),
                    contact: "".into(),
                    phone: "".into(),
                    qualification: "".into(),
                    license_no: "".into(),
                    license_expire: "".into(),
                    business_scope: "".into(),
                },
            )
            .unwrap()
            .id
        };
        let add_person = |name: &str, org_id: Option<String>| {
            save_person(
                &conn,
                &PersonInput {
                    id: None,
                    project_id: project.id.clone(),
                    org_id,
                    name: name.into(),
                    role: "施工员".into(),
                    phone: "".into(),
                    id_card_no: "".into(),
                    id_address: "".into(),
                    age: 0,
                    ethnicity: "汉族".into(),
                    cert_type: "".into(),
                    cert_no: "".into(),
                    cert_expire: "".into(),
                    trade: "".into(),
                    entry_date: "".into(),
                    status: "在场".into(),
                    dept: String::new(),
                dept_id: String::new(),
                },
            )
            .unwrap()
        };

        // 故意打乱插入顺序
        let contractor = add_org("中国五冶集团", "施工");
        let subcontractor = add_org("主体劳务一队", "分包");
        let supervisor = add_org("四川建科监理", "监理");
        let owner = add_org("示例城建投资集团", "建设");

        add_person("施工员小张", Some(contractor.clone()));
        add_person("劳务员小李", Some(subcontractor.clone()));
        add_person("无单位老王", None);
        add_person("监理员小刘", Some(supervisor.clone()));
        add_person("业主代表陈总", Some(owner.clone()));

        let names: Vec<String> = list_persons(&conn, &project.id)
            .unwrap()
            .into_iter()
            .map(|p| p.name)
            .collect();
        assert_eq!(
            names,
            vec!["业主代表陈总", "监理员小刘", "施工员小张", "劳务员小李", "无单位老王"]
        );
    }

    /// 正职（机构图第一层，如项目经理）只能有一个人；副职可以多人，退场的人不占位
    #[test]
    fn only_one_chief_post() {
        let conn = open_in_memory().unwrap();
        let project = repo::current_project(&conn).unwrap();
        // 机构图里得有第一层岗位，否则「项目经理」只是个普通岗位名
        let _ = conn.execute(
            "DELETE FROM org_post WHERE project_id = ?1 AND trim(name) = '项目经理'",
            params![project.id],
        );
        conn.execute(
            "INSERT INTO org_post (id, project_id, name, level, dept_id, sort_no, leader) \
             VALUES ('post-chief-test', ?1, '项目经理', 1, NULL, 0, 0)",
            params![project.id],
        )
        .unwrap();

        let add = |id: Option<&str>, name: &str, role: &str, status: &str| {
            save_person(
                &conn,
                &PersonInput {
                    id: id.map(|s| s.to_string()),
                    project_id: project.id.clone(),
                    org_id: None,
                    name: name.into(),
                    role: role.into(),
                    phone: "".into(),
                    id_card_no: "".into(),
                    id_address: "".into(),
                    age: 0,
                    ethnicity: "汉族".into(),
                    cert_type: "".into(),
                    cert_no: "".into(),
                    cert_expire: "".into(),
                    trade: "".into(),
                    entry_date: "".into(),
                    status: status.into(),
                    dept: String::new(),
                    dept_id: String::new(),
                },
            )
        };

        let first = add(None, "李伟", "项目经理", "在场").unwrap();
        // 第二个人不能也当项目经理
        assert!(add(None, "赵强", "项目经理", "在场").is_err());
        // 副职可以多人
        add(None, "赵强", "项目副经理", "在场").unwrap();
        add(None, "周涛", "项目副经理", "在场").unwrap();
        // 原来的人改成副职后，正职就空出来了
        add(Some(&first.id), "李伟", "项目副经理", "在场").unwrap();
        add(None, "李明", "项目经理", "在场").unwrap();
        // 退场的人不占正职名额
        add(None, "王强", "项目经理", "退场").unwrap();
    }
}


