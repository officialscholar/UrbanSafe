//! 组织架构：部门表 + 岗位表（v22 建表，v23 细分层级与部门负责人）。
//!
//! 机构图和人员台账共用这一套口径：
//! * `org_dept`  部门（可增删改名、排序）；
//! * `org_post`  岗位（可增删改名、排序，带层级 level、归属部门 dept_id、是否部门负责人 leader）；
//! * `person.dept_id` 人员的归口部门（空 = 按岗位归属部门推断）。
//!
//! 岗位层级：1 = 正职（图第一层）、2 = 副职（第二层）、3 = 班子成员（第三层）、
//! 4 = 部门内（部门框里，leader 的那个是部门负责人）。

use rusqlite::{params, Connection};
use serde::{Deserialize, Serialize};

use crate::db::{new_id, AppError, Result};

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Post {
    pub id: String,
    pub project_id: String,
    pub name: String,
    /// 1 正职 / 2 副职 / 3 班子成员 / 4 部门内
    pub level: i64,
    pub dept_id: Option<String>,
    pub sort_no: i64,
    /// 部门负责人岗位（一个部门只留一个）
    pub leader: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Dept {
    pub id: String,
    pub project_id: String,
    pub name: String,
    pub sort_no: i64,
    pub posts: Vec<Post>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct OrgStructure {
    pub departments: Vec<Dept>,
    /// 不挂在任何部门下的岗位（含正职 / 副职 / 班子成员）
    pub posts: Vec<Post>,
}

/// 删除部门 / 岗位的回执：人不会被删，但要告诉用户有多少人需要重新归口 / 选岗位
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DeleteReport {
    /// 一并删掉的岗位数（删部门时是部门下岗位数，删岗位时是 1）
    pub posts: i64,
    /// 受影响的在册人员数
    pub persons: i64,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DeptInput {
    pub id: Option<String>,
    pub project_id: String,
    pub name: String,
    #[serde(default)]
    pub sort_no: Option<i64>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PostInput {
    pub id: Option<String>,
    pub project_id: String,
    pub name: String,
    #[serde(default)]
    pub level: Option<i64>,
    #[serde(default)]
    pub dept_id: Option<String>,
    #[serde(default)]
    pub sort_no: Option<i64>,
    #[serde(default)]
    pub leader: Option<bool>,
}

/// 部门负责人的默认岗位名：部 → 部长，办公室 → 主任，其他 → 负责人
pub fn dept_head_name(dept: &str) -> String {
    let d = dept.trim();
    if d.ends_with("办公室") {
        format!("{d}主任")
    } else if d.ends_with("部") {
        format!("{d}部长")
    } else {
        format!("{d}负责人")
    }
}

/// 项目主要负责人（正职 / 副职 / 班子成员）的归口部门：只当归口容器用，不挂岗位
pub const PM_DEPT: &str = "项目经理部";
/// 建设 / 监理单位人员的归口部门
pub const SUPERVISOR_DEPT: &str = "项目监理部";
/// 项目监理部的出厂岗位（第一个是负责人）
const SUPERVISOR_POSTS: &[&str] = &["总监理工程师", "专业监理工程师", "监理员"];

/// 出厂默认部门（每部门第一个岗位是部门负责人）
const SEED_DEPTS: &[(&str, &[&str])] = &[
    ("工程技术部", &["施工员", "测量员", "试验员", "标准员", "资料员"]),
    ("质量部", &["质量员"]),
    ("安全部", &["安全经理", "专职安全员"]),
    ("物资设备部", &["材料员", "机械员"]),
    ("商务合同部", &["预算员", "劳务员", "劳务负责人"]),
    ("综合办公室", &["其他管理人员"]),
];

/// 班子岗位（不含部门）：正职 1、副职 2、班子成员 3
const SEED_TOP: &[(&str, i64)] = &[
    ("项目经理", 1),
    ("项目副经理", 2),
    ("执行经理", 2),
    ("现场经理", 2),
    ("施工经理", 3),
    ("生产经理", 3),
    ("总工程师", 3),
    ("技术负责人", 3),
    ("安全总监", 3),
    ("安全负责人", 3),
    ("质量总监", 3),
    ("质量负责人", 3),
    ("商务经理", 3),
];

fn post_from_row(r: &rusqlite::Row<'_>) -> rusqlite::Result<Post> {
    Ok(Post {
        id: r.get(0)?,
        project_id: r.get(1)?,
        name: r.get(2)?,
        level: r.get(3)?,
        dept_id: r.get(4)?,
        sort_no: r.get(5)?,
        leader: r.get::<_, i64>(6)? != 0,
    })
}

const POST_COLS: &str = "id, project_id, name, level, dept_id, sort_no, leader";

fn insert_post(
    conn: &Connection,
    project_id: &str,
    name: &str,
    level: i64,
    dept_id: Option<&str>,
    sort_no: i64,
    leader: bool,
) -> Result<()> {
    conn.execute(
        "INSERT INTO org_post (id, project_id, name, level, dept_id, sort_no, leader) \
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)",
        params![
            new_id("post"),
            project_id,
            name,
            level,
            dept_id,
            sort_no,
            if leader { 1 } else { 0 }
        ],
    )?;
    Ok(())
}

/// 这个工程的部门 / 岗位是否已经种过（种过就再也不补齐，删掉的不复活）
fn seeded(conn: &Connection, project_id: &str) -> Result<bool> {
    let n: i64 = conn.query_row(
        "SELECT COUNT(*) FROM org_meta WHERE project_id = ?1 AND seeded = 1",
        params![project_id],
        |r| r.get(0),
    )?;
    Ok(n > 0)
}

fn mark_seeded(conn: &Connection, project_id: &str) -> Result<()> {
    conn.execute(
        "INSERT INTO org_meta (project_id, seeded) VALUES (?1, 1) \
         ON CONFLICT(project_id) DO UPDATE SET seeded = 1",
        params![project_id],
    )?;
    Ok(())
}

/// 第一次用该工程时把默认部门 / 岗位种进表里；种完打标记，之后不再按名字补齐。
///
/// 这条「只种一次」是硬约束：以前每次读结构都按名字补，用户删掉的出厂部门 / 岗位
/// （连「项目经理」「安全部」这种）刷新一下就复活，面板上等于删不掉。
pub fn ensure_seed(conn: &Connection, project_id: &str) -> Result<()> {
    if seeded(conn, project_id)? {
        return Ok(());
    }
    // 第一次种之前先把两个归口部门补齐（幂等，只插缺的）
    migrate_v25(conn)?;

    // 老库里 person.dept 写过的部门名也一起收进来，不能因为建表把人家挂的人丢了
    let mut extra: Vec<String> = Vec::new();
    {
        let mut stmt = conn.prepare(
            "SELECT DISTINCT dept FROM person WHERE project_id = ?1 AND TRIM(dept) <> ''",
        )?;
        let rows = stmt.query_map(params![project_id], |r| r.get::<_, String>(0))?;
        for row in rows {
            extra.push(row?);
        }
    }

    for (i, (name, posts)) in SEED_DEPTS.iter().enumerate() {
        let exists: i64 = conn.query_row(
            "SELECT COUNT(*) FROM org_dept WHERE project_id = ?1 AND name = ?2",
            params![project_id, name],
            |r| r.get(0),
        )?;
        if exists > 0 {
            continue;
        }
        let dept_id = new_id("dep");
        conn.execute(
            "INSERT INTO org_dept (id, project_id, name, sort_no) VALUES (?1, ?2, ?3, ?4)",
            params![dept_id, project_id, name, i as i64],
        )?;
        insert_post(
            conn,
            project_id,
            &dept_head_name(name),
            4,
            Some(dept_id.as_str()),
            0,
            true,
        )?;
        for (j, post) in posts.iter().enumerate() {
            insert_post(
                conn,
                project_id,
                post,
                4,
                Some(dept_id.as_str()),
                (j + 1) as i64,
                false,
            )?;
        }
    }
    for (name, level) in SEED_TOP.iter() {
        let exists: i64 = conn.query_row(
            "SELECT COUNT(*) FROM org_post WHERE project_id = ?1 AND name = ?2 AND dept_id IS NULL",
            params![project_id, name],
            |r| r.get(0),
        )?;
        if exists > 0 {
            continue;
        }
        let sort: i64 = conn
            .query_row(
                "SELECT COALESCE(MAX(sort_no), -1) + 1 FROM org_post \
                 WHERE project_id = ?1 AND level = ?2 AND dept_id IS NULL",
                params![project_id, level],
                |r| r.get(0),
            )
            .unwrap_or(0);
        insert_post(conn, project_id, name, *level, None, sort, false)?;
    }
    for (i, name) in extra.iter().enumerate() {
        let exists: i64 = conn.query_row(
            "SELECT COUNT(*) FROM org_dept WHERE project_id = ?1 AND name = ?2",
            params![project_id, name],
            |r| r.get(0),
        )?;
        if exists == 0 {
            let id = new_id("dep");
            conn.execute(
                "INSERT INTO org_dept (id, project_id, name, sort_no) VALUES (?1, ?2, ?3, ?4)",
                params![id, project_id, name, 100 + i as i64],
            )?;
            insert_post(conn, project_id, &dept_head_name(name), 4, Some(id.as_str()), 0, true)?;
        }
    }
    mark_seeded(conn, project_id)?;
    Ok(())
}

/// v23 迁移：岗位按新四级重排 + 每部门补一个负责人岗位。
/// 只按名字动"出厂那批"，用户自己加的岗位一律保留原样。
pub fn migrate_v23(conn: &Connection) -> Result<()> {
    // 全新建库时这里还没有部门，种子会在第一次打开组织架构时按新口径写入
    let depts_n: i64 = conn.query_row("SELECT COUNT(*) FROM org_dept", params![], |r| r.get(0))?;
    if depts_n == 0 {
        return Ok(());
    }
    // 部门内岗位 → 第 4 级
    conn.execute(
        "UPDATE org_post SET level = 4 WHERE dept_id IS NOT NULL AND TRIM(dept_id) <> ''",
        params![],
    )?;
    // 原来挂在第 2 级的班子成员 → 第 3 级（只留三个副职在第 2 级）
    normalize_levels(conn)?;

    // 补上新增的班子成员岗位（已有同名就不重复插）
    let projects: Vec<String> = {
        let mut stmt = conn.prepare("SELECT id FROM project")?;
        let rows = stmt.query_map(params![], |r| r.get::<_, String>(0))?;
        let mut out = Vec::new();
        for row in rows {
            out.push(row?);
        }
        out
    };
    for pid in &projects {
        for (name, level) in SEED_TOP.iter().filter(|(_, l)| *l == 3) {
            let exists: i64 = conn.query_row(
                "SELECT COUNT(*) FROM org_post WHERE project_id = ?1 AND name = ?2 AND dept_id IS NULL",
                params![pid, name],
                |r| r.get(0),
            )?;
            if exists == 0 {
                let sort: i64 = conn
                    .query_row(
                        "SELECT COALESCE(MAX(sort_no), -1) + 1 FROM org_post \
                         WHERE project_id = ?1 AND level = 3 AND dept_id IS NULL",
                        params![pid],
                        |r| r.get(0),
                    )
                    .unwrap_or(0);
                insert_post(conn, pid, name, *level, None, sort, false)?;
            }
        }
    }

    // 每个部门补一个负责人岗位，并把已有岗位顺序往后挪一位
    let depts: Vec<(String, String, String)> = {
        let mut stmt = conn.prepare("SELECT id, project_id, name FROM org_dept")?;
        let rows = stmt.query_map(params![], |r| {
            Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?, r.get::<_, String>(2)?))
        })?;
        let mut out = Vec::new();
        for row in rows {
            out.push(row?);
        }
        out
    };
    for (id, pid, name) in depts {
        // 项目经理部只当归口容器，不挂岗位（否则会冒出「项目经理部部长」）
        if name.trim() == PM_DEPT {
            continue;
        }
        let has_leader: i64 = conn.query_row(
            "SELECT COUNT(*) FROM org_post WHERE dept_id = ?1 AND leader = 1",
            params![id],
            |r| r.get(0),
        )?;
        if has_leader > 0 {
            continue;
        }
        conn.execute(
            "UPDATE org_post SET sort_no = sort_no + 1 WHERE dept_id = ?1",
            params![id],
        )?;
        insert_post(conn, &pid, &dept_head_name(&name), 4, Some(id.as_str()), 0, true)?;
    }
    Ok(())
}

/// 第二级只放三个副职；其余班子岗位一律归第三级。
/// 下面的 SQL 用它生成 IN 列表——**别在 SQL 里再手写一遍岗位名**，
/// 两处名单一旦不一致，改名就会漏掉一部分岗位（这原本是一个 dead_code 警告暴露出来的）。
const VICE_POSTS: &[&str] = &["项目副经理", "执行经理", "现场经理"];

/// 把班子岗位的层级拉回"正职 1 / 副职 3 个 / 班子成员若干"的口径，
/// 并按出厂顺序重排第三级的 sort_no。用户自加的岗位也留在第三级，排在出厂岗位后面。
pub fn normalize_levels(conn: &Connection) -> Result<()> {
    // 非三副职的第 2 级班子岗位 → 第 3 级
    let quads = VICE_POSTS
        .iter()
        .map(|n| format!("'{}'", n.replace('\'', "''")))
        .collect::<Vec<_>>()
        .join(", ");
    conn.execute(
        &format!(
            "UPDATE org_post SET level = 3 WHERE dept_id IS NULL AND level = 2 \
             AND name NOT IN ({quads})"
        ),
        params![],
    )?;
    // 第 3 级按出厂顺序重排 sort_no，避免降级后的岗位插在中间
    let rows: Vec<(String, String, String)> = {
        let mut stmt = conn.prepare(
            "SELECT id, project_id, name FROM org_post \
             WHERE level = 3 AND (dept_id IS NULL OR TRIM(dept_id) = '') ORDER BY project_id, sort_no",
        )?;
        let it = stmt.query_map(params![], |r| {
            Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?, r.get::<_, String>(2)?))
        })?;
        let mut out = Vec::new();
        for row in it {
            out.push(row?);
        }
        out
    };
    let mut by_project: std::collections::BTreeMap<String, Vec<(i64, String)>> =
        std::collections::BTreeMap::new();
    for (idx, (id, pid, name)) in rows.iter().enumerate() {
        let rank = SEED_TOP
            .iter()
            .position(|(n, _)| n == name)
            .map(|p| p as i64)
            .unwrap_or(1000 + idx as i64);
        by_project.entry(pid.clone()).or_default().push((rank, id.clone()));
    }
    for (_, list) in by_project.iter_mut() {
        list.sort_by_key(|(rank, _)| *rank);
        for (i, (_, id)) in list.iter().enumerate() {
            conn.execute(
                "UPDATE org_post SET sort_no = ?1 WHERE id = ?2",
                params![i as i64, id],
            )?;
        }
    }
    Ok(())
}

