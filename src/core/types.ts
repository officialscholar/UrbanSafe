/** UrbanSafe 前端数据契约
 *  与 src-tauri/crates/urbsafe-core/src/models.rs 的 serde 结构一一对应，
 *  字段名统一 camelCase（Rust 侧用 #[serde(rename_all = "camelCase")]）。 */

export interface ToolManifest {
  id: string;
  name: string;
  group: string;
  icon: string;
  description: string;
  version: string;
  status: 'ready' | 'planned';
  /** true = 来自 plugins\ 目录的插件工具（界面据此决定渲染方式） */
  plugin?: boolean;
}

/* ============================ 插件 ============================ */

/** plugins\<id>\plugin.json 的内容，字段口径见 docs\插件开发指南.md */
export interface PluginManifest {
  id: string;
  name: string;
  group: string;
  icon: string;
  description: string;
  version: string;
  /** 入口脚本（相对插件目录） */
  entry: string;
  /** 可选样式表（相对插件目录） */
  style: string;
  order: number;
  /** 插件要求的宿主 API 版本 */
  api: number;
  /** 允许调用的 `ctx.api.xxx` 方法名白名单；空表 = 不给任何 api 方法 */
  allow: string[];
}

/** 扫描时被跳过的插件目录（清单不合规、入口缺失之类） */
export interface PluginProblem {
  dir: string;
  message: string;
}

export interface PluginListResult {
  plugins: PluginManifest[];
  problems: PluginProblem[];
}

/** 插件键值存储的一行 */
export interface PluginEntry {
  key: string;
  value: string;
  updatedAt: string;
}

/* ---------- 知识库（程序目录 knowledge\ 下的 markdown，只读） ---------- */

export interface KbDoc {
  /** 相对 knowledge 的路径，稳定标识 */
  id: string;
  name: string;
  rel: string;
  /** 所在子目录，根目录为 "" */
  folder: string;
  size: number;
  /** 修改时间（毫秒） */
  mtime: number;
  text: string;
}

export interface KbProblem {
  file: string;
  message: string;
}

export interface KbScanResult {
  /** 实际扫描的目录绝对路径 */
  dir: string;
  exists: boolean;
  docs: KbDoc[];
  /** 扫到的子目录相对路径（正斜杠），折叠分类直接拿它当分类名 */
  folders: string[];
  problems: KbProblem[];
}

/* ---------- 资料模板（程序目录 资料模板\ 下的文件，只列不预览） ---------- */

export interface TplFile {
  /** 相对 资料模板 的路径，稳定标识（正斜杠） */
  id: string;
  /** 完整文件名（带扩展名） */
  name: string;
  /** 去掉扩展名的主名，改名输入框用 */
  stem: string;
  /** 小写扩展名（不含点），无扩展名为空串 */
  ext: string;
  /** 所在子目录，根目录为 "" */
  folder: string;
  rel: string;
  size: number;
  /** 修改时间（毫秒） */
  mtime: number;
}

export interface TplProblem {
  file: string;
  message: string;
}

export interface TplScanResult {
  /** 实际扫描的目录绝对路径 */
  dir: string;
  exists: boolean;
  files: TplFile[];
  /** 子目录相对路径（正斜杠），空文件夹也列出来 */
  folders: string[];
  problems: TplProblem[];
}

export interface Project {
  id: string;
  name: string;
  code: string;
  category: string;
  address: string;
  ownerOrg: string;
  contractorOrg: string;
  supervisorOrg: string;
  /** 建设 / 施工 / 监理三家单位引用的参建单位 id（空串表示手填的旧值） */
  ownerOrgId?: string;
  contractorOrgId?: string;
  supervisorOrgId?: string;
  startDate: string;
  endDate: string;
  status: string;
  /** 建筑面积（㎡） */
  buildArea: number;
  /** 工程造价（万元） */
  investWan: number;
  /** 施工许可证号 */
  permitNo: string;
  /** 是否已归档：归档后数据保留，只是不出现在常用切换列表 */
  archived: boolean;
  /* v27：工程概况相关。五方责任主体另外两家（建设 / 施工 / 监理在上），
     以及单体数量、结构形式、占地面积、安全文明施工费、承包范围、地上地下层数 */
  surveyOrg?: string;
  designOrg?: string;
  /** 单体数量（栋） */
  unitCount?: number;
  /** 结构形式，逗号分隔（可多选 + 自定义） */
  structureTypes?: string;
  /** 占地面积（㎡） */
  siteArea?: number;
  /** 安全文明施工费（元） */
  safetyCost?: number;
  contractScope?: string;
  /** 地上层数 */
  floorsAbove?: number;
  /** 地下层数 */
  floorsBelow?: number;
}

