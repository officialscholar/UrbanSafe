# UrbanSafe

[![License: AGPL v3](https://img.shields.io/badge/License-AGPL%20v3-blue.svg)](LICENSE)

房屋市政工程安全管理工具合集。一套共同的数据底座，每个工具一个独立界面，基于底座持续扩展。

**最新版本 v0.1.2** · [下载便携版](https://github.com/officialscholar/UrbanSafe/releases/download/v0.1.2/UrbanSafe_0.1.2_portable.zip) · [发布记录](https://github.com/officialscholar/UrbanSafe/releases)

- 桌面端：Tauri 2（Rust + WebView2）
- 前端：React 18 + TypeScript + Vite
- 数据：SQLite 单库，**库与程序分开存**——默认在 `%LOCALAPPDATA%\UrbanSafe\data\urbsafe.db`，删掉/覆盖/重装程序文件夹都不影响数据；exe 旁放一个空的 `portable.txt` 可切回「数据跟文件夹走」的绿色形态
- 分发：免安装，整个文件夹拷走就能用（`release\UrbanSafe_<版本>_portable.zip`）
- 视觉：Apple HIG 风格，浅色 / 深色 / 彩色三主题；项目内 `.skills/` 是设计依据，界面规范见 `AGENTS.md`

## 目录

```
UrbanSafe/
├─ AGENTS.md                 项目约定（界面依据、自查清单、构建命令）
├─ LICENSE                   AGPL-3.0 全文（GNU Affero 通用公共许可证第 3 版）
├─ NOTICE                    版权人、许可声明与源码地址
├─ CHANGELOG.md              版本更新记录
├─ CONTRIBUTING.md           参与贡献须知
├─ THIRD-PARTY-NOTICES.md    第三方组件与资料许可
├─ .agents/apple-design-context.md   设计上下文（本机，不入库）
├─ .skills/                  Apple HIG 技能（设计依据，第三方 MIT）
├─ docs/
│  ├─ 架构设计.md            分层、数据底座、工具契约、里程碑
│  ├─ 工具接入指南.md        新增工具的五步清单
│  ├─ 插件开发指南.md        插件基座规约与示例
│  ├─ 工具数据打通方案.md    跨工具共享数据的口径
│  ├─ 基础数据导入格式.md    JSON 交换格式 + CLI 用法（给 agent 用的批量录入通道）
├─ scripts/                  构建、便携打包、演示数据、截图与自动化脚本
├─ backups/                  源码快照（每次较大改动前）
├─ release/                  便携版产物（zip + 解压目录）
├─ src/                      前端壳 + 各工具界面
├─ src-tauri/                桌面端 + 数据底座 crate + CLI crate
└─ dist/                     前端构建产物（Tauri 打包时读取）
```

## 快速开始

```powershell
npm install
npm run dev        # 浏览器预览：Mock 数据，界面全功能可点
npm run build      # 类型检查 + 打包
```

桌面端（Rust 侧走本机 MinGW，`scripts/rust.ps1` 会自动补 PATH）：

```powershell
npm run core:test   # 数据底座单测（76 个用例，含迁移、照片文件化、备份恢复、日志 PDF 与电子签名）
npm run core:check  # Rust 整体类型检查
npm run app:dev     # 桌面端窗口（数据在 src-tauri/target/debug/data）
npm run app:build   # release exe + 便携 zip（见下方「打包」）
npm run app:portable  # 只重打便携 zip（exe 已存在时几秒完成）
npm run core:cli    # 编出无界面 CLI：src-tauri/target/release/urbsafe-cli.exe

python scripts/seed_demo.py          # 演示数据（幂等；执行前先关窗口）
python scripts/fix_demo_projects.py  # 重置当前工程为示例工程
python scripts/clean_test_projects.py --apply  # 清掉 UI-TEST-* / TEST-CLI-* 冒烟测试工程
```

## 批量导入基础数据（给 agent 用）

界面「基础数据 → 导入 / 导出」和命令行共用同一份 JSON 格式：工程按工程编号、单位按名称、班组按班组名（+单位名）、人员按姓名+证件编号、部位按路径匹配，留空的字段一律不改动。

同一个面板里还能直接吃 Excel：点「下载导入模板」拿到 `基础数据导入模板.xlsx`（三张表：单位 / 人员 / 班组，另附填写说明），填完选文件 → 试运行看统计 → 执行导入。表头认中文别名，空单元格不覆盖库里已有值；模板与解析都在 `crates\urbsafe-core\src\xlsx.rs`。

```powershell
# 先看模板，改完再导入
.\src-tauri\target\release\urbsafe-cli.exe --sample > my.json
.\src-tauri\target\release\urbsafe-cli.exe --import my.json --dry-run   # 试运行，不写库
.\src-tauri\target\release\urbsafe-cli.exe --import my.json             # 正式写入，报告同时落 exports\
.\src-tauri\target\release\urbsafe-cli.exe --export                    # 整库导出到 exports\
```

字段清单、匹配规则与最小示例见 `docs/基础数据导入格式.md`。

## 命令桥：界面能做的一切，脚本 / agent 也能做（v0.1.0 起）

`urbsafe-cli.exe` 现在可以直接调界面上的任何一条命令，实现是同一份（`urbsafe_core::api::dispatch`），
所以返回值结构、导出文书都与界面一致。

```powershell
urbsafe-cli.exe --list                                    # 62 条命令与参数
urbsafe-cli.exe --cmd hazard_ledger                       # 隐患台账
urbsafe-cli.exe --cmd inspect_export --args '{"id":"ins-...","kind":"notice","format":"pdf"}'

urbsafe-cli.exe --sample penalty_save                     # 该命令的入参骨架，改值就能跑
urbsafe-cli.exe --sample penalty_save > args.json
urbsafe-cli.exe --cmd penalty_save --args-file args.json
```

`--sample` 覆盖 6 条字段多的写命令（安全日志、检查记录、处罚单、人员、隐患复核、日志隐患转台账），
骨架与结构体由单测绑定，字段改名会先红。

写命令自动留快照到 `data\agent-backups\`、审计到 `data\agent-log.jsonl`；
找不到库就报错退出，不会悄悄新建空库。

界面开着时用 CLI 改库，界面会在 4 秒内自己跟上（正在输入时会先给一条提示，不丢草稿）。
同一台机器只允许开一个界面进程，重复双击会把已有窗口唤到前台。

## 安装版（NSIS 安装包）

```powershell
pwsh -NoProfile -File scripts\build-installer.ps1            # 用已构建的 exe 打安装包
pwsh -NoProfile -File scripts\build-installer.ps1 -BuildApp  # 先构建再打
```

产物在 `src-tauri\target\release\bundle\nsis\UrbanSafe_<版本>_x64-setup.exe`（约 1.8 MB，运行时另需系统 WebView2）。

- 按当前用户安装到 `%LOCALAPPDATA%\Programs\UrbanSafe`，不需要管理员；桌面与开始菜单各建一个快捷方式，卸载项写在 HKCU
- 缺 WebView2 运行时会弹窗引导到微软官方下载页，不静默失败
- 覆盖安装会先给运行中的 `urbsafe.exe` 发关闭消息，再替换文件；数据在 exe 旁的 `data\`，升级不动它
- 卸载前把 `data\` 改名成 `%LOCALAPPDATA%\UrbanSafe\data-保留-<日期>`，程序目录只清自己的文件；改不成就整体留着，绝不递归删数据
- 安装包脚本是自建的 `installer\urbsafe.nsi`，用本机 `%LOCALAPPDATA%\tauri\NSIS\nsis-3.13\makensis.exe` 编译，不走 `tauri build` 的 nsis target（那条路要联网下 NSIS 与插件、还会被 Defender 误判）

## 打包（便携版，免安装）

`npm run app:build` = `tauri build`（`bundle.active=false`，不出安装程序）+ `scripts\make-portable.ps1`，产出 `release\UrbanSafe_<版本>_portable.zip`。

- 包内是程序文件：`UrbanSafe.exe`、`urbsafe-cli.exe`、`WebView2Loader.dll`、`plugins\`、`knowledge\`、`使用说明.txt`；解压即用，不写注册表、不建快捷方式、不需要管理员
- **数据不在包里**：首次运行建到 `%LOCALAPPDATA%\UrbanSafe\data\`（`urbsafe.db` / `photos\` / `backups\` / `exports\`）。这样可以随便删、反复覆盖这个文件夹，台账和备份都还在
- 想让数据跟着文件夹走（U 盘、绿色版）：在 exe 旁放一个空的 `portable.txt`，数据就改用 `exe\data\`；优先级 `URBSAFE_DATA_DIR` 环境变量 > `portable.txt` > `%LOCALAPPDATA%\UrbanSafe\data`
- 旧布局（库在 `exe\data\`）升级后首次启动会整份搬到用户目录，原目录改名 `data.before-move-*` 留底，确认无误可自行删除
- `WebView2Loader.dll` 必须与 exe 同目录（GNU 工具链构建产物），删了会以 `0xC0000135` 静默退出
- 体积：exe 约 5.1 MB（引入 calamine 读 .xlsx 后涨了约 0.4 MB）；要安装版见上一节

## 数据与备份

- 一个 SQLite 库承载全部业务数据；**图片不进库**——照片、电子签名、企业 Logo 都落在 `photos\`，库里只存相对路径（schema v11 / v12 起）。
- 默认位置 `%LOCALAPPDATA%\UrbanSafe\data\`（`urbsafe.db`、`photos\`、`backups\`、`exports\`）。**程序目录删了不影响数据**；换电脑拷这个目录，或放 `portable.txt` 后用 `exe\data\`。
- 备份在 `data\backups\`：每天首次启动自动存一份 `urbsafe-daily-YYYYMMDD.db`（保留 7 份），手动备份保留 20 份；升级前的 `pre-migrate-*` 跨版本只留最近 2 份，恢复前的 `before-restore-*` 与删工程前的 `before-del-project-*` 不会被自动清理。同一块盘上的备份只防手滑，防不了硬盘坏——定期把 `data\` 拷到 U 盘或网盘。
- 界面「数据备份」可立即备份、打开备份文件夹，以及按份恢复（恢复会先在重启时把当前库存一份 `before-restore`，恢复错了还能换回来）。
- 启动会先做 `quick_check`；库真的读不出来时才改名 `urbsafe.corrupt-*` 并用最新可用备份顶上，页面顶部会告知。
- **导出产物不可变**：检查记录三件套、违约处罚单、隐患台账 CSV 的版式 / 字段 / 内容结构属于用户已经验收的成品，后续迭代只允许加旁路（新表、新列、新命令、界面新控件），不许改模板。新加的数据字段一律不进导出；改导出相关代码要先导一份基线，改完逐字节比对（见 `AGENTS.md` 第七节）。

## 插件：加工具不用重编 exe

程序目录下 `plugins\` 里一个文件夹就是一个工具，放进去重开软件，导航里就多一页——分组、切换动画、标题栏、页面外壳与内置工具完全一致。

```
plugins\risk-lite\
  plugin.json     清单：id / name / group / icon / entry
  main.js         入口：UrbanSafePlugins.register({ id, render(el, ctx) })
  style.css       可选
```

```js
UrbanSafePlugins.register({
  id: 'risk-lite',
  render: function (el, ctx) {
    el.innerHTML = '<p>你好，' + ctx.project.name + '</p>';
    ctx.data.set('hello', '1');   // 插件私有键值，存 plugin_kv 表
  },
});
```

- 数据只有 `plugin_kv` 一张键值表；**不许建表、不许改业务表、不许改任何导出产物**（导出产物锁死在 `AGENTS.md` 第七节）。
- 坏插件只坏自己那一页，顶部提示条说明原因，不影响启动与其他工具。
- 文件夹改名加 `_` 前缀即停用；删掉文件夹即卸载（数据留着）。
- 完整规约与可用接口：`docs\插件开发指南.md`；模板：`plugins\risk-lite\`。

## 已接入的工具

| 工具 | 状态 | 说明 |
|---|---|---|
| 总览 | 可用 | 工程信息、七张指标卡（本月已填日志、隐患总数、未闭环、逾期未闭环、已核对闭环、本月罚款、累计日志——隐患四项与罚款全部取隐患台账同一口径，与台账页数字必然对得上）、证照到期提醒清单（点条目跳基础数据）、数据底座计数（单位/班组/人员/部位）、按类别分布、最近日志、本月填写进度、工具入口、打开导出文件夹；顶部「导出本月全套」一次导出日志月报、本月检查记录三件套、本月罚单与隐患台账 CSV，按类别落 `data\exports\`，哪一件失败会列出原因、其余照常出 |
| 基础数据 | 可用 | 底座数据：多工程切换（在用/已归档分组）、工程档案（面积/造价/许可证号）、参建单位（10 类单位：建设/勘察/设计/施工/监理/分包/租赁/检测/供应/维保，记资质、安许证与业务范围）、作业班组（负责人/电话/总人数/所属单位）、人员台账（岗位分管理人员与一线作业人员两类，工种/专业按类别给预设、可自定义；三类人员/特种作业证书+在场状态，可按单位/类别/岗位/工种/状态筛选，支持 Excel 式多级排序）、部位树；工程可归档（只隐藏不删数据）或连同下级数据一并删除（删除前列出单位/班组/人员/部位条数）；顶部「导入 / 导出」走 JSON 与 Excel |
| 安全检查 · 安全日志 | 可用 | 专职安全生产管理人员安全日志，一日一页（施工内容/风险/活动 + 五段检查情况 + 隐患一览）；三处字段都是点进输入框才展开预设胶囊、离开自动收起，点一下带入、点第二下撤回：「作业人数」展开在场班组（如「木工班组 32 人」，人数取自基础数据，下方自动累计人数），「当日主要安全生产风险」9 个常用项（高处作业、动火作业、起重吊装作业、临时用电作业、交叉施工、基坑开挖、有限空间作业、起重设备安拆作业、模板支撑体系搭拆作业），「当日安全活动情况」11 个常用项（班前教育、入场安全教育、项目部周检查、项目部安全例会、监理例会、安全技术交底、应急演练、全员安全大会、公司安全部检查、公司领导带班检查、专项安全检查）；写完停手 1.2 秒自动按当天那一行落库，也可 Ctrl+S 立即保存，切换日期和导出 PDF 前会先把没存的内容写进去（空白页不会凭空建日志）；可「导出当日」，或「导出整月」一次得到封面（不带边框）+ 当月每日日志页；签名只保留电子签字——卡片里不再有签名人选项和输入框，签名人自动取人员台账里的安全经理（其次首位专职安全员），上传一次就跟着工程走、之后每天自动套用；PNG（透明底也可）、JPG 都能用，去底按「墨色浓度 × 原透明度」换算，透明底不会再变成整块黑，白纸底自动去白，深色底照片检测到边缘偏暗就原样保留不打洞；导出时签名打印在签名行；「删除当天日志」按钮在工具栏天气框后面，删当天这一页前会二次确认；隐患一览的部位输入框带部位树候选（与检查记录同一份部位树 + 历次手写部位），每条隐患右侧有「转台账」——转进隐患台账立账后可继续在台账里跟踪复核，已转的显示蓝色徽标，重复点不会重复立账 |
| 安全检查 · 违约处罚 | 可用 | 按公司标准表开具安全违约处罚单，导出 Word / PDF（照片最多 4 张，自动等比排进原版式）；责任单位候选与检查记录同一口径（基础数据里可受检的单位 + 作业班组，选单位时自动带出单位负责人与电话），项目经理 / 检查人员取自人员台账；可从隐患台账「开单」直接起草，单位、事由、金额、关联隐患自动带出，保存后台账那一行标「已处罚」，删单自动解除关联；编号按日流水、可改不可重；现场照片支持截图或手机照片直接 Ctrl+V 粘贴，自动压到打印清晰的大小；企业 Logo（换图只影响之后的导出，可一键恢复公司标准 Logo）、表头文字、收款账户（多张，开单时选）都在右侧「单证设置」里；已开单据可随时打开续改 |
| 安全检查 · 检查记录 | 可用 | 登记每次例行检查：文书要素（受检单位、工程名称、检查类型、检查内容多选、签发部门与签发/整改/验证/督办/项目经理、参加检查人员、整改期限与罚款）一次填完；工具条「复制上一条」把最近一条的检查类型、内容、签发部门、人员、期限与罚款带出来，只换日期与新编号、隐患清空重填；逐条录隐患，部位下拉取基础数据的部位树也可手输，隐患情况自动同步进检查记录正文；过程照片不限张数、隐患配整改前/后照片；一键导出安全检查记录表、隐患整改通知书、整改回复单，均 Word + PDF，未填的签字位也留出下划线；处理意见预设与安全日志一样，点输入框才展开、离开收起 |
| 安全检查 · 隐患台账 | 可用 | 一张清单合并两个来源：检查记录里的隐患 + 安全日志「转台账」的隐患（日志来源在日期下挂蓝色「日志」标）；总数、未整改、逾期未复核、复核完成率四个指标；按状态 / 来源（检查记录·安全日志）/ 处罚（未处罚·已处罚）/ 受检单位 / 部位 / 检查日期区间 / 关键词筛选；行内直接改「未整改 → 已整改 → 已复核」，标已复核自动补当天日期，退回未整改清空复核日期但保留备注；整改期限按「检查日期 + 整改天数」算（日志来源用日志自己填的期限），过期的日期标红并挂「逾期」；每行可「开单」跳违约处罚并回写「已处罚」，可导出台账 CSV 到 `data\exports\隐患台账\`（列与版式保持不变） |
| 安全检查 · 资料清单（插件） | 可用（插件） | `plugins\doc-list` 把《房屋市政工程施工现场安全资料全套目录（V1.1）》17 类 172 项做成一页速查：顶部只有类别下拉（总目录 / 编制依据 / 17 类，带项数）、完成情况下拉、搜索框与计数；选类或点总目录任一行进入该类，明细给序号 / 完成情况 / 资料名称 / 责任人 / 形成时点 / 依据；每行「完成情况」是彩色胶囊（未完成·已完成·日任务·周任务·月任务·季度任务·半年任务·年度任务），点一下自绘面板改状态，按状态筛选后只留匹配项，状态存在插件自己的 `plugin_kv`（单键 `status`）不动业务库；编制依据做 6 列表格（序号 / 文件名称 / 文号 / 标准号 / 备注 / 官方链接），文件名称只留纯名（「试行」「2024 版」「2021 年修正」等后缀一律搬进备注），备注记发布日期、实施日期、公告号、被替代情况与版本；**44 条全部有官方原文链接，且以「点开能看到条文正文」为准**——法律与国务院条例走中国政府网 / 人大网 / 应急部原文，GB 与 JGJ 走国务院网站附件 PDF、住建部标准直链、山东济南与上海住建部门的标准库 PDF，四川地方标准走省住建厅的通知与标准正文；确有标准只在部委发公告的（GB 50089、JGJ 162），链接给能读到正文的政府或行业权威页并在备注写明，点「查看原文」用系统浏览器打开；搜索跨全部条目按类分组并高亮命中词，也能按完成情况过滤；数据由 `plugins\doc-list\tools\build-doclist.py` 从 `source\doclist.docx` 解析生成，文号 / 标准号 / 备注 / 链接在同目录 `data\basis-links.json`，换版本把新 docx 放进去重跑即可 |
| 数据备份 | 可用 | 库体积、照片文件体积与张数、备份份数一目了然；立即备份 / 打开备份文件夹；备份记录按来源标注（自动 / 升级前 / 恢复前），选一份即可恢复，恢复走「覆盖当前数据并重启」，重启时先把当前库存底 |
| 检查更新（标题栏） | 可用 | 标题栏左侧色轮旁一枚刷新图标：启动 3 秒后静默查一次 GitHub 最新 Release，有新版才亮红点（不弹窗）；点开是可读的更新面板（当前版本 → 最新版本、发布日期、更新说明），「下载更新包」把便携包下载到 `data\updates\` 并给出落地路径，关机后解压覆盖即可——**不热替换正在运行的程序**。数据在 `%LOCALAPPDATA%\UrbanSafe\data`，换 exe 不影响库。走系统 TLS（SChannel），不打包根证书；`urbsafe-cli --cmd update_check` 同一条实现，agent 也能查 |
| 风险管控 · 风险辨识（示例插件） | 可用（插件） | `plugins\risk-lite` 演示插件形态：作业活动 + 风险等级（低/一般/较大/重大）+ 控制措施，数据存 `plugin_kv`；复制这个文件夹改 id 就是新工具 |
| 危大工程 / 文书与档案 | 规划中 | 表结构与界面待接入；侧栏与总览暂不展示，避免点到空页 |

## 许可证

[GNU Affero 通用公共许可证第 3 版](LICENSE)（AGPL-3.0-or-later）© 2026 UrbanSafe contributors。

- **可以**自由使用、修改、分发，商业使用也可以；
- **要求**：分发程序（含修改版）时须一并提供完整对应源码，或按 AGPL 规定给出获取源码的书面承诺；修改版须同样以 AGPL 发布；
- **网络条款**：如果有人把本程序或其修改版改成联网服务供他人使用，也必须向使用者提供源码；
- **无担保**：按现状提供，作者不承担使用后果。

本仓库即对应源码：<https://github.com/officialscholar/UrbanSafe>。发布版（`release\UrbanSafe_<版本>_portable.zip`）与该地址上的同版本 tag 一一对应。版权人、许可声明与源码地址另见 [NOTICE](NOTICE)。

随仓库分发的第三方内容（Tauri、React、rusqlite、calamine 等依赖，以及 `.skills/` 下两套 Apple HIG 技能）各有其自己的许可，**不受本项目的 AGPL 约束**，详见 [THIRD-PARTY-NOTICES.md](THIRD-PARTY-NOTICES.md)。

> 历史说明：v0.1.0 / v0.1.1 的发布包已下线（当时按 MIT 发布，已获得的授权不可撤销）；自 0.1.2 起改为 AGPL-3.0。

## 免责

本项目是内部安全管理台账与文书辅助工具，**不构成对任何工程合规性、安全性的判定或背书**。导出的文书请按所在单位与主管部门的要求复核后使用；数据请自行备份（程序内已提供手动 + 每日自动备份）。