/// v25 迁移：补「项目经理部」（归口容器）与「项目监理部」（监理单位人员归口）两个部门。
/// 老库的六个条线部门不动，已经有了就跳过，可以反复执行。
pub fn migrate_v25(conn: &Connection) -> Result<()> {
    let projects: Vec<String> = {
        let mut stmt = conn.prepare("SELECT id FROM project")?;
        let rows = stmt.query_map(params![], |r| r.get::<_, String>(0))?;
        let mut out = Vec::new();
        for row in rows {
            out.push(row?);
        }
        out
    };
    for pid in projects {
        // 项目经理部：只当归口容器，不建岗位（否则图上会冒出第二个"项目经理"框）
        let has_pm: i64 = conn.query_row(
            "SELECT COUNT(*) FROM org_dept WHERE project_id = ?1 AND name = ?2",
            params![pid, PM_DEPT],
            |r| r.get(0),
        )?;
        if has_pm == 0 {
            conn.execute(
                "INSERT INTO org_dept (id, project_id, name, sort_no) VALUES (?1, ?2, ?3, ?4)",
                params![new_id("dep"), pid, PM_DEPT, -2_i64],
            )?;
        }
        let sup_id: Option<String> = conn
            .query_row(
                "SELECT id FROM org_dept WHERE project_id = ?1 AND name = ?2",
                params![pid, SUPERVISOR_DEPT],
                |r| r.get(0),
            )
            .ok();
        let sup_id = match sup_id {
            Some(id) => id,
            None => {
                let id = new_id("dep");
                conn.execute(
                    "INSERT INTO org_dept (id, project_id, name, sort_no) VALUES (?1, ?2, ?3, ?4)",
                    params![id, pid, SUPERVISOR_DEPT, -1_i64],
                )?;
                id
            }
        };
        let filled: i64 = conn.query_row(
            "SELECT COUNT(*) FROM org_post WHERE project_id = ?1 AND dept_id = ?2",
            params![pid, sup_id],
            |r| r.get(0),
        )?;
        if filled == 0 {
            for (j, name) in SUPERVISOR_POSTS.iter().enumerate() {
                insert_post(conn, &pid, name, 4, Some(sup_id.as_str()), j as i64, j == 0)?;
            }
        }
    }
    Ok(())
}