/* ============================ 安全日志 ============================ */

/** 当日检查需限期整改的一条安全隐患（对应纸质表最后一栏的一行） */
export interface SafetyLogItem {
  no: number;
  /** 部位 */
  location: string;
  /** 安全隐患 */
  hazard: string;
  /** 处置措施 */
  measure: string;
  /** 整改期限 */
  deadline: string;
  /** 整改责任人 */
  owner: string;
  /** 复核整改情况 / 复核日期 */
  review: string;
}

export interface SafetyLog {
  id: string;
  projectId: string;
  /** YYYY-MM-DD */
  logDate: string;
  weather: string;
  /** 当日施工主要部位、施工内容和作业人数 */
  workContent: string;
  /** 当日主要安全生产风险 */
  mainRisk: string;
  /** 当日安全活动情况 */
  activity: string;
  checkSite: string;
  checkMajor: string;
  checkMachine: string;
  checkViolation: string;
  checkHazard: string;
  /** 专职安全员签名 */
  signer: string;
  /**
   * 签字位「用文字 / 贴签名」的开关：逗号分隔的「不贴签名」字段 key。
   * 空串 = 全部贴签名（老单据的行为），新单据默认把 signer 写进来，也就是默认打名字。
   */
  sigOff?: string;
  items: SafetyLogItem[];
  createdAt: string;
  updatedAt: string;
}

export type SafetyLogInput = Omit<SafetyLog, 'id' | 'createdAt' | 'updatedAt'> & { id?: string };

export interface SafetyLogBrief {
  id: string;
  logDate: string;
  weather: string;
  itemCount: number;
  signer: string;
  /** 9 段正文里填了几段 */
  filledSections: number;
}

export interface DashboardStats {
  /** 累计日志天数 */
  totalLogs: number;
  /** 本月已填天数 */
  monthLogs: number;
  /** 本月应填天数（截至今天） */
  monthDays: number;
  /** 本月隐患条目数 */
  monthItems: number;
  /** 仍未复核的条目数 */
  pendingItems: number;
  /** 隐患总数（台账口径：检查记录 + 日志立账） */
  hazardsTotal: number;
  /** 未闭环（未整改 / 已整改待复核） */
  hazardsPending: number;
  /** 已超整改期限 */
  hazardsOverdue: number;
  /** 已复核闭环 */
  hazardsDone: number;
  /** 本月罚款合计（元） */
  monthFine: number;
  recent: SafetyLogBrief[];
}

export interface Bootstrap {
  project: Project;
  tools: ToolManifest[];
  runtime: string;
  /** 启动自愈提示（库损坏后从备份恢复之类），没发生事就是 null */
  notice?: string | null;
}

/* ============================ 数据备份 ============================ */

export interface BackupEntry {
  name: string;
  bytes: number;
  /** 生成时间（毫秒时间戳） */
  createdMs: number;
  /** 来源：手动 / 每日自动 / 恢复前留底 / 迁移前留底 */
  kind: 'manual' | 'daily' | 'beforeRestore' | 'preMigrate';
}

export interface BackupInfo {
  dbPath: string;
  /** 备份目录：默认在「文档\UrbanSafe备份」，与程序文件夹、与库分开 */
  backupsDir: string;
  dbBytes: number;
  photoBytes: number;
  photoCount: number;
  /** 备份共享照片仓库 backups\_media 的占用，恢复备份时用它补回缺失照片 */
  mediaBytes: number;
  mediaCount: number;
  backups: BackupEntry[];
}

/* ============================ 基础数据 ============================ */

export interface Org {
  id: string;
  projectId: string;
  name: string;
  kind: string;
  contact: string;
  phone: string;
  /** 资质等级/类别 */
  qualification: string;
  /** 安全生产许可证号 */
  licenseNo: string;
  /** 安许证有效期 */
  licenseExpire: string;
  /** 业务范围：该单位在本项目承担/供应的具体内容 */
  businessScope: string;
}

export type OrgInput = Omit<Org, 'id'> & { id?: string };

