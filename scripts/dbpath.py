"""UrbanSafe 数据库路径解析（供开发/演示脚本共用）

便携版的数据跟着 exe 走，脚本要能找到"当前实际在用的那个库"。查找顺序：

1. 环境变量 URBSAFE_DB 指定的文件
2. 项目根下 release/UrbanSafe_portable/data/urbsafe.db（正在用的那份便携版）
3. src-tauri/target/release/data/urbsafe.db（release exe 跑过的地方）
4. src-tauri/target/debug/data/urbsafe.db（npm run app:dev 跑过的地方）
5. 旧版 %APPDATA%/com.urbsafe.desktop/urbsafe.db（迁移前的安装版数据）

都不存在时返回第 3 项（让调用方报"请先启动一次程序"）。
"""

import glob
import os

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))


def _candidates() -> list[str]:
    env = os.environ.get("URBSAFE_DB")
    if env:
        return [env]
    # 两种命名都认：release\UrbanSafe_portable（在用那份，不带版本号）
    # 与 release\UrbanSafe_<版本>_portable（-KeepUnpacked 解出来的试跑副本）
    found = glob.glob(os.path.join(ROOT, "release", "UrbanSafe*_portable", "data", "urbsafe.db"))
    found += [
        os.path.join(ROOT, "src-tauri", "target", "release", "data", "urbsafe.db"),
        os.path.join(ROOT, "src-tauri", "target", "debug", "data", "urbsafe.db"),
    ]
    appdata = os.environ.get("APPDATA")
    if appdata:
        found.append(os.path.join(appdata, "com.urbsafe.desktop", "urbsafe.db"))
    return found


def resolve_db() -> str:
    for path in _candidates():
        if os.path.exists(path):
            return path
    return os.path.join(ROOT, "src-tauri", "target", "release", "data", "urbsafe.db")


if __name__ == "__main__":
    print(resolve_db())