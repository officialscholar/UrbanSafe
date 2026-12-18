use serde::{Deserialize, Serialize};

/// 工程 — 数据底座的第一层，所有工具共享
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Project {
    pub id: String,
    pub name: String,
    pub code: String,
    pub category: String,
    pub address: String,
    pub owner_org: String,
    pub contractor_org: String,
    pub supervisor_org: String,
    pub start_date: String,
    pub end_date: String,
    pub status: String,
    /// 建筑面积（㎡），可带两位小数
    pub build_area: f64,
    /// 工程造价（万元），可带两位小数
    pub invest_wan: f64,
    /// 施工许可证号
    pub permit_no: String,
    /// 是否已归档（归档后不出现在默认切换列表，数据保留）
    pub archived: bool,
    /// 建设 / 施工 / 监理三家单位引用的参建单位 id（空串表示当年是手填的旧值）
    #[serde(default)]
    pub owner_org_id: String,
    #[serde(default)]
    pub contractor_org_id: String,
    #[serde(default)]
    pub supervisor_org_id: String,
    /// 勘察单位（五方责任主体之一，v27）
    #[serde(default)]
    pub survey_org: String,
    /// 设计单位
    #[serde(default)]
    pub design_org: String,
    /// 单体数量（栋）
    #[serde(default)]
    pub unit_count: i64,
    /// 结构形式，逗号分隔（可多选 + 自定义）
    #[serde(default)]
    pub structure_types: String,
    /// 占地面积（㎡），可带两位小数
    #[serde(default)]
    pub site_area: f64,
    /// 安全文明施工费（元），可带两位小数
    #[serde(default)]
    pub safety_cost: f64,
    /// 承包范围
    #[serde(default)]
    pub contract_scope: String,
    /// 地上层数
    #[serde(default)]
    pub floors_above: i64,
    /// 地下层数
    #[serde(default)]
    pub floors_below: i64,
}

/// 工具清单 — 后端声明有哪些工具，前端决定怎么渲染
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ToolManifest {
    pub id: String,
    pub name: String,
    pub group: String,
    pub icon: String,
    pub description: String,
    pub version: String,
    /// ready | planned
    pub status: String,
}

/// 安全日志里的一条「需限期整改的安全隐患」
#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SafetyLogItem {
    /// 序号，导出时按 1..n 重排
    #[serde(default)]
    pub no: i64,
    /// 部位
    #[serde(default)]
    pub location: String,
    /// 安全隐患
    #[serde(default)]
    pub hazard: String,
    /// 处置措施
    #[serde(default)]
    pub measure: String,
    /// 整改期限
    #[serde(default)]
    pub deadline: String,
    /// 整改责任人
    #[serde(default)]
    pub owner: String,
    /// 复核整改情况 / 复核日期
    #[serde(default)]
    pub review: String,
}

/// 安全日志 — 一天一条，字段与《专职安全生产管理人员安全日志》纸质表一一对应
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SafetyLog {
    pub id: String,
    pub project_id: String,
    /// YYYY-MM-DD
    pub log_date: String,
    pub weather: String,
    /// 当日施工主要部位、施工内容和作业人数
    pub work_content: String,
    /// 当日主要安全生产风险
    pub main_risk: String,
    /// 当日安全活动情况
    pub activity: String,
    /// 施工现场安全生产检查情况
    pub check_site: String,
    /// 危险性较大工程安全专项施工方案实施情况
    pub check_major: String,
    /// 机械设备、临时施工用电、消防安全检查情况
    pub check_machine: String,
    /// 现场作业人员违规违章行为纠正或查处情况
    pub check_violation: String,
    /// 重大事故隐患排查治理情况
    pub check_hazard: String,
    /// 专职安全员签名
    pub signer: String,
    /// 这一栏贴签名图还是打名字：逗号分隔的「不贴」字段 key，空串表示全贴
    #[serde(default)]
    pub sig_off: String,
    pub items: Vec<SafetyLogItem>,
    pub created_at: String,
    pub updated_at: String,
}