export interface Person {
  id: string;
  projectId: string;
  orgId: string | null;
  name: string;
  role: string;
  phone: string;
  /** 身份证号码（15/18 位） */
  idCardNo: string;
  /** 身份证地址 */
  idAddress: string;
  /** 年龄，0 表示未登记 */
  age: number;
  /** 民族 */
  ethnicity: string;
  /** 证书类型：A/B/C 证、特种作业操作证 */
  certType: string;
  certNo: string;
  certExpire: string;
  /** 工种/专业 */
  trade: string;
  /** 进场日期 */
  entryDate: string;
  /** 在场 / 退场 */
  status: string;
  /** 归口部门（机构图部门框的名字，空 = 按岗位归口推断）——兼容旧数据 */
  dept: string;
  /** 归口部门 id（org_dept.id），空 = 按岗位归属推断 */
  deptId: string;
}

export type PersonInput = Omit<Person, 'id'> & { id?: string };

/** 作业班组：现场实际干活的队伍，安全日志的作业人数 / 班前教育 / 交底都落到班组 */
export interface Crew {
  id: string;
  projectId: string;
  /** 班组名称，如「木工一班」 */
  name: string;
  /** 班组类别/工种：木工、钢筋工、混凝土工、架子工、电工… */
  trade: string;
  /** 所属单位（劳务 / 专业分包），可为空 */
  orgId: string | null;
  /** 班组负责人 */
  leader: string;
  /** 负责人电话 */
  phone: string;
  /** 当前总人数（在场） */
  headcount: number;
  /** 进场日期 */
  entryDate: string;
  /** 在场 / 退场 */
  status: string;
}

export type CrewInput = Omit<Crew, 'id'> & { id?: string };

export interface Location {
  id: string;
  projectId: string;
  parentId: string | null;
  name: string;
  kind: string;
}

export type LocationInput = Omit<Location, 'id'> & { id?: string };

/** id 为空表示新建工程 */
/** 归档状态由 project_archive 单独管理，保存档案时不参与写入 */
export type ProjectInput = Omit<Project, 'id' | 'archived'> & { id?: string };

export interface BasicData {
  project: Project;
  orgs: Org[];
  persons: Person[];
  crews: Crew[];
  locations: Location[];
}

/** 电子签名：一个工程下每位专职安全员一张，按姓名与日志的 signer 对应 */
export interface Signature {
  id: string;
  projectId: string;
  /** 签名人姓名 */
  name: string;
  /** PNG data URL（已去底色、缩到 600px 内） */
  image: string;
  updatedAt: string;
}

export type SignatureInput = Pick<Signature, 'projectId' | 'name' | 'image'>;

/** 一条工程下挂了多数据，删除前的影响范围 */
export interface ProjectUsage {
  orgs: number;
  persons: number;
  crews: number;
  locations: number;
  /** 安全日志天数 */
  logs: number;
}

/** 基础数据导入结果：新增/更新/命中各多少，哪条有问题 */
export interface ImportReport {
  dryRun: boolean;
  projectsCreated: number;
  projectsUpdated: number;
  orgsCreated: number;
  orgsUpdated: number;
  personsCreated: number;
  personsUpdated: number;
  crewsCreated: number;
  crewsUpdated: number;
  locationsCreated: number;
  locationsMatched: number;
  errors: string[];
}
/* ============================ 安全违约处罚单 ============================ */

/** 一张违约处罚单：字段与 Word 表格一一对应，编号 WY-AQ-YYYYMMDD-NN */
export interface Penalty {
  id: string;
  projectId: string;
  serial: string;
  /** 违约日期 YYYY-MM-DD */
  occurDate: string;
  /** 违约时间 HH:MM */
  occurTime: string;
  /** 项目名称（开单时的快照，之后改工程名不影响已开的单） */
  projectName: string;
  /** 责任单位：班组 / 分包 */
  unit: string;
  manager: string;
  inspector: string;
  /** 签字位开关：逗号分隔的「不贴签名」key（manager / inspector），空串 = 全贴 */
  sigOff?: string;
  /** 罚款金额（元） */
  amount: number;
  /** 罚款事由，导出时按 1、2、3 自动编号 */
  reasons: string[];
  /** 现场照片 data URL，最多 2 张 */
  photos: string[];
  accountName: string;
  accountNo: string;
  accountBank: string;
  /** 这张单针对哪几条台账隐患（id 前缀 haz / lhz） */
  hazardIds: string[];
  createdAt: string;
  updatedAt: string;
}