pub fn structure(conn: &Connection, project_id: &str) -> Result<OrgStructure> {
    ensure_seed(conn, project_id)?;

    let mut depts: Vec<Dept> = {
        let mut stmt = conn.prepare(
            "SELECT id, project_id, name, sort_no FROM org_dept WHERE project_id = ?1 \
             ORDER BY sort_no, name",
        )?;
        let rows = stmt.query_map(params![project_id], |r| {
            Ok(Dept {
                id: r.get(0)?,
                project_id: r.get(1)?,
                name: r.get(2)?,
                sort_no: r.get(3)?,
                posts: Vec::new(),
            })
        })?;
        let mut out = Vec::new();
        for row in rows {
            out.push(row?);
        }
        out
    };

    let mut loose: Vec<Post> = Vec::new();
    {
        let sql = format!(
            "SELECT {POST_COLS} FROM org_post WHERE project_id = ?1 \
             ORDER BY level, sort_no, name"
        );
        let mut stmt = conn.prepare(&sql)?;
        let rows = stmt.query_map(params![project_id], post_from_row)?;
        for row in rows {
            let post = row?;
            match post.dept_id.as_ref().and_then(|id| depts.iter_mut().find(|d| &d.id == id)) {
                Some(dept) => dept.posts.push(post),
                None => loose.push(post),
            }
        }
    }
    // 部门内岗位：负责人排第一，其余按 sort_no
    for d in depts.iter_mut() {
        d.posts.sort_by(|a, b| {
            b.leader
                .cmp(&a.leader)
                .then(a.sort_no.cmp(&b.sort_no))
                .then(a.name.cmp(&b.name))
        });
    }
    Ok(OrgStructure {
        departments: depts,
        posts: loose,
    })
}

