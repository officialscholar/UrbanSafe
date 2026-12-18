//! 三个工具共用的默认值与候选
//!
//! 以前检查记录、处罚单、安全日志各写一套「默认项目经理 / 默认检查人」的 SQL：
//! 检查记录用 `role LIKE '%安全%'` 不排序，处罚单用 `first_person_by_role`，
//! 同一天可能指向两个不同的人。这里收口成一处，三个工具都调它。
//!
//! 另外两件事也放在这里，避免各工具自己拼：
//!   * 「可受检单位」只要施工 / 分包 / 专业承包 / 租赁 / 供应 / 维保，
//!     建设、监理、设计、勘察、检测不该出现在受检单位下拉里；
//!   * 「责任单位」把单位与班组混排，班组带负责人，选中就能带出责任人。

use rusqlite::{params, Connection};

use crate::db::Result;
use crate::models::{SeedDefaults, UnitOption};

/// 单位类型里可以被检查、被处罚的那几类
pub const INSPECTABLE_KINDS: [&str; 6] = ["施工", "分包", "专业承包", "租赁", "供应", "维保"];

/// 一线岗位（岗位字段被填成这些时不算管理人员）
const WORKER_ROLES: [&str; 3] = ["班组长", "特种作业人员", "作业人员"];

/// 签发部门默认值
pub const DEFAULT_ISSUE_DEPT: &str = "安全监督管理部";

fn first_name(conn: &Connection, sql: &str, project_id: &str) -> String {
    conn.query_row(sql, params![project_id], |row| row.get::<_, String>(0))
        .unwrap_or_default()
}

/// 项目经理：只认岗位里带「项目经理」的，取第一个（人员台账按录入顺序）
pub fn manager(conn: &Connection, project_id: &str) -> String {
    first_name(
        conn,
        "SELECT name FROM person WHERE project_id = ?1 AND role LIKE '%项目经理%' \
         AND name <> '' ORDER BY status = '退场', name LIMIT 1",
        project_id,
    )
}

/// 检查人 / 签发人：安全经理 → 专职安全员 → 安全总监 → 第一位在场管理人员
pub fn inspector(conn: &Connection, project_id: &str) -> String {
    let sql = "SELECT name FROM person WHERE project_id = ?1 AND name <> '' \
               AND status <> '退场' \
               AND role NOT IN ('班组长','特种作业人员','作业人员') \
               ORDER BY CASE \
                 WHEN role = '安全经理' THEN 0 \
                 WHEN role = '专职安全员' THEN 1 \
                 WHEN role = '安全总监' THEN 2 \
                 WHEN role LIKE '%安全%' THEN 3 \
                 ELSE 9 END, name LIMIT 1";
    first_name(conn, sql, project_id)
}

/// 施工总包：优先工程档案里填的施工单位，其次单位表里类型为「施工」的第一家
pub fn contractor(conn: &Connection, project_id: &str) -> String {
    let from_project: String = conn
        .query_row(
            "SELECT contractor_org FROM project WHERE id = ?1",
            params![project_id],
            |row| row.get(0),
        )
        .unwrap_or_default();
    if !from_project.trim().is_empty() {
        return from_project;
    }
    first_name(
        conn,
        "SELECT name FROM org WHERE project_id = ?1 AND kind = '施工' AND name <> '' \
         ORDER BY name LIMIT 1",
        project_id,
    )
}

/// 生成 `?2, ?3, …` 占位符（?1 已被 project_id 占用）
fn in_clause(start: usize, n: usize) -> String {
    (0..n)
        .map(|i| format!("?{}", start + i))
        .collect::<Vec<_>>()
        .join(", ")
}

/// 可受检单位（不含建设 / 监理 / 设计 / 勘察 / 检测），按单位类型权重再按名称
pub fn inspectable_orgs(conn: &Connection, project_id: &str) -> Result<Vec<String>> {
    let sql = format!(
        "SELECT name FROM org WHERE project_id = ?1 AND name <> '' \
         AND kind IN ({}) ORDER BY \
         CASE kind WHEN '施工' THEN 0 WHEN '分包' THEN 1 WHEN '专业承包' THEN 2 \
                   WHEN '租赁' THEN 3 WHEN '供应' THEN 4 WHEN '维保' THEN 5 ELSE 9 END, name",
        in_clause(2, INSPECTABLE_KINDS.len())
    );
    let mut stmt = conn.prepare(&sql)?;
    let args: Vec<String> = std::iter::once(project_id.to_string())
        .chain(INSPECTABLE_KINDS.iter().map(|k| k.to_string()))
        .collect();
    let rows = stmt.query_map(rusqlite::params_from_iter(args), |row| row.get::<_, String>(0))?;
    let mut out = Vec::new();
    for row in rows {
        out.push(row?);
    }
    Ok(out)
}

/// 参加检查人员候选：在场的、岗位不像一线工种的
pub fn person_options(conn: &Connection, project_id: &str) -> Result<Vec<String>> {
    let mut stmt = conn.prepare(
        "SELECT name, role FROM person WHERE project_id = ?1 AND name <> '' \
         AND status <> '退场' ORDER BY name",
    )?;
    let mut stmt_crews = conn.prepare("SELECT DISTINCT trade FROM crew WHERE project_id = ?1 AND trade <> ''")?;
    let trades: Vec<String> = stmt_crews
        .query_map(params![project_id], |row| row.get::<_, String>(0))?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    let rows = stmt.query_map(params![project_id], |row| {
        Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?))
    })?;
    let mut out = Vec::new();
    for row in rows {
        let (name, role) = row?;
        let is_worker = WORKER_ROLES.contains(&role.as_str()) || trades.iter().any(|t| *t == role);
        if !is_worker {
            out.push(name);
        }
    }
    Ok(out)
}

