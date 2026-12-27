# UrbanSafe — 项目协作约定（Agent 必读）

本文件位于项目根目录，任何在本项目中工作的 Agent 开始动手前先读完本文。

## 零、先读经验账本，再动手（避免反复）

**`.agents/` 是本机的内部协作资料：`lessons.md`（经验账本：用户已拍板的决定、反复踩过的坑、每轮交付流程、已知缺口）、`iteration-guardrails.md`（红线清单：数据安全、迁移原子性、插件越界、导出不可变 + 收工自查）、`apple-design-context.md`（设计上下文）。这三个文件只在本机，被 `.gitignore` 排除、不随源码公开——所以克隆本仓库看不到它们，属于正常。**

**在本机动手前先读它们：任何"优化 / 调整 / 重做"之前逐条确认本轮改动没有回退其中已定的决定——用户已多次因为同类问题返工。**

公开仓库里能看到的规矩就是本文件以下各节；改动过 `.agents/` 里任何决定时，同步更新本文件对应条目。

改完前端跑一条自检：

```powershell
npm run ui:check     # scripts/check-conventions.mjs，9 条约定（R1–R9），FAIL 必改
```

自检里的 `DEBT` 名单是"已知欠账"，只 WARN 不拦构建；把某条欠账改掉后记得从名单里删。新出现的违规一律 FAIL。其中 **R9「命令表不许漂移」要求 `api.rs::COMMANDS`、`dispatch` 分支、`main.rs::generate_handler!` 三处同步，且 `spec!` 必须写成单行**（折行会漏检）。

---

## 一、界面设计强制依据（最高优先级）

**本项目所有软件界面（Web / 桌面端 / 移动端 / 原型稿 / 截图评审）一律以 `.skills/` 下两套 Apple HIG 技能为唯一设计依据，无需用户再次提醒，自动调用。**

| 目录 | 角色 | 什么时候必须读 |
|---|---|---|
| `.skills/apple-hig-designer/SKILL.md` | **产出**：苹果风界面的规格、组件范式、代码模板 | 新建或修改任何界面、组件、配色、动效之前 |
| `.skills/apple-hig-reference/SKILL.md` | **核对**：HIG 条文原文库（14 分册 / 170 篇），每条附官方出处 | 需要引用规范原文、确认具体数值、做合规审计时 |

调用顺序固定为：**先 `apple-hig-designer` 定方案 → 需要具体条文或数值时查 `apple-hig-reference` → 落地代码 → 按第五节清单自查。**

可直接复用的现成资产：

- `.skills/apple-hig-designer/resources/design-tokens.css`：完整 CSS 变量（字体阶梯、系统色浅/深色、8pt 间距、圆角、缓动曲线），新界面直接引入，禁止另起一套色板。
- `.skills/apple-hig-designer/resources/components.jsx`：按钮、卡片、输入框、Tab Bar、Sheet、Alert 等 React 模板。
- `.skills/apple-hig-designer/resources/ui-patterns.md`、`REFERENCE.md`：交互范式与实现细节。

---

## 二、本项目已定的设计基线

详见 `.agents/apple-design-context.md`。要点：