/// 同一工程里部门不许重名（重名会让「按部门名字归口」那条兜底路径分不清是哪一个）
fn ensure_dept_name_free(
    conn: &Connection,
    project_id: &str,
    name: &str,
    except_id: Option<&str>,
) -> Result<()> {
    let dup: i64 = conn.query_row(
        "SELECT COUNT(*) FROM org_dept WHERE project_id = ?1 AND TRIM(name) = ?2 AND id <> ?3",
        params![project_id, name, except_id.unwrap_or("")],
        |r| r.get(0),
    )?;
    if dup > 0 {
        return Err(AppError::Invalid(format!("已经有叫「{name}」的部门了，改个名字吧")));
    }
    Ok(())
}

/// 部门改名要连带的地方（改完立刻生效，不用重进页面）：
/// 1. 人员台账的部门名字列 `person.dept`——图上归口、下拉回显都靠它兜底，不同步会出现「旧部门名的人」；
/// 2. 该部门的负责人岗位默认名（`XX部部长` / `XX办公室主任` / `XX负责人`），人员岗位文本一起改。
///    用户自己改过名的负责人岗位（比如把「安全部部长」改成「安全总监」）不动，避免把人的命名习惯冲掉。
fn rename_dept_side_effects(conn: &Connection, project_id: &str, old: &str, new: &str) -> Result<()> {
    conn.execute(
        "UPDATE person SET dept = ?1 WHERE project_id = ?2 AND TRIM(dept) = ?3",
        params![new, project_id, old],
    )?;
    let old_head = dept_head_name(old);
    let new_head = dept_head_name(new);
    if old_head == new_head {
        return Ok(());
    }
    let head_post: Option<String> = conn
        .query_row(
            "SELECT p.id FROM org_post p JOIN org_dept d ON d.id = p.dept_id \
             WHERE d.project_id = ?1 AND TRIM(d.name) = ?2 AND p.leader = 1 AND TRIM(p.name) = ?3",
            params![project_id, new, old_head],
            |r| r.get(0),
        )
        .ok();
    if let Some(post_id) = head_post {
        conn.execute("UPDATE org_post SET name = ?1 WHERE id = ?2", params![new_head, post_id])?;
        conn.execute(
            "UPDATE person SET role = ?1 WHERE project_id = ?2 AND TRIM(role) = ?3",
            params![new_head, project_id, old_head],
        )?;
    }
    Ok(())
}