/// 部位路径：部位树按「单体 / 楼层 / 部位」拼完整路径（同名楼层才分得清），
/// 再把历史隐患里手写过的部位补在后面，用过的写法下次还能选回来。
pub fn location_paths(conn: &Connection, project_id: &str) -> Result<Vec<String>> {
    let mut stmt = conn.prepare(
        "SELECT id, COALESCE(parent_id, ''), name FROM location WHERE project_id = ?1 ORDER BY name",
    )?;
    let rows = stmt.query_map(params![project_id], |row| {
        Ok((
            row.get::<_, String>(0)?,
            row.get::<_, String>(1)?,
            row.get::<_, String>(2)?,
        ))
    })?;
    let mut items: Vec<(String, String, String)> = Vec::new();
    for row in rows {
        let (id, parent, name) = row?;
        if name.trim().is_empty() {
            continue;
        }
        items.push((id, parent, name));
    }

    let mut out: Vec<String> = Vec::new();
    for (id, _, _) in &items {
        // 向上找父级，最多爬 8 层，避免脏数据里的环把这里卡死
        let mut chain: Vec<String> = Vec::new();
        let mut cur = id.clone();
        for _ in 0..8 {
            let Some((_, parent, name)) = items.iter().find(|(i, _, _)| *i == cur) else {
                break;
            };
            chain.push(name.clone());
            if parent.trim().is_empty() {
                break;
            }
            cur = parent.clone();
        }
        chain.reverse();
        out.push(chain.join(" / "));
    }

    // 历史手写部位：检查记录与日志立账都用过，补进来
    for sql in [
        "SELECT DISTINCT location FROM hazard h JOIN inspection i \
         ON i.id = h.inspection_id \
         WHERE i.project_id = ?1 AND TRIM(h.location) <> '' ORDER BY h.location",
        "SELECT DISTINCT location FROM hazard \
         WHERE project_id = ?1 AND source = 'log' AND TRIM(location) <> '' ORDER BY location",
    ] {
        let mut stmt = conn.prepare(sql)?;
        let rows = stmt.query_map(params![project_id], |row| row.get::<_, String>(0))?;
        for row in rows {
            let u = row?;
            if !out.iter().any(|x| x == &u) {
                out.push(u);
            }
        }
    }

    out.sort();
    out.dedup();
    Ok(out)
}

/// 责任单位候选：可受检单位（带类型）+ 在场班组（带负责人）
pub fn unit_options(conn: &Connection, project_id: &str) -> Result<Vec<UnitOption>> {
    let mut out: Vec<UnitOption> = Vec::new();
    {
        let sql = format!(
            "SELECT name, kind, contact, phone FROM org WHERE project_id = ?1 AND name <> '' \
             AND kind IN ({}) ORDER BY \
             CASE kind WHEN '施工' THEN 0 WHEN '分包' THEN 1 WHEN '专业承包' THEN 2 \
                       WHEN '租赁' THEN 3 WHEN '供应' THEN 4 WHEN '维保' THEN 5 ELSE 9 END, name",
            in_clause(2, INSPECTABLE_KINDS.len())
        );
        let mut stmt = conn.prepare(&sql)?;
        let args: Vec<String> = std::iter::once(project_id.to_string())
            .chain(INSPECTABLE_KINDS.iter().map(|k| k.to_string()))
            .collect();
        let rows = stmt.query_map(rusqlite::params_from_iter(args), |row| {
            Ok(UnitOption {
                name: row.get(0)?,
                kind: row.get(1)?,
                leader: row.get(2)?,
                phone: row.get(3)?,
            })
        })?;
        for row in rows {
            out.push(row?);
        }
    }
    {
        let mut stmt = conn.prepare(
            "SELECT name, leader, phone FROM crew WHERE project_id = ?1 AND name <> '' \
             ORDER BY status = '退场', name",
        )?;
        let rows = stmt.query_map(params![project_id], |row| {
            Ok(UnitOption {
                name: row.get(0)?,
                kind: "班组".into(),
                leader: row.get(1)?,
                phone: row.get(2)?,
            })
        })?;
        for row in rows {
            let u = row?;
            // 单位和班组重名时以单位为准（单位有资质信息）
            if !out.iter().any(|o| o.name == u.name) {
                out.push(u);
            }
        }
    }
    Ok(out)
}

/// 一次取全三个工具要用的默认值
pub fn seed(conn: &Connection, project_id: &str) -> Result<SeedDefaults> {
    Ok(SeedDefaults {
        manager: manager(conn, project_id),
        inspector: inspector(conn, project_id),
        issue_dept: DEFAULT_ISSUE_DEPT.to_string(),
        contractor_org: contractor(conn, project_id),
        org_options: inspectable_orgs(conn, project_id)?,
        person_options: person_options(conn, project_id)?,
        locations: location_paths(conn, project_id)?,
        unit_details: unit_options(conn, project_id)?,
    })
}