/// 新增 / 编辑入参：同工程同一天只留一条（有 id 按 id 更新，否则按日期 upsert）
#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SafetyLogInput {
    pub id: Option<String>,
    pub project_id: String,
    pub log_date: String,
    #[serde(default)]
    pub weather: String,
    #[serde(default)]
    pub work_content: String,
    #[serde(default)]
    pub main_risk: String,
    #[serde(default)]
    pub activity: String,
    #[serde(default)]
    pub check_site: String,
    #[serde(default)]
    pub check_major: String,
    #[serde(default)]
    pub check_machine: String,
    #[serde(default)]
    pub check_violation: String,
    #[serde(default)]
    pub check_hazard: String,
    #[serde(default)]
    pub signer: String,
    #[serde(default)]
    pub sig_off: String,
    #[serde(default)]
    pub items: Vec<SafetyLogItem>,
}

/// 总览用的一行日志摘要
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SafetyLogBrief {
    pub id: String,
    pub log_date: String,
    pub weather: String,
    pub item_count: i64,
    pub signer: String,
    /// 9 段正文里填了几段（0-8），用于提醒「只填了一半」
    pub filled_sections: i64,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DashboardStats {
    /// 累计日志天数
    pub total_logs: i64,
    /// 本月已填天数
    pub month_logs: i64,
    /// 本月应填天数（截至今天，按月计）
    pub month_days: i64,
    /// 本月隐患条目数
    pub month_items: i64,
    /// 仍未复核的条目数
    pub pending_items: i64,
    /// 台账隐患总数（检查记录 + 日志立账，与隐患台账页同口径）
    #[serde(default)]
    pub hazards_total: i64,
    /// 台账里还没整改的条数
    #[serde(default)]
    pub hazards_pending: i64,
    /// 已过整改期限仍未复核的条数
    #[serde(default)]
    pub hazards_overdue: i64,
    /// 已复核条数
    #[serde(default)]
    pub hazards_done: i64,
    /// 本月罚款合计（元）
    #[serde(default)]
    pub month_fine: i64,
    /// 最近 5 天
    pub recent: Vec<SafetyLogBrief>,
}

/* ============================ 基础数据 ============================ */

/// 参建单位
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Org {
    pub id: String,
    pub project_id: String,
    pub name: String,
    pub kind: String,
    pub contact: String,
    pub phone: String,
    /// 资质等级/类别，如「建筑工程施工总承包壹级」
    pub qualification: String,
    /// 安全生产许可证号
    pub license_no: String,
    /// 安许证有效期（YYYY-MM-DD）
    pub license_expire: String,
    /// 业务范围：这个单位在本项目上具体供什么货 / 干什么活
    pub business_scope: String,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct OrgInput {
    pub id: Option<String>,
    pub project_id: String,
    pub name: String,
    #[serde(default)]
    pub kind: String,
    #[serde(default)]
    pub contact: String,
    #[serde(default)]
    pub phone: String,
    #[serde(default)]
    pub qualification: String,
    #[serde(default)]
    pub license_no: String,
    #[serde(default)]
    pub license_expire: String,
    #[serde(default)]
    pub business_scope: String,
}

/// 人员
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Person {
    pub id: String,
    pub project_id: String,
    pub org_id: Option<String>,
    pub name: String,
    pub role: String,
    pub phone: String,
    /// 身份证号码（15/18 位，实名制登记用）
    pub id_card_no: String,
    /// 身份证地址
    pub id_address: String,
    /// 年龄（0 表示未登记）
    pub age: i64,
    /// 民族
    pub ethnicity: String,
    /// 证书类型：主要负责人 A 证 / 项目负责人 B 证 / 专职安全员 C 证 / 特种作业操作证
    pub cert_type: String,
    pub cert_no: String,
    pub cert_expire: String,
    /// 工种/专业
    pub trade: String,
    /// 进场日期
    pub entry_date: String,
    /// 在场 / 退场
    pub status: String,
    /// 归口部门（机构图的部门名，空 = 按岗位归口推断）——兼容旧数据，
    /// 新写入一律写 `dept_id`
    pub dept: String,
    /// 归口部门的 id（org_dept.id），空 = 按岗位归属推断
    pub dept_id: String,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PersonInput {
    pub id: Option<String>,
    pub project_id: String,
    pub org_id: Option<String>,
    pub name: String,
    #[serde(default)]
    pub role: String,
    #[serde(default)]
    pub phone: String,
    #[serde(default)]
    pub id_card_no: String,
    #[serde(default)]
    pub id_address: String,
    #[serde(default)]
    pub age: i64,
    #[serde(default)]
    pub ethnicity: String,
    #[serde(default)]
    pub cert_type: String,
    #[serde(default)]
    pub cert_no: String,
    #[serde(default)]
    pub cert_expire: String,
    #[serde(default)]
    pub trade: String,
    #[serde(default)]
    pub entry_date: String,
    #[serde(default)]
    pub status: String,
    #[serde(default)]
    pub dept: String,
    #[serde(default)]
    pub dept_id: String,
}

/// 作业班组 — 现场实际干活的队伍，安全日志的作业人数、班前教育、交底都落到班组
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Crew {
    pub id: String,
    pub project_id: String,
    /// 班组名称，如「木工一班」「钢筋班」
    pub name: String,
    /// 班组类别/工种：木工、钢筋工、混凝土工、架子工、电工…
    pub trade: String,
    /// 所属单位（劳务/专业分包），可为空
    pub org_id: Option<String>,
    /// 班组负责人
    pub leader: String,
    /// 负责人电话
    pub phone: String,
    /// 当前总人数（在场）
    pub headcount: i64,
    /// 进场日期（YYYY-MM-DD）
    pub entry_date: String,
    /// 在场 / 退场
    pub status: String,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CrewInput {
    pub id: Option<String>,
    pub project_id: String,
    pub name: String,
    #[serde(default)]
    pub trade: String,
    pub org_id: Option<String>,
    #[serde(default)]
    pub leader: String,
    #[serde(default)]
    pub phone: String,
    #[serde(default)]
    pub headcount: i64,
    #[serde(default)]
    pub entry_date: String,
    #[serde(default)]
    pub status: String,
}

/// 电子签名：一个工程下每位专职安全员一张，按姓名与安全日志的 signer 对应
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Signature {
    pub id: String,
    pub project_id: String,
    /// 签名人姓名
    pub name: String,
    /// PNG data URL（前端已去底色、压到 500px 内）
    pub image: String,
    pub updated_at: String,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SignatureInput {
    pub project_id: String,
    pub name: String,
    pub image: String,
}

/* ============================ 安全违约处罚单 ============================ */

/// 安全违约处罚单 — 与《中国五冶 项目管理表格 · 安全违约处罚单》一栏对应
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Penalty {
    pub id: String,
    pub project_id: String,
    /// 表格编号 WY-AQ-20261210-01
    pub serial: String,
    /// 违约日期 YYYY-MM-DD
    pub occur_date: String,
    /// 违约时间 HH:MM
    pub occur_time: String,
    /// 项目名称（单据快照）
    pub project_name: String,
    /// 责任单位（班组 / 分包）
    pub unit: String,
    /// 项目经理
    pub manager: String,
    /// 检查人员
    pub inspector: String,
    /// 「不贴签名」的签字位 key（manager / inspector），空串 = 全贴
    #[serde(default)]
    pub sig_off: String,
    /// 罚款金额（元）
    pub amount: i64,
    /// 罚款事由，导出时按 1、2、3 自动编号
    pub reasons: Vec<String>,
    /// 现场照片 data URL（最多 2 张）
    pub photos: Vec<String>,
    pub account_name: String,
    pub account_no: String,
    pub account_bank: String,
    /// 这张单子对应的隐患 id（台账里点「开罚单」带过来，保存后回写台账）
    #[serde(default)]
    pub hazard_ids: Vec<String>,
    pub created_at: String,
    pub updated_at: String,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PenaltyInput {
    /// 为空表示新开一张（编号按当天自动生成，可覆盖）
    pub id: Option<String>,
    pub project_id: String,
    #[serde(default)]
    pub serial: String,
    pub occur_date: String,
    #[serde(default)]
    pub occur_time: String,
    #[serde(default)]
    pub project_name: String,
    #[serde(default)]
    pub unit: String,
    #[serde(default)]
    pub manager: String,
    #[serde(default)]
    pub inspector: String,
    #[serde(default)]
    pub sig_off: String,
    #[serde(default)]
    pub amount: i64,
    #[serde(default)]
    pub reasons: Vec<String>,
    #[serde(default)]
    pub photos: Vec<String>,
    #[serde(default)]
    pub account_name: String,
    #[serde(default)]
    pub account_no: String,
    #[serde(default)]
    pub account_bank: String,
    #[serde(default)]
    pub hazard_ids: Vec<String>,
}

/// 收款账户预设：开单时点一下带入，避免每次敲账号
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PenaltyAccount {
    pub id: String,
    pub project_id: String,
    pub account_name: String,
    pub account_no: String,
    pub bank: String,
    pub sort: i64,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PenaltyAccountInput {
    pub id: Option<String>,
    pub project_id: String,
    #[serde(default)]
    pub account_name: String,
    #[serde(default)]
    pub account_no: String,
    #[serde(default)]
    pub bank: String,
    #[serde(default)]
    pub sort: i64,
    /// 设为默认（排到第一位）
    #[serde(default)]
    pub make_default: bool,
}

/// 处罚单工具配置（按工程）：企业 Logo + 抬头文字
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PenaltyConfig {
    pub project_id: String,
    /// PNG data URL，空 = 用内置默认 Logo
    pub logo: String,
    /// 表格抬头，默认「中国五冶  项目管理表格」
    pub header: String,
}

/// 处罚单「责任单位」候选：单位（分包/劳务/专业承包/租赁/供应/维保）与班组混排，
/// 班组带负责人，选中后直接带出责任人，省得再翻班组台账。
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UnitOption {
    pub name: String,
    /// 单位类型（施工/分包/…）或「班组」
    pub kind: String,
    pub leader: String,
    pub phone: String,
}

/// 处罚单工具打开时一次取全：基础信息默认值 + 账户预设 + 配置
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PenaltyBootstrap {
    pub config: PenaltyConfig,
    /// 内置的公司标准 Logo（PNG data URL），界面上「没自定义」时就直接显示它
    pub default_logo: String,
    pub accounts: Vec<PenaltyAccount>,
    /// 默认责任单位候选（班组名）
    pub units: Vec<String>,
    /// 责任单位候选明细：单位 + 班组，带负责人
    #[serde(default)]
    pub unit_details: Vec<UnitOption>,
    /// 项目经理默认值
    pub manager: String,
    /// 检查人员默认值（安全经理优先）
    pub inspector: String,
    /// 当天可用的下一号
    pub next_serial: String,
    pub penalties: Vec<Penalty>,
}

/// 一条隐患明细：通知书按序号逐条列，回复单按同一条目配整改前/后照片
#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct InspectionHazard {
    pub id: String,
    pub inspection_id: String,
    /// 序号，从 0 开始，导出时 +1
    pub sort: i64,
    /// 部位
    pub location: String,
    /// 隐患情况
    pub detail: String,
    /// 整改前照片（data URL）
    pub before_photo: String,
    /// 整改后照片（data URL）
    pub after_photo: String,
}

/// 一次安全检查的全部内容
#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct Inspection {
    pub id: String,
    pub project_id: String,
    pub serial: String,
    pub check_date: String,
    pub check_time: String,
    /// 检查类型：日常 / 定期 / 经常性 / 专项 / 季节性 / 阶段性
    pub check_types: Vec<String>,
    /// 检查内容勾选项
    pub contents: Vec<String>,
    /// 检查内容「其他」自填
    pub content_other: String,
    /// 单位名称（受检单位）
    pub org_name: String,
    pub project_name: String,
    /// 参加检查人员
    pub persons: Vec<String>,
    /// 检查记录，一行一条
    pub record_text: String,
    /// 处理意见
    pub opinion: String,
    /// 隐患整改情况
    pub rectify: String,
    /// 检查过程照片，最多 2 张
    pub photos: Vec<String>,
    pub resp_unit: String,
    pub issue_dept: String,
    pub issuer: String,
    pub rectify_days: i64,
    pub fine_per_item: i64,
    pub verifier: String,
    pub rectifier: String,
    pub supervisor: String,
    pub manager: String,
    /// 「不贴签名」的签字位 key（issuer / rectifier / supervisor / manager），空串 = 全贴
    #[serde(default)]
    pub sig_off: String,
    pub hazards: Vec<InspectionHazard>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct InspectionInput {
    pub id: Option<String>,
    pub project_id: String,
    #[serde(default)]
    pub serial: String,
    pub check_date: String,
    #[serde(default)]
    pub check_time: String,
    #[serde(default)]
    pub check_types: Vec<String>,
    #[serde(default)]
    pub contents: Vec<String>,
    #[serde(default)]
    pub content_other: String,
    #[serde(default)]
    pub org_name: String,
    #[serde(default)]
    pub project_name: String,
    #[serde(default)]
    pub persons: Vec<String>,
    #[serde(default)]
    pub record_text: String,
    #[serde(default)]
    pub opinion: String,
    #[serde(default)]
    pub rectify: String,
    #[serde(default)]
    pub photos: Vec<String>,
    #[serde(default)]
    pub resp_unit: String,
    #[serde(default)]
    pub issue_dept: String,
    #[serde(default)]
    pub issuer: String,
    #[serde(default = "default_rectify_days")]
    pub rectify_days: i64,
    #[serde(default = "default_fine")]
    pub fine_per_item: i64,
    #[serde(default)]
    pub verifier: String,
    #[serde(default)]
    pub rectifier: String,
    #[serde(default)]
    pub supervisor: String,
    #[serde(default)]
    pub manager: String,
    #[serde(default)]
    pub sig_off: String,
    #[serde(default)]
    pub hazards: Vec<InspectionHazardInput>,
}

/// 隐患明细入参：id 留空表示新的一条
#[derive(Debug, Clone, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct InspectionHazardInput {
    #[serde(default)]
    pub id: Option<String>,
    #[serde(default)]
    pub location: String,
    #[serde(default)]
    pub detail: String,
    #[serde(default)]
    pub before_photo: String,
    #[serde(default)]
    pub after_photo: String,
}

/// 隐患台账的一行：隐患明细 + 所属那次检查的要素，供「隐患台账」页直接用
#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct HazardLedgerRow {
    /// 隐患明细 id（改状态用它定位）
    pub id: String,
    pub inspection_id: String,
    /// 检查编号 JC-AQ-YYYYMMDD-NN
    pub serial: String,
    pub check_date: String,
    pub check_types: Vec<String>,
    /// 受检单位：优先取通知书抬头，没填就退回单位名称
    pub unit: String,
    pub location: String,
    pub detail: String,
    /// 整改期限 = 检查日期 + 整改天数
    pub deadline: String,
    pub rectify_days: i64,
    /// 每条罚款（元）
    pub fine_per_item: i64,
    /// '' / 未整改 / 已整改 / 已复核
    pub status: String,
    pub review_date: String,
    pub review_note: String,
    pub has_before: bool,
    pub has_after: bool,
    /// 来源：inspection（检查记录）/ log（安全日志立账）
    #[serde(default)]
    pub source: String,
    /// 整改责任人（日志立账的行才有；检查记录的责任人在通知书要素里）
    #[serde(default)]
    pub owner: String,
    /// 处置措施（同上，日志立账的行才有）
    #[serde(default)]
    pub measure: String,
    /// 已关联的处罚单 id，空表示还没开单
    #[serde(default)]
    pub penalty_id: String,
    /// 来源日志 id（source = log 时有值），点回日志用
    #[serde(default)]
    pub log_id: String,
}

/// 把一条日志隐患立进台账：按日志 id + 条目序号定位
#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LogHazardPromoteInput {
    pub log_id: String,
    pub item_index: i64,
}

/// 台账上改一条隐患的整改状态
#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct HazardReviewInput {
    pub id: String,
    #[serde(default)]
    pub status: String,
    #[serde(default)]
    pub review_date: String,
    #[serde(default)]
    pub review_note: String,
}

fn default_rectify_days() -> i64 {
    2
}

fn default_fine() -> i64 {
    500
}

/// 检查记录工具的初始数据
#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct InspectionBootstrap {
    /// 工程名称
    pub project_name: String,
    /// 单位名称默认值（施工总包）
    pub org_name: String,
    /// 受检单位候选（分包/劳务单位名称）
    pub org_options: Vec<String>,
    /// 参加检查人员候选（在册管理人员）
    pub person_options: Vec<String>,
    /// 默认项目经理
    pub manager: String,
    /// 默认检查人（安全经理）
    pub inspector: String,
    /// 默认签发部门
    pub issue_dept: String,
    /// 部位候选（基础数据的部位树）
    pub locations: Vec<String>,
    /// 今天的下一号
    pub next_serial: String,
    pub inspections: Vec<Inspection>,
}

/// 部位（树形：单体 → 楼层 → 部位/区域）
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Location {
    pub id: String,
    pub project_id: String,
    pub parent_id: Option<String>,
    pub name: String,
    pub kind: String,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LocationInput {
    pub id: Option<String>,
    pub project_id: String,
    pub parent_id: Option<String>,
    pub name: String,
    #[serde(default)]
    pub kind: String,
}

/// 工程编辑入参：id 为空表示新建工程
#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ProjectInput {
    pub id: Option<String>,
    pub name: String,
    pub code: String,
    #[serde(default)]
    pub category: String,
    #[serde(default)]
    pub address: String,
    #[serde(default)]
    pub owner_org: String,
    #[serde(default)]
    pub contractor_org: String,
    #[serde(default)]
    pub supervisor_org: String,
    #[serde(default)]
    pub owner_org_id: String,
    #[serde(default)]
    pub contractor_org_id: String,
    #[serde(default)]
    pub supervisor_org_id: String,
    #[serde(default)]
    pub start_date: String,
    #[serde(default)]
    pub end_date: String,
    #[serde(default)]
    pub status: String,
    #[serde(default)]
    pub build_area: f64,
    #[serde(default)]
    pub invest_wan: f64,
    #[serde(default)]
    pub permit_no: String,
    /// 五方责任主体：勘察 / 设计（建设 / 施工 / 监理在上面）
    #[serde(default)]
    pub survey_org: String,
    #[serde(default)]
    pub design_org: String,
    /// 单体数量（栋）
    #[serde(default)]
    pub unit_count: i64,
    /// 结构形式，逗号分隔
    #[serde(default)]
    pub structure_types: String,
    /// 占地面积（㎡），可带两位小数
    #[serde(default)]
    pub site_area: f64,
    /// 安全文明施工费（元），可带两位小数
    #[serde(default)]
    pub safety_cost: f64,
    /// 承包范围
    #[serde(default)]
    pub contract_scope: String,
    /// 地上 / 地下层数
    #[serde(default)]
    pub floors_above: i64,
    #[serde(default)]
    pub floors_below: i64,
}

/// 基础数据聚合，一次取全，减少 IPC 往返
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BasicData {
    pub project: Project,
    pub orgs: Vec<Org>,
    pub persons: Vec<Person>,
    pub crews: Vec<Crew>,
    pub locations: Vec<Location>,
}

/// 三个工具共用的默认值：谁来签、谁是经理、受检单位给哪些、部位路径有哪些。
/// 以前检查记录、处罚单、安全日志各算一套，默认值会指向不同的人，这里收口到一处。
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SeedDefaults {
    /// 项目经理（取人员台账岗位含「项目经理」的第一位）
    pub manager: String,
    /// 检查人 / 签发人（安全经理 → 专职安全员 → 第一位管理人员）
    pub inspector: String,
    /// 签发部门，默认「安全监督管理部」
    pub issue_dept: String,
    /// 施工总包（工程档案的施工单位；空则取类型为「施工」的第一家）
    pub contractor_org: String,
    /// 可受检单位：施工 / 分包 / 专业承包 / 租赁 / 供应 / 维保（不含建设、监理、设计、勘察、检测）
    pub org_options: Vec<String>,
    /// 参加检查人员候选：在场的管理人员
    pub person_options: Vec<String>,
    /// 部位树路径（单体/楼层/部位）
    pub locations: Vec<String>,
    /// 责任单位候选：单位 + 班组，带负责人
    pub unit_details: Vec<UnitOption>,
}

/// 一条工程下挂了多少数据——删除/归档前给用户看清楚的影响范围
#[derive(Debug, Clone, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ProjectUsage {
    pub orgs: i64,
    pub persons: i64,
    pub crews: i64,
    pub locations: i64,
    /// 安全日志天数
    pub logs: i64,
}
/* ============================ 签字位开关 ============================ */

