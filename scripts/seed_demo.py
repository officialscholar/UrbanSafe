"""UrbanSafe 演示数据填充脚本（开发/演示用）

用法：python scripts/seed_demo.py
作用：给当前工程补一套可看的数据——参建单位（含资质与安许证）、人员（含各类证书，
     其中一条 30 天后到期、一条已过期，用来验证到期提醒）、部位树。
幂等：已存在同名记录时跳过，可反复执行。

数据落在程序目录的 data/urbsafe.db（便携版；由 scripts/dbpath.py 自动定位），执行前请先关闭 UrbanSafe 窗口。
"""

import os
import sqlite3
import sys
from datetime import date, timedelta

from dbpath import resolve_db

DB = resolve_db()


def uid(prefix: str) -> str:
    # 与应用内 new_id 不同前缀无妨，只要唯一
    import uuid

    return f"{prefix}-seed-{uuid.uuid4().hex[:8]}"


def main() -> int:
    if not os.path.exists(DB):
        print(f"数据库不存在：{DB}\n请先启动一次 UrbanSafe，让它自动建库。")
        return 1

    conn = sqlite3.connect(DB)
    conn.row_factory = sqlite3.Row
    cur = conn.cursor()

    project = cur.execute(
        "SELECT id, name FROM project ORDER BY created_at, id LIMIT 1"
    ).fetchone()
    if not project:
        print("库里还没有工程，请先在「基础数据 → 工程档案」新建工程。")
        return 1
    pid = project["id"]
    print(f"目标工程：{project['name']}（{pid}）")

    # 工程档案里的规模字段：只在为空/0 时补，避免覆盖用户已填的值
    row = cur.execute(
        "SELECT build_area, invest_wan, permit_no FROM project WHERE id = ?",
        (pid,),
    ).fetchone()
    if not row["build_area"]:
        cur.execute("UPDATE project SET build_area = ? WHERE id = ?", (68400, pid))
    if not row["invest_wan"]:
        cur.execute("UPDATE project SET invest_wan = ? WHERE id = ?", (32600, pid))
    if not row["permit_no"]:
        cur.execute(
            "UPDATE project SET permit_no = ? WHERE id = ?",
            ("川建施许〔2026〕017号", pid),
        )

    today = date.today()

    orgs = [
        (
            "中国五冶集团",
            "施工",
            "王建国",
            "13900000001",
            "建筑工程施工总承包特级",
            "（川）JZ安许证字[2024]000188",
            (today + timedelta(days=380)).isoformat(),
        ),
        (
            "四川建科监理",
            "监理",
            "刘工",
            "13900000002",
            "房屋建筑工程监理甲级",
            "",
            "",
        ),
        (
            "主体劳务一队",
            "分包",
            "李建国",
            "13900000003",
            "模板脚手架专业承包",
            "（川）JZ安许证字[2026]001234",
            (today + timedelta(days=45)).isoformat(),  # 45 天后到期 → 橙色提醒
        ),
        (
            "机电安装队",
            "分包",
            "王海涛",
            "13900000004",
            "机电安装工程专业承包叁级",
            "（川）JZ安许证字[2023]009877",
            (today - timedelta(days=12)).isoformat(),  # 已过期 → 红色提醒
        ),
    ]

    org_ids: dict[str, str] = {}
    for name, kind, contact, phone, qual, lic, expire in orgs:
        row = cur.execute(
            "SELECT id FROM org WHERE project_id = ? AND name = ?", (pid, name)
        ).fetchone()
        if row:
            org_ids[name] = row["id"]
            continue
        oid = uid("org")
        cur.execute(
            "INSERT INTO org (id, project_id, name, kind, contact, phone, qualification, license_no, license_expire)"
            " VALUES (?,?,?,?,?,?,?,?,?)",
            (oid, pid, name, kind, contact, phone, qual, lic, expire),
        )
        org_ids[name] = oid

    persons = [
        (
            "王建国",
            "安全经理",
            "中国五冶集团",
            "13900000001",
            "安全生产考核合格证（B证）",
            "川建安B2026001",
            (today + timedelta(days=520)).isoformat(),
            "土建",
            "2026-03-01",
            "在场",
        ),
        (
            "李建国",
            "专职安全员",
            "主体劳务一队",
            "13900000003",
            "安全生产考核合格证（C证）",
            "川建安C2026012",
            (today + timedelta(days=30)).isoformat(),  # 30 天后到期
            "土建",
            "2026-03-05",
            "在场",
        ),
        (
            "王海涛",
            "特种作业人员",
            "机电安装队",
            "13900000004",
            "特种作业操作证（低压电工）",
            "T510902198805120011",
            (today - timedelta(days=5)).isoformat(),  # 已过期
            "电工",
            "2026-04-02",
            "在场",
        ),
        (
            "张伟",
            "班组长",
            "主体劳务一队",
            "13900000005",
            "",
            "",
            "",
            "钢筋工",
            "2026-03-10",
            "退场",
        ),
    ]

    for name, role, org_name, phone, ctype, cno, cexp, trade, entry, status in persons:
        exists = cur.execute(
            "SELECT id FROM person WHERE project_id = ? AND name = ?", (pid, name)
        ).fetchone()
        if exists:
            continue
        cur.execute(
            "INSERT INTO person (id, project_id, org_id, name, role, phone, cert_type, cert_no,"
            " cert_expire, trade, entry_date, status) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)",
            (
                uid("per"),
                pid,
                org_ids.get(org_name),
                name,
                role,
                phone,
                ctype,
                cno,
                cexp,
                trade,
                entry,
                status,
            ),
        )

    locations = [
        ("1#楼", None, "单体"),
        ("地下室", None, "单体"),
    ]
    loc_ids: dict[str, str] = {}
    for name, parent, kind in locations:
        row = cur.execute(
            "SELECT id FROM location WHERE project_id = ? AND name = ? AND parent_id IS NULL",
            (pid, name),
        ).fetchone()
        if row:
            loc_ids[name] = row["id"]
            continue
        lid = uid("loc")
        cur.execute(
            "INSERT INTO location (id, project_id, parent_id, name, kind) VALUES (?,?,?,?,?)",
            (lid, pid, parent, name, kind),
        )
        loc_ids[name] = lid

    children = [
        ("三层", "1#楼", "楼层"),
        ("东侧作业面", "三层", "部位"),
        ("配电房", "地下室", "部位"),
    ]
    for name, parent_name, kind in children:
        if parent_name not in loc_ids:
            continue
        parent_id = loc_ids[name] if name in loc_ids else None
        if not parent_id:
            row = cur.execute(
                "SELECT id FROM location WHERE project_id = ? AND name = ?", (pid, name)
            ).fetchone()
            if row:
                loc_ids[name] = row["id"]
                continue
            lid = uid("loc")
            cur.execute(
                "INSERT INTO location (id, project_id, parent_id, name, kind) VALUES (?,?,?,?,?)",
                (lid, pid, loc_ids[parent_name], name, kind),
            )
            loc_ids[name] = lid

    conn.commit()

    counts = {
        "单位": cur.execute("SELECT COUNT(*) FROM org WHERE project_id = ?", (pid,)).fetchone()[0],
        "人员": cur.execute("SELECT COUNT(*) FROM person WHERE project_id = ?", (pid,)).fetchone()[0],
        "部位": cur.execute(
            "SELECT COUNT(*) FROM location WHERE project_id = ?", (pid,)
        ).fetchone()[0],
    }
    conn.close()
    print("完成：" + " / ".join(f"{k} {v}" for k, v in counts.items()))
    return 0


if __name__ == "__main__":
    sys.exit(main())