pub fn save_dept(conn: &Connection, input: &DeptInput) -> Result<Dept> {
    let name = input.name.trim();
    if name.is_empty() {
        return Err(AppError::Invalid("部门名称不能为空".into()));
    }
    let id = match input.id.as_deref() {
        Some(id) => {
            let (old_name, project_id): (String, String) = conn
                .query_row(
                    "SELECT name, project_id FROM org_dept WHERE id = ?1",
                    params![id],
                    |r| Ok((r.get(0)?, r.get(1)?)),
                )
                .map_err(|_| AppError::NotFound(format!("部门 {id} 不存在")))?;
            ensure_dept_name_free(conn, &project_id, name, Some(id))?;
            conn.execute(
                "UPDATE org_dept SET name = ?1, sort_no = COALESCE(?2, sort_no) WHERE id = ?3",
                params![name, input.sort_no, id],
            )?;
            if old_name.trim() != name {
                rename_dept_side_effects(conn, &project_id, old_name.trim(), name)?;
            }
            id.to_string()
        }
        None => {
            ensure_dept_name_free(conn, &input.project_id, name, None)?;
            let id = new_id("dep");
            let sort_no: i64 = conn
                .query_row(
                    "SELECT COALESCE(MAX(sort_no), -1) + 1 FROM org_dept WHERE project_id = ?1",
                    params![input.project_id],
                    |r| r.get(0),
                )
                .unwrap_or(0);
            conn.execute(
                "INSERT INTO org_dept (id, project_id, name, sort_no) VALUES (?1, ?2, ?3, ?4)",
                params![id, input.project_id, name, input.sort_no.unwrap_or(sort_no)],
            )?;
            // 新部门直接带一个部门负责人岗位，否则部门框里没有"谁是头"的位置（不想要可以在面板上删掉）
            insert_post(
                conn,
                &input.project_id,
                &dept_head_name(name),
                4,
                Some(id.as_str()),
                0,
                true,
            )?;
            id
        }
    };
    let (project_id, sort_no): (String, i64) = conn.query_row(
        "SELECT project_id, sort_no FROM org_dept WHERE id = ?1",
        params![id],
        |r| Ok((r.get(0)?, r.get(1)?)),
    )?;
    Ok(Dept {
        id,
        project_id,
        name: name.to_string(),
        sort_no,
        posts: Vec::new(),
    })
}

/// 删部门：部门下的岗位一起删（岗位没有部门就没有意义），人员归口同时清空。
/// 归口两处都要清：dept_id 是本轮新字段，dept 是 v21 留下的名字列，
/// 只清 id 会让人员挂在一个已经不存在的部门名下、既进不了别的部门框也不回到按岗位归口。
/// 人本身不删：岗位名留在台账里（图上落到「其他人员」框），由用户自己决定改到哪个岗位。
pub fn delete_dept(conn: &Connection, id: &str) -> Result<DeleteReport> {
    let (name, project_id): (String, String) = conn
        .query_row(
            "SELECT name, project_id FROM org_dept WHERE id = ?1",
            params![id],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )
        .map_err(|_| AppError::NotFound(format!("部门 {id} 不存在")))?;
    let posts: i64 = conn.query_row(
        "SELECT COUNT(*) FROM org_post WHERE dept_id = ?1",
        params![id],
        |r| r.get(0),
    )?;
    let persons: i64 = conn.query_row(
        "SELECT COUNT(*) FROM person WHERE project_id = ?1 \
         AND (dept_id = ?2 OR (TRIM(COALESCE(dept_id, '')) = '' AND TRIM(dept) = ?3))",
        params![project_id, id, name.trim()],
        |r| r.get(0),
    )?;
    conn.execute("DELETE FROM org_post WHERE dept_id = ?1", params![id])?;
    conn.execute(
        "UPDATE person SET dept_id = '', dept = '' WHERE project_id = ?1 AND dept_id = ?2",
        params![project_id, id],
    )?;
    conn.execute(
        "UPDATE person SET dept_id = '', dept = '' WHERE project_id = ?1 AND TRIM(dept) = ?2",
        params![project_id, name.trim()],
    )?;
    conn.execute("DELETE FROM org_dept WHERE id = ?1", params![id])?;
    Ok(DeleteReport { posts, persons })
}