/** id 为空表示新开一张；serial 留空按当天顺延生成 */
export type PenaltyInput = Omit<Penalty, 'id' | 'createdAt' | 'updatedAt'> & { id?: string };

/** 收款账户预设：一张单只填一个，开单时从这里选 */
export interface PenaltyAccount {
  id: string;
  projectId: string;
  accountName: string;
  accountNo: string;
  bank: string;
  sort: number;
}

export type PenaltyAccountInput = Omit<PenaltyAccount, 'id'> & {
  id?: string;
  /** 勾上就排到第一位，开单时默认选它 */
  makeDefault: boolean;
};

/** 抬头与 Logo（Logo 存 PNG data URL，留空则用内置的公司标准 Logo） */
export interface PenaltyConfig {
  projectId: string;
  logo: string;
  header: string;
}

/** 打开工具时一次取全 */
/** 责任单位候选明细：单位或班组，带负责人 */
export interface UnitOption {
  name: string;
  /** 单位类型（施工 / 分包 / …）或「班组」 */
  kind: string;
  leader: string;
  phone: string;
}

export interface PenaltyBootstrap {
  config: PenaltyConfig;
  /** 内置的公司标准 Logo（data URL），没自定义时界面直接显示它 */
  defaultLogo: string;
  accounts: PenaltyAccount[];
  /** 责任单位名，作为「责任单位」候选 */
  units: string[];
  /** 责任单位明细：单位 + 班组，带负责人，选中可带出责任人 */
  unitDetails: UnitOption[];
  /** 项目经理，来自人员台账 */
  manager: string;
  /** 检查人员（默认当前安全经理） */
  inspector: string;
  /** 今天这张单的下一个编号 */
  nextSerial: string;
  penalties: Penalty[];
}

/* ============================ 检查记录 ============================ */

/** 一条隐患：通知书按序号逐条列，回复单按同一条目配整改前/后照片 */
export interface InspectionHazard {
  id: string;
  inspectionId: string;
  /** 序号，从 0 开始，导出时 +1 */
  sort: number;
  /** 部位 */
  location: string;
  /** 隐患情况 */
  detail: string;
  /** 整改前照片 data URL */
  beforePhoto: string;
  /** 整改后照片 data URL */
  afterPhoto: string;
  /** 整改状态（v13）：空串视同未整改 */
  status?: HazardStatus | '';
  /** 复核日期 YYYY-MM-DD */
  reviewDate?: string;
  /** 复核说明 */
  reviewNote?: string;
}

/** 一次安全检查：三张表都从这一条记录生成 */
export interface Inspection {
  id: string;
  projectId: string;
  /** 编号 JC-AQ-YYYYMMDD-NN */
  serial: string;
  /** 检查日期 YYYY-MM-DD */
  checkDate: string;
  /** 检查时间 HH:MM */
  checkTime: string;
  /** 检查类型：日常 / 定期 / 经常性 / 专项 / 季节性 / 阶段性 */
  checkTypes: string[];
  /** 检查内容勾选项 */
  contents: string[];
  /** 检查内容「其他」自填 */
  contentOther: string;
  /** 单位名称（受检单位） */
  orgName: string;
  /** 工程名称（快照） */
  projectName: string;
  /** 参加检查人员 */
  persons: string[];
  /** 检查记录，一行一条，导出时自动编号 */
  recordText: string;
  /** 处理意见 */
  opinion: string;
  /** 隐患整改情况 */
  rectify: string;
  /** 检查过程照片 data URL，最多 2 张 */
  photos: string[];
  /** 受检单位（通知书抬头） */
  respUnit: string;
  issueDept: string;
  issuer: string;
  /** 整改期限（天） */
  rectifyDays: number;
  /** 每条罚款金额（元） */
  finePerItem: number;
  verifier: string;
  rectifier: string;
  supervisor: string;
  manager: string;
  /**
   * 签字位开关：逗号分隔的「不贴签名」key（issuer / rectifier / supervisor / manager），
   * 空串 = 全贴。验证人在记录表里按手签位处理，不在此列。
   */
  sigOff?: string;
  hazards: InspectionHazard[];
  createdAt: string;
  updatedAt: string;
}

export type InspectionHazardInput = Omit<
  InspectionHazard,
  'id' | 'inspectionId' | 'sort'
> & { id?: string };

/** id 为空表示新建一次检查；serial 留空按当天顺延生成 */
export type InspectionInput = Omit<
  Inspection,
  'id' | 'createdAt' | 'updatedAt' | 'hazards'
