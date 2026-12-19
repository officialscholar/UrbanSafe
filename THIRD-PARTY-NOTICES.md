# 第三方组件与致谢

UrbanSafe 本体以 **AGPL-3.0-or-later** 发布（见 [LICENSE](LICENSE)）。以下是随仓库分发或参与构建的第三方内容——**它们各有自己的许可，不受本项目 AGPL 约束**，重新分发时请一并保留其版权与许可声明。

宽松许可（MIT / Apache-2.0）的第三方代码可以并入 AGPL 项目，但并入不等于改授权：这些部分仍按其原许可提供，任何人也可以单独按原许可使用它们。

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
| `.skills/apple-hig-designer/` | Apple HIG 界面规格与代码模板 | MIT，Copyright (c) 2024 Apple HIG Designer Contributors（见该目录 `LICENSE`） |
| `.skills/apple-hig-reference/` | Apple HIG 条文库（14 分册） | 随项目引入时声明为 MIT 的第三方整理库；该目录未随附许可文件，**条文原文版权归 Apple Inc.** |
| `plugins/doc-list/source/` | 工程资料清单源文件 | 公开的工程资料归档目录整理，仅作检索用途 |
| `标准产物/` | 房建市政工程项目概况表标准样式说明 | 依据住建部门公开的项目资料归档要求整理 |

> Apple HIG 条文本身的知识产权归 Apple Inc. 所有；`.skills/` 下的技能是第三方按 MIT 发布的整理版本，条文原文引用请以 [Apple 官方文档](https://developer.apple.com/design/human-interface-guidelines) 为准。

## 分发本程序时要带什么

AGPL 的要求是「给二进制就得给对应源码」。因此转发便携版压缩包时，请至少保留：

1. `LICENSE`（AGPL-3.0 官方全文，不含任何附加条款）；
2. `NOTICE`（本项目的版权人、许可选择与源码地址）；
3. 本文件（第三方许可与归属）；
4. 源码获取方式——本仓库 <https://github.com/officialscholar/UrbanSafe>，与发布包同版本 tag 对应。

只把 `UrbanSafe.exe` 单独拷给别人，严格说不满足 AGPL 的源码提供义务。

## 免责

本项目是内部安全管理台账与文书辅助工具，不构成对任何工程合规性、安全性的判定或背书。导出的文书请按所在单位与主管部门的要求复核后使用。