pub fn save_post(conn: &Connection, input: &PostInput) -> Result<Post> {
    let name = input.name.trim();
    if name.is_empty() {
        return Err(AppError::Invalid("岗位名称不能为空".into()));
    }
    let level = input.level.unwrap_or(4).clamp(1, 4);
    let dept_id = input.dept_id.clone().filter(|s| !s.trim().is_empty());
    // 新建第 4 级岗位必须挂部门，否则它会变成「不在任何框里」的游离岗位，图上找不到
    if input.id.is_none() && level == 4 && dept_id.is_none() {
        return Err(AppError::Invalid("部门内岗位要先选部门".into()));
    }
    let id = match input.id.as_deref() {
        Some(id) => {
            let old: (String, String) = conn.query_row(
                "SELECT name, project_id FROM org_post WHERE id = ?1",
                params![id],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )?;
            let affected = conn.execute(
                "UPDATE org_post SET name = ?1, level = ?2, dept_id = ?3, \
                 sort_no = COALESCE(?4, sort_no) WHERE id = ?5",
                params![name, level, dept_id, input.sort_no, id],
            )?;
            if affected == 0 {
                return Err(AppError::NotFound(format!("岗位 {id} 不存在")));
            }
            // 改了岗位名，人员台账里同一岗位的文本跟着改，避免两处口径走岔
            if old.0 != name {
                conn.execute(
                    "UPDATE person SET role = ?1 WHERE project_id = ?2 AND role = ?3",
                    params![name, old.1, old.0],
                )?;
            }
            id.to_string()
        }
        None => {
            let id = new_id("post");
            // 没给顺序就排在同层 / 同部门最后，避免两个岗位都拿 999 打架
            let sort_no = match input.sort_no {
                Some(n) => n,
                None => conn
                    .query_row(
                        "SELECT COALESCE(MAX(sort_no), -1) + 1 FROM org_post \
                         WHERE project_id = ?1 AND level = ?2 AND dept_id IS ?3",
                        params![input.project_id, level, dept_id],
                        |r| r.get(0),
                    )
                    .unwrap_or(0),
            };
            conn.execute(
                "INSERT INTO org_post (id, project_id, name, level, dept_id, sort_no, leader) \
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6, 0)",
                params![id, input.project_id, name, level, dept_id, sort_no],
            )?;
            id
        }
    };
    // 部门负责人单选：设了就把同部门其它岗位的标记清掉
    if let Some(leader) = input.leader {
        let dept: Option<String> = conn
            .query_row("SELECT dept_id FROM org_post WHERE id = ?1", params![id], |r| r.get(0))
            .ok()
            .flatten();
        if leader {
            if let Some(d) = dept.as_deref() {
                conn.execute(
                    "UPDATE org_post SET leader = 0 WHERE dept_id = ?1 AND id <> ?2",
                    params![d, id],
                )?;
            }
            conn.execute("UPDATE org_post SET leader = 1 WHERE id = ?1", params![id])?;
        } else {
            conn.execute("UPDATE org_post SET leader = 0 WHERE id = ?1", params![id])?;
        }
    }
    let sql = format!("SELECT {POST_COLS} FROM org_post WHERE id = ?1");
    let post = conn.query_row(&sql, params![id], post_from_row)?;
    Ok(post)
}