> & { id?: string; hazards: InspectionHazardInput[] };

/** 打开检查记录工具时一次取全 */
export interface InspectionBootstrap {
  projectName: string;
  /** 单位名称默认值（施工总包） */
  orgName: string;
  /** 受检单位候选（分包 / 劳务单位） */
  orgOptions: string[];
  /** 参加检查人员候选（在册管理人员） */
  personOptions: string[];
  manager: string;
  inspector: string;
  issueDept: string;
  /** 部位候选（基础数据的部位树） */
  locations: string[];
  nextSerial: string;
  inspections: Inspection[];
}

export type InspectionKind = 'record' | 'notice' | 'reply';

/* ============================ 隐患台账 ============================ */

export type HazardStatus = '未整改' | '已整改' | '已复核';

/** 台账一行：一条隐患 + 所属那次检查的要素（后端按检查日期倒序给全量，前端自己筛） */
export interface HazardLedgerRow {
  id: string;
  inspectionId: string;
  /** 检查编号 JC-AQ-YYYYMMDD-NN */
  serial: string;
  checkDate: string;
  checkTypes: string[];
  /** 受检单位（通知书抬头优先，没填则退回单位名称） */
  unit: string;
  location: string;
  detail: string;
  /** 整改期限 = 检查日期 + 整改天数 */
  deadline: string;
  rectifyDays: number;
  finePerItem: number;
  status: HazardStatus | '';
  reviewDate: string;
  reviewNote: string;
  hasBefore: boolean;
  hasAfter: boolean;
  /** 来源：inspection（检查记录）/ log（安全日志立账） */
  source: 'inspection' | 'log' | string;
  /** 整改责任人（日志立账才有） */
  owner: string;
  /** 处置措施（日志立账才有） */
  measure: string;
  /** 已开的处罚单 id，空表示还没开 */
  penaltyId: string;
  /** 来源安全日志 id（日志立账才有） */
  logId: string;
}

/** 把安全日志里的一条隐患转进台账 */
export interface LogHazardPromoteInput {
  logId: string;
  itemIndex: number;
}

export interface HazardReviewInput {
  id: string;
  status: HazardStatus | '';
  reviewDate: string;
  reviewNote: string;
}

/* ============================ 危大工程台账（基础数据） ============================ */

/** 判定等级：未落入危大 / 危大 / 超过一定规模（超危大） */
export type HazardWorkLevel = 'none' | 'danger' | 'over';

export interface HazardWorkCategory {
  id: string;
  label: string;
  hint: string;
}

/** 参数项：num 填数字，bool 勾选（存 0/1） */
export interface HazardParamSpec {
  key: string;
  label: string;
  unit: string;
  kind: 'num' | 'bool' | string;
  hint: string;
}

export interface HazardCond {
  key: string;
  op: '>=' | '>' | '<=' | '<' | string;
  value: number;
}

/** 判据树：一律 / 无 / 任一阈值 / 任一勾选 / 全部成立 / 任一成立 */
export type HazardRule =
  | { kind: 'always' }
  | { kind: 'never' }
  | { kind: 'any'; cond: HazardCond[] }
  | { kind: 'flagAny'; keys: string[] }
  | { kind: 'allOf'; of: HazardRule[] }
  | { kind: 'anyOf'; of: HazardRule[] };

/** 内置判据（8 类 32 条，后端下发，前端只用不写） */
export interface HazardStandard {
  code: string;
  cat: string;
  name: string;
  region: string;
  basis: string;
  params: HazardParamSpec[];
  danger: HazardRule;
  over: HazardRule;
  note: string;
}

/** 项目自建的分部分项（国标里没有的） */
export interface HazardWorkDef {
  id: string;
  projectId: string;
  cat: string;
  name: string;
  params: HazardParamSpec[];
  note: string;
  createdAt: string;
  used: number;
}

export interface HazardWorkDefInput {
  id?: string | null;
  projectId: string;
  cat: string;
  name: string;
  params: HazardParamSpec[];
  note?: string;
}

/** 台账一行 */
export interface HazardWorkEntry {
  id: string;
  projectId: string;
  cat: string;
  code: string;
  defId: string;
  name: string;
  part: string;
  params: Record<string, number>;
  /** 自定义参数的单位，键与 params 对齐（内置参数的单位来自判据） */
  units?: Record<string, string>;
  level: HazardWorkLevel | '';
  reasons: string[];
  basis: string;
  manual: boolean;
  note: string;
  createdAt: string;
  updatedAt: string;
}

