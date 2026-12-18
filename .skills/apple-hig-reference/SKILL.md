---
name: apple-hig-reference
description: 苹果 Human Interface Guidelines（HIG）条文级参考库，共 14 个分册、170 个文件，覆盖基础规范（颜色/深色模式/字体/图标/材质/动效/无障碍/隐私）、组件（控件、弹窗、布局、菜单、搜索、状态、系统能力、内容展示）、交互输入、设计模式、各平台（iOS/iPadOS/macOS/watchOS/tvOS/visionOS/games）与技术（Apple Pay、Widgets、Live Activities、生成式 AI 等）。当需要核对某条 HIG 规则原文、给出规范出处、评审/审计现有界面是否符合苹果规范，或要求"严格引用苹果官方标准、不许猜"时使用本技能。仅做界面设计与规范核对，不做营销海报或图片生成。
---

# Apple HIG 参考库（条文级）

本技能是一套结构化的苹果 HIG 条文库，用于**查询规范原文、给出出处、做合规审计**。它的定位是"查得到的标准"，与 `apple-hig-designer`（负责直接产出苹果风界面代码）配合使用：先用本库确认规则，再用设计技能落地。

## 使用方式

1. **先定位分册**，按下表找到对应目录，再读该目录下的 `README.md`（即该分册的主索引，含参考文件索引与要点）。
2. **再读具体条文**：每个分册的 `references/` 下按主题拆分，例如 `references/color.md`、`references/typography.md`、`references/tab-bars.md`。
3. **回答时给出来源**：写明分册 + 主题文件名 + 平台（如 `hig-foundations / color`），不做无出处的推断。库内未覆盖的内容直接说明未收录，并指向官方 <https://developer.apple.com/design/human-interface-guidelines>。
4. **不要一次性全读**：先按需命中 1–3 个文件，避免把上下文塞满。

## 分册索引

| 分册目录 | 覆盖内容 | 典型问题 |
|---|---|---|
| `references/hig-foundations` | 颜色、深色模式、字体与 Dynamic Type、SF Symbols、图标、App 图标、布局与安全区、材质、动效、无障碍、隐私、RTL、包容性、品牌、图片、界面文案 | "系统色值是多少""深色模式怎么处理""44pt 触摸区出处" |
| `references/hig-components-controls` | 按钮类以外的控件：滑块、开关、步进器、分段控件、选择器、文本框、虚拟键盘等 | "分段控件该怎么用""输入框规范" |
| `references/hig-components-menus` | 菜单栏、工具栏、上下文菜单、下拉/弹出按钮、Dock 菜单、编辑菜单 | "macOS 工具栏最多几个分组" |
| `references/hig-components-layout` | 窗口、面板、侧边栏、分栏、标签页、列表与表格、滚动视图、大纲视图 | "侧边栏宽度""列表行高" |
| `references/hig-components-dialogs` | 弹窗（Alert）、操作表、Sheet、Popover、密码/数字键盘 | "Alert 最多几个按钮""Sheet 的分档高度" |
| `references/hig-components-search` | 搜索框、分页控件、路径控件 | "搜索框放置位置" |
| `references/hig-components-status` | 进度指示器、状态栏、活动圆环 | "加载状态怎么表达" |
| `references/hig-components-system` | 小组件、实时活动、通知、App Clips、快捷指令、表盘、顶架 | "Widgets 尺寸族""Live Activities 规则" |
| `references/hig-components-content` | 图表、集合视图、图片视图、网页视图、色板、锁屏组合 | "图表配色规范" |
| `references/hig-inputs` | 手势、键盘、指针设备、焦点与选择、Apple Pencil、数码表冠、遥控器、游戏手柄、空间交互 | "触控板手势""键盘快捷键约定" |
| `references/hig-patterns` | 启动、加载、模态、引导、设置、搜索、拖放、撤销重做、反馈、通知管理、账户、文件管理、数据录入、协作分享、播放音视频 | "引导页要几屏""设置页结构" |
| `references/hig-platforms` | iOS、iPadOS、macOS、watchOS、tvOS、visionOS、游戏 | "macOS 与 iOS 导航差异" |
| `references/hig-technologies` | Apple Pay、Sign in with Apple、iCloud、HealthKit、HomeKit、CarPlay、Siri、机器学习、生成式 AI、NFC、Wallet 等 | "接入 Apple 登录的界面要求" |
| `references/hig-project-context` | 项目设计上下文的记录与复用模板 | 需要先沉淀项目设计约束时 |

## 审计模式

用户要求"看看我的界面符不符合苹果规范"时：

1. 明确平台（iOS / macOS / visionOS / Web 仿苹果风）与现状（设计稿、截图或代码）。
2. 按 `hig-foundations` 的四类硬指标逐项核对：对比度（正文 ≥ 4.5:1、大字 ≥ 3:1）、触摸区（iOS ≥ 44×44pt、visionOS ≥ 60pt）、字号与 Dynamic Type、语义色与深色模式、Reduced Motion 兜底。
3. 再看分册里的组件与模式是否用错（例如 iOS 上用抽屉导航、Tab Bar 只用图标不配文字）。
4. 输出"问题—依据条文—修改建议"三段式清单，按严重程度排序，不堆砌无关条目。

## 来源与许可

内容来自开源项目 `raintree-technology/apple-hig-skills`（MIT，HIG 内容版权归 Apple Inc.），快照版本见各分册 `README.md` 的 metadata。规范随系统版本演进，涉及具体数值的结论以官方 HIG 现行页面为准。