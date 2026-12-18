"""把「新建工程」真机验证时创建的测试工程改名，并把当前工程重置回示例工程。

用法：python scripts/fix_demo_projects.py（执行前先关闭 UrbanSafe 窗口）
幂等：可反复执行。
"""

import os
import sqlite3

from dbpath import resolve_db

DB = resolve_db()


def main() -> int:
    conn = sqlite3.connect(DB)
    cur = conn.cursor()

    cur.execute(
        "UPDATE project SET name = ?, code = ? WHERE code = ?",
        ("示例：二期基坑工程（空库）", "DZ-2026-018", "TEST-2026-001"),
    )
    cur.execute(
        "INSERT INTO tool_state (tool_id, key, value) VALUES ('core', 'current_project', 'prj-001')"
        " ON CONFLICT(tool_id, key) DO UPDATE SET value = excluded.value"
    )

    # 让示例工程的参建单位与「参建单位」表里的实际单位对得上
    cur.execute(
        "UPDATE project SET owner_org = ?, contractor_org = ?, supervisor_org = ? WHERE id = 'prj-001'",
        ("示例城市建设投资有限公司", "中国五冶集团", "四川建科监理"),
    )

    conn.commit()
    print("工程：", cur.execute("SELECT id, code, name FROM project ORDER BY created_at").fetchall())
    print("状态：", cur.execute("SELECT tool_id, key, value FROM tool_state").fetchall())
    conn.close()
    return 0


if __name__ == "__main__":
    raise SystemExit(main())