/// 签字位要不要贴签名图。
///
/// 单据上 `sig_off` 存的是**不贴**的字段 key（逗号分隔）。空串表示全贴——老单据没有这一列，
/// 迁上来就是空串，导出结果和加开关之前完全一致；新单据由界面把所有签字位都写进去，
/// 也就是默认打名字，点一下 ✍ 才贴签名图。
pub fn sig_on(sig_off: &str, key: &str) -> bool {
    let want = key.trim();
    !sig_off
        .split(',')
        .any(|k| k.trim().eq_ignore_ascii_case(want))
}

#[cfg(test)]
mod sig_tests {
    use super::sig_on;

    #[test]
    fn empty_means_every_slot_signs() {
        // 老单据 / 全部打开：空串，导出与加开关之前一致
        assert!(sig_on("", "issuer"));
        assert!(sig_on("", "inspector"));
        assert!(sig_on(" , ", "signer"));
    }

    #[test]
    fn listed_key_falls_back_to_text() {
        assert!(!sig_on("issuer,manager", "issuer"));
        assert!(!sig_on("issuer,manager", " manager "));
        assert!(sig_on("issuer,manager", "supervisor"));
        // 大小写不敏感，前端拼串时不用担心写错大小写
        assert!(!sig_on("Issuer", "issuer"));
    }
}