- 视觉基调：Apple HIG 风格，浅色/深色双模式，语义色而非硬编码色值；
- 字体：SF Pro 系统字体栈，中文回退 `PingFang SC` / `Microsoft YaHei`，正文 17px 基准；
- 间距：8pt 网格；圆角：同心圆角（内圆角 + 内边距 = 外圆角）；
- 触控/点击区：≥ 44×44pt；表格行高 ≥ 44px；
- 玻璃拟态、渐变光晕等装饰效果**默认关闭**，用户明确要求时才启用，并必须提供无毛玻璃降级方案；
- 窗口按钮：三色交通灯样式，但**固定在标题栏最右侧**（关闭 → 最小化 → 最大化），这是项目决策，不要按 macOS 左置惯例改回去，详见 `.agents/apple-design-context.md`「桌面窗口与标题栏」；
- 工具页**绝对不自绘标题栏**：`.toolbar`、`.page-head`（图标 + 大标题 + 分组小字）、面包屑都禁止，工具名只出现在系统标题栏与侧栏选中项。页面身份靠「导航选中块与页面拼成一体」表达——`.nav-mark` 用**工具页底色 `--bg-grouped-primary`**（不是纯白）、右侧与侧栏外沿齐平，做成工具页从导航里凸出的一块，侧栏不再画右边框；详见 `.agents/apple-design-context.md`「页面外壳与层级」；
- **外壳配色分层**：`--shell-tint`（系统灰掺 5% 系统蓝）由标题栏与侧栏共用，侧栏必须比工具页深一档；
- **外观三主题**：浅色 / 深色 / 彩色，靠 `<html data-theme>` 切换（`src/core/theme.ts` + `design-tokens.css` 的 `[data-theme=...]` 段），组件里禁止判断主题、禁止只对浅色成立的硬编码色；切换控件在标题栏最左（12px 色轮圆点，与右侧交通灯同规格）；
- **侧栏 208px**，分组固定「工作台 → 安全检查 → 数据底座」，数据底座钉在侧栏底部；未接入的「风险管控」「档案」已隐藏，不要再加回导航或总览；
- **导航三状态层**：常态透明 / 悬停为 `inset 1px` 极细蓝色描边（不铺底色）/ 点击切换用页面同色的 `.nav-mark` 滑动块，三者不要互相替代；
- **导航与页面要无缝**：导航切换时选中块用 `transform` 260ms `--ease-out` 滑过去（`useLayoutEffect` 里量位置），与 `.page-slide` 左右滑入同频，不闪不跳；
- **导出按业务分目录**：`data/exports/<类别>/`（安全日志 / 违约处罚单 / 检查记录 / 隐患台账 / 基础数据），新增导出必须传类别，禁止平铺到 `exports/` 根；
- **台账类 CSV 的长数字必须文本化**：身份证号 / 手机号 / 纯数字证号用 `textCell()` 写成 `="…"`，否则 Excel 会显示成 `5.13E+17` 或末位归零；
- **表内输入对齐**：表格单元格里的输入统一 44px 高、同一行共中线（多行用「单行 44 + 长高」，别用固定两行高）；**禁止原生 `datalist`** 做下拉，用自绘面板（portal + `position: fixed`，左边与单元格齐平）；窄列输入补 `title`；
- **照片等二进制一律走文件，不进数据库**：schema v11 起库里的照片列只存相对路径 `photos/p<hash>-<len>.<ext>`，字节落 `data\photos\`；v12 起电子签名（`signature.image`）与处罚单企业 Logo（`penalty_config.logo`）同样如此。写侧只用 `media::store()`，读侧只用 `media::load_bytes()` / `media::to_data_url()`，前端渲染只走 `api.photoUrl()`（自定义协议 `urbsafe://`，Windows 下是 `http://urbsafe.localhost/…`）。**禁止再往 TEXT 列塞 base64**，也禁止绕开 `media` 自己拼协议地址；`media::gc()` 只删自己命名（`p<hash>-<len>.<ext>`）且三处照片列 + 签名 + Logo 都不引用的文件，新增图片列要同步加进 gc 的引用集合；
- **数据可靠性是硬要求**：`db::open()` 会做 `quick_check`、版本落后时先落 `pre-migrate-vN-*.db` 再迁移；备份落在 **`文档\UrbanSafe备份\`**（由 `backup::dir()` 唯一决定：`USERPROFILE\Documents` → `OneDrive\Documents` → 退回库旁 `backups\`；手动 20 份、每日自动 7 份，`before-restore-*` / `before-del-project-*` 不清理，`pre-migrate-*` 由 `db.rs::trim_pre_migrate` **跨版本只留最近 2 份**——别再按版本分组计数，那会随迭代次数线性堆积；每日自动备份 `urbsafe-daily-YYYYMMDD.db` 由界面启动时给本地日期，一天只备一次）。**备份必须与程序、与库分开**：用户明确否决过「把库一起搬出程序文件夹」，也否决过「备份跟 exe 走」，改这块之前先看 `.agents/lessons.md`。`cargo test` 一律通过 `backup::TEST_DOCS` 注入临时目录，禁止让测试写真实「文档」。新增任何会重写历史数据的功能（迁移、批量替换、导入覆盖）之前，必须先 `backup::create()` 留一份；
- **数据目录只放不可再生的东西**：`data\` 里只有 `urbsafe.db`、`photos\`、`exports\`（备份**不在**这里，在「文档\UrbanSafe备份」）；可再生的缓存一律不许落进来。WebView2 的用户数据目录（`EBWebView`，几十上百 MB）由 `main()` 通过 `WEBVIEW2_USER_DATA_FOLDER` 固定到 `%LOCALAPPDATA%\UrbanSafe\webview2`——别改回默认位置，它一旦落进 `data\` 就会被用户"复制 data 做备份"白带一份，误删还会白屏。**连带规矩：任何存在 WebView2 缓存里的持久化（首当其冲是 localStorage）都要在 `tool_state` 里留一份**，主题已经这么做（`__shell__/theme`），新加同类设置照办；
- **删除不给「撤销」，只给「删前留备份」**：`project_delete` 在级联删除前强制存一份 `before-del-project-*`。**不要自己加回收站、软删、操作留痕这类改变产品形态的功能**——2026-12-18 做过的 v28 回收站与 v29 修改留痕已被用户整体否决并撤除（现 schema v30 把两张表 DROP 掉了），删除的安全性靠备份与「删前提示影响范围」来保证；
- **启动失败不要一律当坏库**：`db::open()` 出错时先用 `db::db_healthy()` 只读 `quick_check` 判定——库是好的就报错停下（多半是新迁移写错），只有真读不出来才改名 `urbsafe.corrupt-*` 并换备份；
- **恢复不热替换**：选备份 → 校验 → 抄成 `urbsafe.restore-pending.db` → 重启时 `apply_pending()` 换库（先把当前库存成 `before-restore`）。不要试图在程序运行中替换正在使用的 `.db`；
- **隐患状态挂在 `inspection_hazard` 行上**：闭环状态（`status` / `review_date` / `review_note`，schema v13）与检查记录共用同一条隐患行，因此 `save_inspection` **必须按 id 原地更新**（有 id 且存在的 UPDATE、界面删掉的 DELETE、无 id 的 INSERT），**禁止整表 DELETE 再 INSERT**——那会把已复核状态冲回空。改这段先看单测 `review_survives_inspection_save`；
- **Excel 导入复用 JSON 导入**：`.xlsx` 只在 `xlsx.rs` 里解析成 `BasicPack`，随后一律交给 `pack::import_json`（同一套 upsert + 试运行 + `ImportReport`，空单元格不覆盖旧值）。禁止为 Excel 另写一套写库逻辑；身份证号等长数字导出仍走 `textCell()`；
- **人员岗位与工种是两条线**：岗位（`person.role`）只写岗位，类别由 `personCategoryOfRole()` 从岗位推断（管理 / 一线），**不新增库列**；工种/专业（`person.trade`）的候选集由 `tradeOptionsForRole()` 按类别切换，管理岗给「专业」、一线岗给「工种」。清单外的旧值必须能以「（原值）」保留，编辑一次不许静默改值；
- **单位类型权重有两处**：`constants.ts` 的 `ORG_KIND_WEIGHT`（界面排序）与 `basic.rs` 的 `PERSON_ORDER` / `CREW_ORDER`（出厂默认顺序）必须同步，新增单位类型时一起改；
- 无障碍：正文对比度 ≥ 4.5:1，大字 ≥ 3:1，支持 `prefers-reduced-motion`，交互元素带可访问名称。
- **录入即保存（2026-12-20 定调）**：任何录入界面都不许「填完还要点保存才落库」。长文本与表格逐格录入用
  `AUTOSAVE_DELAY`（600ms，`src/core/useFlushOnLeave.ts`）落库，并挂 `useFlushOnLeave()` 在
  pagehide / beforeunload / visibilitychange / 组件卸载四处补写（回调里读 ref，别用闭包里的旧 state）；
  工具条要有「已保存 时:分」回执 + Ctrl+S；点选类（复核状态、完成情况、勾选）在 onChange 里直接写；
  行内改名回车与**失焦**都提交、Esc 还原；「提交一条记录」的弹窗（人员档案、危大条目）保留保存按钮，
  但必须给 `Sheet` 传 `onBeforeClose`，有改动先 `window.confirm`（判据 `hasEdits()`，`src/ui/index.tsx`）。
  自检式提问：**打完最后一个字、不点任何按钮、直接关窗口，数据还在吗？**

- **工具条控件统一（2026-12-20 定调）**：工具条 / 卡片头 / 筛选条里的按钮、输入框、下拉、分段一律
  **32px 高、13px 字**（宿主规则集中在 `app.css` 末尾「工具条控件统一」块，插件在各自 `style.css`
  复刻同一套）；正文表单、弹窗底部、表格单元格内的输入仍是 **44px**。颜色只有四档：
  **主**（蓝底白字，一个区最多一个）、**次**（白底 1px 细边 + 主文字色，即 `.btn-secondary`，
  「导出 Word / 导出 PDF / 导出文件夹」都在这档）、**弱**（透明灰字，列表行内的「打开 / ✕」）、
  **破坏性**（弱红底，删除类）。位置固定：左侧视图 / 筛选 / 搜索，右侧「统计 → 保存回执 → 动作」；
  **「打开导出文件夹」紧邻「导出」左侧**，不许单独塞进下拉菜单，也不许有的工具放界面、有的放下拉。
  同类动作用同一个词（导出 / 导出文件夹 / 表格设置 / 新增 / 删除），别一个工具叫「列设置」另一个叫「表格设置」。
  `npm run ui:check` 的 **R10** 会拦高度回退，新增工具条类名记得进 R10 的选择器名单。
本项目是安全管理的重录入工具（台账、表单、文书导出为主），**信息密度与可读性优先于视觉花哨**：表格、表单、列表是主角，界面 chrome 要克制。

---

## 三、目录约定

```
UrbanSafe/
├─ AGENTS.md                      # 本文件，项目约定
├─ .agents/apple-design-context.md # 项目设计上下文（改动设计基线时同步更新）
├─ .skills/                       # Apple HIG 技能（设计依据，勿删）
│  ├─ apple-hig-designer/
│  └─ apple-hig-reference/
└─ （应用代码、assets 等按实际结构放置）
```

- `.skills/` 内容为第三方开源技能（MIT），除升级外不要改写；需要追加项目专属规则时写进 `.agents/apple-design-context.md` 或本文件。
- 修改任何交付物前先备份当前版本，再动手。

---

## 四、禁止事项

- 禁止不使用上述技能、凭印象写"苹果风"界面；
- 禁止编造 HIG 数值或出处：库里查不到就说明未收录，并指向 <https://developer.apple.com/design/human-interface-guidelines>；
- 禁止为凑视觉自行发明色板、阴影、圆角尺度，一律取 `design-tokens.css` 的变量；
- 禁止在深色模式下简单反色，必须用语义色分别定义。
- **禁止任何改动改变最终导出的文件产物**——检查记录三件套（安全检查记录表 / 隐患整改通知书 / 整改回复单）、违约处罚单、隐患台账 CSV 的版式、字段、内容结构与笔数必须保持不变。详见第七节，动导出相关代码前必读。

---

## 五、交付前自查清单

- [ ] 字体走 SF 栈，字号取自 HIG 阶梯（11 / 12 / 13 / 15 / 17 / 20 / 22 / 28 / 34）
- [ ] 颜色全部引用系统语义色，浅色与深色两套都验过
- [ ] 间距为 8pt 网格倍数（4 的倍数最小值）
- [ ] 可点击元素 ≥ 44×44pt，表单控件高度 ≥ 44px
- [ ] 圆角满足同心规则，未出现内圆角大于外圆角
- [ ] 动效使用 HIG 缓动曲线，时长 100/200/300/500ms 档位，且尊重 `prefers-reduced-motion`
- [ ] 主按钮为胶囊形，按压反馈 `scale(0.98)`
- [ ] 对比度达标，焦点态可见，图标带 `aria-label`
- [ ] 关键设计决策能说出依据（对应 `.skills/apple-hig-reference` 的具体分册与条目）

---

## 六、构建与验证命令

```powershell
npm install                     # 前端依赖
npm run dev                     # 浏览器预览（Mock 数据，端口 1420）
npm run build                   # tsc --noEmit + vite build，交付前必跑
npm run core:test               # 数据底座单测（迁移、隐患、基础数据）
npm run test:ui                 # 前端纯函数单测（vitest，签字开关 / 危大判定）
npm run core:check              # Rust 整体类型检查
npm run app:dev                 # Tauri 桌面端
npm run app:build               # 出 exe + 便携版 zip（release\）
pwsh -File scripts\build-installer.ps1   # 出 NSIS 安装包（加 -BuildApp 可先构建）
pwsh -File scripts\publish-release.ps1 -Version 0.1.1   # 打标签 + 建 GitHub Release + 上传便携包
```

- **`npm run app:build` 只产出 `release\UrbanSafe_<版本>_portable.zip`，不会更新 `release\UrbanSafe_portable\`**（`make-portable.ps1` 明确"永远不碰"那份正在用的程序，因为它含 `data\`）。所以实机验收前必须手工把 `src-tauri\target\release\urbsafe.exe` 复制成 `release\UrbanSafe_portable\UrbanSafe.exe`，否则验的是旧版——2026-12-20 就踩过这个坑，连量三轮都还是旧界面。
- 改 Rust 代码后先跑 `npm run core:test`；改前端后先跑 `npm run build`（类型错误会直接拦住）与 `npm run ui:check`（约定自检）；动了 `signature.ts` / `hazard.ts` 里的纯函数再跑 `npm run test:ui`（vitest，固定 `vitest@2`——v3+ 要求 vite ≥6）。
- **`release\` 只留当前版本**：正在使用的那份固定放 `release\UrbanSafe_portable\`（不带版本号，含 `data\`）；`make-portable.ps1` 默认只出 `UrbanSafe_<版本>_portable.zip` 并自动删掉旧版本 zip，不再解压成目录（要试跑加 `-KeepUnpacked`）。不要在 `release\` 里手工留历史版本目录——三个月就能堆出上百 MB 且认不出哪份是活的。
- **两个远端**：`origin` = 公开仓库 `officialscholar/UrbanSafe`（只有干净的公开历史），`archive` = 私有存档 `officialscholar/UrbanSafe-archive`（含完整开发历史与内部记录）。日常提交推 `origin`；推送前想确认历史里有真实姓名/项目名，先看存档库而不是公开库。
- **公开前脱敏是常设要求**：真实人名、项目名、本机路径一律不许进 `origin`；`.agents/` 与 `docs/samples/` 被 `.gitignore` 排除，别为了"方便"把它们 `git add -f` 回去。
- Rust 侧走 MinGW-w64（winget 装的 WinLibs UCRT），`scripts/rust.ps1` 会自动把 gcc 加进 PATH；直接敲 `cargo` 会因为找不到 C 编译器而失败。
- **推送 GitHub 走本机代理**：系统代理开着（`127.0.0.1:7890`）但 git 没配代理时，`git push` 会 `Recv failure: Connection was reset`。命令级带上即可，别改全局配置：
  `git -c http.proxy=http://127.0.0.1:7890 -c https.proxy=http://127.0.0.1:7890 push origin main`。
