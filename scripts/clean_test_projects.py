"""清理界面/CLI 冒烟测试残留工程（编号形如 UI-TEST-* / TEST-CLI-*）。

用法：
    python scripts/clean_test_projects.py            # 只列出将被删除的工程
    python scripts/clean_test_projects.py --apply    # 真正删除（级联删单位/人员/部位/隐患）
"""
import os
import sqlite3
import sys

from dbpath import resolve_db

DB = resolve_db()
PATTERNS = ("UI-TEST-%", "TEST-CLI-%")


def main() -> int:
    apply = "--apply" in sys.argv
    if not os.path.exists(DB):
        print(f"找不到数据库：{DB}")
        return 1
    if _is_running():
        print("检测到 urbsafe.exe 正在运行，请先关闭再执行。")
        return 2

    conn = sqlite3.connect(DB)
    conn.execute("PRAGMA foreign_keys = ON")
    where = " OR ".join(["code LIKE ?"] * len(PATTERNS))
    rows = conn.execute(f"SELECT id, code, name FROM project WHERE {where}", PATTERNS).fetchall()
    if not rows:
        print("没有需要清理的测试工程。")
        return 0
    for pid, code, name in rows:
        print(f"{'删除' if apply else '将删除'}  {code}  {name}  ({pid})")
    if apply:
        conn.execute(f"DELETE FROM project WHERE {where}", PATTERNS)
        conn.commit()
        print(f"已删除 {len(rows)} 个测试工程。")
        print("剩余工程：", conn.execute("SELECT code, name FROM project ORDER BY created_at").fetchall())
    else:
        print("（只预览，加 --apply 才真正删除）")
    conn.close()
    return 0


def _is_running() -> bool:
    try:
        import subprocess
        out = subprocess.run(
            ["tasklist", "/FI", "IMAGENAME eq urbsafe.exe", "/FO", "CSV", "/NH"],
            capture_output=True, text=True, timeout=15,
        ).stdout
    except Exception:
        return False
    return "urbsafe.exe" in out.lower()


if __name__ == "__main__":
    raise SystemExit(main())