/// 删岗位：只删岗位定义，人不删——人员的岗位名留在台账里（图上落到「其他人员」框），
/// 由用户在人员台账里重新选岗位，避免删一个岗位把几个人的记录一起抹掉。
pub fn delete_post(conn: &Connection, id: &str) -> Result<DeleteReport> {
    let (name, project_id): (String, String) = conn
        .query_row(
            "SELECT name, project_id FROM org_post WHERE id = ?1",
            params![id],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )
        .map_err(|_| AppError::NotFound(format!("岗位 {id} 不存在")))?;
    let persons: i64 = conn.query_row(
        "SELECT COUNT(*) FROM person WHERE project_id = ?1 AND TRIM(role) = ?2",
        params![project_id, name.trim()],
        |r| r.get(0),
    )?;
    conn.execute("DELETE FROM org_post WHERE id = ?1", params![id])?;
    Ok(DeleteReport { posts: 1, persons })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::db::open_in_memory;
    use crate::repo;

    #[test]
    fn seed_creates_default_departments_and_posts() {
        let conn = open_in_memory().unwrap();
        let project = repo::current_project(&conn).unwrap();
        let st = structure(&conn, &project.id).unwrap();
        // 两个归口部门（项目经理部 / 项目监理部）+ 六个条线部门
        assert_eq!(st.departments.len(), 8);
        let pm = st.departments.iter().find(|d| d.name == "项目经理部").unwrap();
        assert!(pm.posts.is_empty());
        let sup = st.departments.iter().find(|d| d.name == "项目监理部").unwrap();
        assert_eq!(sup.posts.len(), 3);
        assert!(sup.posts[0].leader && sup.posts[0].name == "总监理工程师");
        // 六个条线部门：每部门一个负责人岗位，且排在第一
        let lines: Vec<_> = st
            .departments
            .iter()
            .filter(|d| d.name != "项目经理部" && d.name != "项目监理部")
            .collect();
        assert_eq!(lines.len(), 6);
        assert!(lines.iter().all(|d| d.posts[0].leader));
        let level1: Vec<_> = st.posts.iter().filter(|p| p.level == 1).collect();
        assert_eq!(level1.len(), 1);
        assert_eq!(level1[0].name, "项目经理");
        // 副职只有三个
        let level2: Vec<_> = st.posts.iter().filter(|p| p.level == 2).collect();
        assert_eq!(level2.len(), 3);
        // 班子成员：施工经理等 9 个
        let level3: Vec<_> = st.posts.iter().filter(|p| p.level == 3).collect();
        assert_eq!(level3.len(), 9);
        assert!(level3.iter().any(|p| p.name == "生产经理"));
        // 再读一次不会重复种子化
        let again = structure(&conn, &project.id).unwrap();
        assert_eq!(again.departments.len(), 8);
        assert_eq!(again.posts.len(), st.posts.len());
    }

    #[test]
    fn dept_and_post_crud_and_cascade() {
        let conn = open_in_memory().unwrap();
        let project = repo::current_project(&conn).unwrap();

        let dept = save_dept(
            &conn,
            &DeptInput {
                id: None,
                project_id: project.id.clone(),
                name: "测量组".into(),
                sort_no: None,
            },
        )
        .unwrap();
        // 新部门自动带一个负责人岗位
        let st = structure(&conn, &project.id).unwrap();
        let created = st.departments.iter().find(|d| d.id == dept.id).unwrap();
        assert_eq!(created.posts.len(), 1);
        assert!(created.posts[0].leader);
        assert_eq!(created.posts[0].name, "测量组负责人");

        let post = save_post(
            &conn,
            &PostInput {
                id: None,
                project_id: project.id.clone(),
                name: "测量组长甲".into(),
                level: Some(4),
                dept_id: Some(dept.id.clone()),
                sort_no: Some(1),
                leader: None,
            },
        )
        .unwrap();
        assert_eq!(post.dept_id.as_deref(), Some(dept.id.as_str()));

        // 删除部门：部门下的岗位一起删
        delete_dept(&conn, &dept.id).unwrap();
        let st = structure(&conn, &project.id).unwrap();
        assert!(!st.departments.iter().any(|d| d.id == dept.id));
        assert!(!st.posts.iter().any(|p| p.name == "测量组长甲"));

        // 空名直接拒
        assert!(save_dept(
            &conn,
            &DeptInput {
                id: None,
                project_id: project.id.clone(),
                name: "  ".into(),
                sort_no: None,
            }
        )
        .is_err());
    }

    #[test]
    fn leader_is_single_choice_per_dept() {
        let conn = open_in_memory().unwrap();
        let project = repo::current_project(&conn).unwrap();
        let st = structure(&conn, &project.id).unwrap();
        let dept = st.departments.iter().find(|d| d.name == "工程技术部").unwrap();
        let second = dept.posts[1].clone();

        // 把第二个岗位设成负责人，原负责人要被自动清掉
        let saved = save_post(
            &conn,
            &PostInput {
                id: Some(second.id.clone()),
                project_id: project.id.clone(),
                name: second.name.clone(),
                level: Some(4),
                dept_id: Some(dept.id.clone()),
                sort_no: None,
                leader: Some(true),
            },
        )
        .unwrap();
        assert!(saved.leader);

        let st = structure(&conn, &project.id).unwrap();
        let d = st.departments.iter().find(|x| x.id == dept.id).unwrap();
        let leaders: Vec<_> = d.posts.iter().filter(|p| p.leader).collect();
        assert_eq!(leaders.len(), 1);
        assert_eq!(leaders[0].id, second.id);
    }

    #[test]
    fn normalize_levels_keeps_only_three_vice_posts_on_floor2() {
        let conn = open_in_memory().unwrap();
        let project = repo::current_project(&conn).unwrap();
        let _before = structure(&conn, &project.id).unwrap();
        // 模拟老库：商务经理被挂在第二级，施工经理被用户挪到第二级
        conn.execute(
            "UPDATE org_post SET level = 2 WHERE project_id = ?1 AND name IN ('商务经理', '施工经理')",
            params![project.id],
        )
        .unwrap();
        normalize_levels(&conn).unwrap();

        let st = structure(&conn, &project.id).unwrap();
        let l2: Vec<String> = st.posts
            .iter()
            .filter(|p| p.level == 2)
            .map(|p| p.name.clone())
            .collect();
        let mut l2_sorted = l2.clone();
        l2_sorted.sort();
        assert_eq!(l2_sorted.len(), 3);
        assert!(l2_sorted.contains(&"执行经理".to_string()));
        assert!(l2_sorted.contains(&"项目副经理".to_string()));
        assert!(l2_sorted.contains(&"现场经理".to_string()));

        let l3_names: Vec<String> = st.posts
            .iter()
            .filter(|p| p.level == 3)
            .map(|p| p.name.clone())
            .collect();
        assert_eq!(l3_names.len(), 9);
        assert!(l3_names.contains(&"商务经理".to_string()));
        assert!(l3_names.contains(&"施工经理".to_string()));
        // 第三级按出厂顺序重排：施工经理在商务经理前
        let pos = |n: &str| l3_names.iter().position(|x| x == n).unwrap();
        assert!(pos("施工经理") < pos("商务经理"));
    }

    #[test]
    fn delete_dept_clears_person_dept_and_name() {
        let conn = open_in_memory().unwrap();
        let project = repo::current_project(&conn).unwrap();
        let st = structure(&conn, &project.id).unwrap();
        let dept = &st.departments[0];

        conn.execute(
            "INSERT INTO person (id, project_id, name, role, dept, dept_id) \
             VALUES ('p-test', ?1, '张三', '施工员', ?2, ?3)",
            params![project.id, dept.name, dept.id],
        )
        .unwrap();

        delete_dept(&conn, &dept.id).unwrap();
        let row: (String, String) = conn
            .query_row("SELECT dept, dept_id FROM person WHERE id = 'p-test'", params![], |r| {
                Ok((r.get(0)?, r.get(1)?))
            })
            .unwrap();
        assert_eq!(row.0, "");
        assert_eq!(row.1, "");
    }

    /// 删掉的出厂岗位 / 部门刷新一次不许复活（种子只种一次）
    #[test]
    fn deleted_seed_posts_and_depts_stay_deleted() {
        let conn = open_in_memory().unwrap();
        let project = repo::current_project(&conn).unwrap();
        let st = structure(&conn, &project.id).unwrap();

        // 删「项目经理」（第一层唯一岗位）与「安全部」（含两个岗位）
        let pm = st.posts.iter().find(|p| p.name == "项目经理").unwrap();
        delete_post(&conn, &pm.id).unwrap();
        let safety = st.departments.iter().find(|d| d.name == "安全部").unwrap();
        let report = delete_dept(&conn, &safety.id).unwrap();
        // 安全部出厂三个岗位：安全部部长（负责人）+ 安全经理 + 专职安全员
        assert_eq!(report.posts, 3);
        assert!(report.persons >= 0);

        // 再读一次结构（真实场景是每次开面板 / 回刷都会读）
        let again = structure(&conn, &project.id).unwrap();
        assert!(!again.posts.iter().any(|p| p.name == "项目经理"));
        assert!(!again.departments.iter().any(|d| d.name == "安全部"));
        // 其余出厂项还在，没有被连带
        assert!(again.departments.iter().any(|d| d.name == "综合办公室"));
        assert!(again.posts.iter().any(|p| p.name == "安全总监"));
    }

    /// 部门改名：人员台账的部门名、部门负责人岗位名与人的岗位文本一起跟着改
    #[test]
    fn rename_dept_syncs_person_and_head_post() {
        let conn = open_in_memory().unwrap();
        let project = repo::current_project(&conn).unwrap();
        let st = structure(&conn, &project.id).unwrap();
        let dept = st.departments.iter().find(|d| d.name == "安全部").unwrap();
        let head = dept.posts.iter().find(|p| p.leader).unwrap().clone();

        conn.execute(
            "INSERT INTO person (id, project_id, name, role, dept, dept_id) \
             VALUES ('p-ren', ?1, '王建国', '安全部部长', '安全部', ?2)",
            params![project.id, dept.id],
        )
        .unwrap();

        save_dept(
            &conn,
            &DeptInput {
                id: Some(dept.id.clone()),
                project_id: project.id.clone(),
                name: "安全管理部".into(),
                sort_no: None,
            },
        )
        .unwrap();

        let row: (String, String) = conn
            .query_row("SELECT dept, role FROM person WHERE id = 'p-ren'", params![], |r| {
                Ok((r.get(0)?, r.get(1)?))
            })
            .unwrap();
        assert_eq!(row.0, "安全管理部");
        assert_eq!(row.1, "安全管理部部长");

        let post: String = conn
            .query_row("SELECT name FROM org_post WHERE id = ?1", params![head.id], |r| r.get(0))
            .unwrap();
        assert_eq!(post, "安全管理部部长");
    }

    /// 同工程部门不许重名
    #[test]
    fn duplicate_dept_name_rejected() {
        let conn = open_in_memory().unwrap();
        let project = repo::current_project(&conn).unwrap();
        structure(&conn, &project.id).unwrap();
        let err = save_dept(
            &conn,
            &DeptInput {
                id: None,
                project_id: project.id.clone(),
                name: "安全部".into(),
                sort_no: None,
            },
        );
        assert!(err.is_err());
    }
}