- 架构与工具接入方式见 `docs/架构设计.md`、`docs/工具接入指南.md`，改结构前先读。
- 数据文件位于程序目录的 `data\urbsafe.db`（便携版，跟着 exe 走），调试前先备份整个 `data\`。

---

## 七、导出产物不可变（硬约束）

用户 2026-12-12 明确定调：**任何迭代优化都不得改变最终导出的文件产物**。这条优先级高于"顺手改进排版"。

**受保护清单（版式 / 字段 / 内容结构 / 笔数一律不许动）**

| 产物 | 生成代码 | 落盘目录 |
|---|---|---|
| 安全检查记录表（word / pdf） | `inspectdoc.rs` / `inspectpdf.rs` | `data\exports\检查记录\` |
| 隐患整改通知书（word / pdf） | `inspectdoc.rs` / `inspectpdf.rs` | `data\exports\检查记录\` |
| 整改回复单（word / pdf） | `inspectdoc.rs` / `inspectpdf.rs` | `data\exports\检查记录\` |
| 安全违约处罚单（word / pdf） | `penaltydoc.rs` / `penaltypdf.rs` | `data\exports\违约处罚单\` |
| 隐患台账 CSV | `ledger.rs` 的 `csv_cell` / 导出命令 | `data\exports\隐患台账\` |

**落笔规则**

1. 新增数据只能加**旁路**结构（新表、新列、新命令、界面新控件），不得把新字段塞进已有导出模板的表格/段落里。例：v15 给 `inspection_hazard` 加 `penalty_id` 可以，但记录表正文不许出现"处罚状态"一列。
2. 导出侧一律走**显式列名**（不用 `SELECT *`），加列不影响原有 23 列读数与排版。
3. 台账 CSV 的列数、列序、表头文案锁死在 11 列（序 / 检查日期·编号 / 受检单位 / 部位 / 隐患情况 / 整改期限 / 罚款 / 状态 / 复核日期 / 复核说明 / 处置措施口径），要加信息就另起一张表或另存一份文件。
4. 改完导出相关代码，必须做**基线比对**再交付：先用改前版本导出全部文书留基线，改后重导，`.docx` 比 SHA256（要求完全相同），`.pdf` 抹掉 `/CreationDate`、`/ModDate`、`/ID` 后逐字节比较。
5. 单测里被 `#[ignore]` 的导出样例（`penaltydoc`/`penaltypdf`/`inspectdoc` 的 `sample()`）只用来编译校验，**不要拿它当版式验收**。
6. **电子签名贴图是唯一允许的"按人产生差异"**：签字位（通知书签发人 / 整改责任人，回复单督办人 / 项目经理，处罚单项目经理 / 检查人员，日志与检查记录同套口径）只在「该签字人姓名在 `signature` 表里有图」时把名字或下划线换成签名图，其余情况输出必须与旧版逐字节一致。签名图尺寸受所在行行高约束（处罚单 `SIG_BOX = 720000×300000` EMU，即 20×8.3mm，行高 567 twips≈10mm），**不许为了放大签名去改行高或模板**。签名只能从「基础数据 · 人员台账」定义（唯一入口，在「编辑人员」弹窗里上传），其他页面只调用不提供上传。
7. **签字位贴不贴由单据上的 `sig_off` 决定**（schema v17）：它是「不贴签名的字段 key」逗号分隔串，空串 = 全贴——老单据迁上来就是空串，所以重新导出与加开关之前逐字节一致；新单据默认把这些 key 全写上（先打名字），用户在字段名后点 ✍ 才切到贴签名。导出侧一律用 `models::sig_on(sig_off, key)` 判定，**验证人不是签字贴图位**，不给开关；关掉时不能先贴再撤回（会在包里残留无用签名图与 rels）。
---

