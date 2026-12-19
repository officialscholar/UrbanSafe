# 第三方组件与致谢

UrbanSafe 本体以 MIT 协议发布（见 [LICENSE](LICENSE)）。以下是随仓库分发或参与构建的第三方内容，各有其自己的许可，重新分发时请一并保留。

## 运行与构建依赖

| 组件 | 用途 | 许可 |
|---|---|---|
| [Tauri](https://tauri.app/) 2 | 桌面外壳（WebView2 + Rust） | MIT / Apache-2.0 |
| [React](https://react.dev/) 18 | 前端界面 | MIT |
| [rusqlite](https://github.com/rusqlite/rusqlite)（bundled SQLite） | 本地数据库 | MIT |
| [calamine](https://github.com/tafia/calamine) | Excel 读取 | MIT |
| [rust_xlsxwriter](https://github.com/jmcnamara/rust_xlsxwriter) | Excel 导出 | MIT / Apache-2.0 |
| [ureq](https://github.com/algesten/ureq) | 检查更新（HTTPS） | MIT / Apache-2.0 |
| [Vite](https://vite.dev/) | 前端构建 | MIT |

完整的依赖树与其许可可在构建后通过 `cargo metadata` / `npm ls` 查得。

## 随仓库分发的第三方资料

| 路径 | 内容 | 来源与许可 |
|---|---|---|
| `.skills/apple-hig-designer/` | Apple HIG 界面规格与代码模板 | 第三方开源技能，MIT |
| `.skills/apple-hig-reference/` | Apple HIG 条文库（14 分册） | 第三方开源技能，MIT |
| `plugins/doc-list/source/` | 工程资料清单源文件 | 公开的工程资料归档目录整理，仅作检索用途 |
| `标准产物/` | 房建市政工程项目概况表标准样式说明 | 依据住建部门公开的项目资料归档要求整理 |

> Apple HIG 条文本身的知识产权归 Apple Inc. 所有；`.skills/` 下的技能是第三方按 MIT 发布的整理版本，条文原文引用请以 [Apple 官方文档](https://developer.apple.com/design/human-interface-guidelines) 为准。

## 免责

本项目是内部安全管理台账与文书辅助工具，不构成对任何工程合规性、安全性的判定或背书。导出的文书请按所在单位与主管部门的要求复核后使用。