export interface HazardWorkInput {
  id?: string | null;
  projectId: string;
  cat: string;
  code: string;
  defId: string;
  name: string;
  part: string;
  params: Record<string, number>;
  units?: Record<string, string>;
  manualLevel?: HazardWorkLevel | '';
  note: string;
}

export interface HazardWorkStats {
  total: number;
  danger: number;
  over: number;
  expert: number;
  byCat: Record<string, number>;
  defs: number;
}

export interface HazardWorkBootstrap {
  categories: HazardWorkCategory[];
  standards: HazardStandard[];
  defs: HazardWorkDef[];
  entries: HazardWorkEntry[];
  stats: HazardWorkStats;
}

export interface HazardVerdict {
  level: HazardWorkLevel;
  reasons: string[];
}

/** Excel 批量导入结果：dryRun 时只算不写 */
export interface HazardImportIssue {
  row: number;
  why: string;
}

export interface HazardImportReport {
  added: number;
  skipped: number;
  dry_run: boolean;
  issues: HazardImportIssue[];
}

/** 机构图岗位（org_post）：层级决定画在第几层 */
export interface OrgPost {
  id: string;
  projectId: string;
  name: string;
  /** 1 正职（第一层）/ 2 副职（第二层）/ 3 班子成员（第三层）/ 4 部门内 */
  level: number;
  deptId: string | null;
  sortNo: number;
  /** 部门负责人岗位（一个部门只留一个） */
  leader: boolean;
}

/** 机构图部门（org_dept） */
export interface OrgDept {
  id: string;
  projectId: string;
  name: string;
  sortNo: number;
  posts: OrgPost[];
}

export interface OrgStructure {
  departments: OrgDept[];
  /** 不挂在部门下的岗位（含正职 / 副职 / 班子成员） */
  posts: OrgPost[];
}

export type OrgDeptInput = Omit<OrgDept, 'posts' | 'id'> & { id?: string };
export type OrgPostInput = Omit<OrgPost, 'id'> & { id?: string; leader?: boolean };

/** 删部门 / 删岗位的回执：人不会跟着删，只告诉你有多少人要重新归口 */
export interface OrgDeleteReport {
  /** 一并删掉的岗位数 */
  posts: number;
  /** 受影响的人员数 */
  persons: number;
}

/** 更新检查结果（与 Rust `api::update_check` 返回同构） */
export interface UpdateInfo {
  /** 当前程序版本，编译期写入 */
  current: string;
  /** 最新发布版本（`v0.1.1`）；仓库还没有发布记录时为 null */
  latest: string | null;
  has_update: boolean;
  /** ISO 时间 */
  published_at?: string;
  /** Release 正文，原样保留换行 */
  notes?: string;
  /** 发布页地址 */
  page_url?: string;
  /** 没有发布记录 / 其它非错误说明 */
  note?: string;
  asset_name?: string | null;
  asset_url?: string | null;
  asset_size?: number | null;
}

/** 更新包落地回执 */
export interface UpdateDownloadResult {
  /** 更新包绝对路径（`data\updates\` 下） */
  path: string;
  /** 更新包文件名（后续 update_apply 用它定位） */
  name?: string;
  size: number;
}

/** 覆盖更新回执（与 Rust `api::update_apply` 同构） */
export interface UpdateApplyResult {
  /** 成功写入的文件数 */
  applied: number;
  /** 主动跳过的条目数（data\、非法路径等） */
  skipped: number;
  /** 被占用 / 无权限而没写成的文件，逐条给人看 */
  failed: string[];
  /** 旧程序改名后的文件名，可手动回滚；首次安装时为 null */
  exeBackup: string | null;
  /** 程序目录 */
  appDir: string;
}

/** 下载进度事件负载（`update-progress`） */
export interface UpdateProgress {
  done: number;
  /** 总字节；HTTP 没给 Content-Length 时为 0 */
  total: number;
}


/** 一个被拖出宿主的工具窗口（宿主据此把导航项标成「独立」，点击时叫到前面） */
export interface ToolWindowRef {
  /** Tauri 窗口 label，形如 tool-limitedspace-1a2b3c4d */
  label: string;
  /** 工具 id，与 ToolManifest.id 同一口径（插件带 plugin: 前缀） */
  tool: string;
}