## 八、插件基座（`plugins\`，第三十轮起）

内置工具仍然要重编 exe；**新工具优先做成插件**——程序目录 `plugins\<id>\` 放一个文件夹，重开软件就在导航出现，
与内置工具同在导航里分组、切换、显示，外壳零改动。

**第一条规矩：不到万不得已不动宿主（2026-12-27 用户定调）。** 新插件默认「零 Rust 改动」，
先按「只用 `plugin_kv` → 复用已有命令 → 才新增命令」的顺序找办法（教科书样板是零 api 的 `plugins\risk-lite\`）。
只有「插件物理上做不到」的能力（读写程序目录文件、开外部程序、原生打印）才动 `src-tauri`，且必须：
只加不改旧命令签名、`plugin.json` 的 `allow` 登记、插件里 `typeof api.x !== 'function'` 降级提示（缺命令给「请更新 UrbanSafe」而不是白屏）、
同步 `docs\插件开发指南.md` 第十节命令表。理由：宿主一改，所有用户的 exe 都得跟着换，插件与宿主版本就被焊在一起。
细节见 `docs\插件开发指南.md` 第零节。

- 形态：`plugin.json` + 普通 `<script>` 的 `main.js`（+ 可选 `style.css`），入口调一次
  `UrbanSafePlugins.register({ id, render(el, ctx) })`；宿主给 DOM 容器与 `ctx`，插件自己画。
  **不要**引入 ESM `import()`、不要要求插件配打包步骤。完整规约见 `docs\插件开发指南.md`。
- 数据：插件只有 `plugin_kv`（schema v18）一张键值表，键 ≤120 字、值 ≤256 KB。
  **禁止**插件建表、改业务表、改任何导出产物、接管导航/标题栏/主题、往共享 `data\` 目录写文件——
  这些是导出产物锁死（第七节）的延伸，破坏它等于让基线比对失效。
- 错误隔离：清单不合规 / 入口 404 / 8 秒内没注册 → 该插件页画成错误卡片，顶部提示条列出原因，
  不影响启动与其他工具。新增插件后**不需要**改 `src\tools\registry.tsx`，也不需要过 R7。
- **数据按工程分键**：凡是「换个项目就说不通」的数据（台账行、完成状态、封面要素、流水号）一律存
  `键/<ctx.project.id>`，`pid` 在 `render(el, ctx)` 里取，别写文件顶层；跨项目通用（目录、规程正文、
  表格列设置、上次浏览位置）才可以共用一个键。老键迁移必须**搬完就 `ctx.data.delete(旧键)`**——
  留着旧键，切到第二个工程会再搬一次，等于把 A 项目的数据复制进 B 项目（2026-12-20 实测踩到）。
  迁移若有「猜归属」，要一次性提示「原有 N 项已归入当前工程××」，N=0 时不提示。
- 示例即模板：`plugins\risk-lite\`（风险辨识）。要新建插件就复制这个文件夹、改 `id` 与三处文案。
- 打包：`scripts\make-portable.ps1` 会把仓库根的 `plugins\` 整个带进便携版；停用插件给文件夹名加 `_` 前缀。


