/**
 * 浏览器预览（非 Tauri 宿主）用的假数据层。
 *
 * 只在 `npm run dev` 里生效：所有写操作落在 localStorage 的 `urbsafe.mock.v2`，
 * 与真实库、与 `data\` 目录完全隔离。新增/改接口时**必须**同步这里，
 * 否则浏览器预览会直接抛「未在 mock 中实现」。
 */
import type {
  BackupEntry,
  BackupInfo,
  BasicData,
  Bootstrap,
  Crew,
  CrewInput,
  DashboardStats,
  HazardLedgerRow,
  HazardReviewInput,
  Signature,
  SignatureInput,
  ImportReport,
  Inspection,
  InspectionBootstrap,
  InspectionInput,
  Location,
  LocationInput,
  Org,
  OrgDept,
  OrgDeptInput,
  OrgDeleteReport,
  OrgPost,
  OrgPostInput,
  OrgStructure,
  OrgInput,
  Penalty,
  PenaltyAccount,
  PenaltyAccountInput,
  PenaltyBootstrap,
  PenaltyConfig,
  PenaltyInput,
  Person,
  PersonInput,
  Project,
  ProjectInput,
  ProjectUsage,
  SafetyLog,
  SafetyLogBrief,
  SafetyLogInput,
  ToolManifest,
  HazardWorkBootstrap,
  HazardWorkCategory,
  HazardWorkDef,
  HazardWorkDefInput,
  HazardWorkEntry,
  HazardWorkInput,
  HazardStandard,
  HazardVerdict,
  HazardImportReport,
  UpdateInfo,
  UpdateApplyResult,
  UpdateDownloadResult,
} from '../types';
import { judgeStd } from '../hazard';

/* ==========================================================================
   浏览器预览用的内存/本地存储实现
   保证在没有 Rust 后端时也能看到完整交互，数据落在 localStorage。
   ========================================================================== */

const MOCK_KEY = 'urbsafe.mock.v2';

const TOOLS: ToolManifest[] = [
  {
    id: 'overview',
    name: '总览',
    group: '工作台',
    icon: '◎',
    description: '当前项目的日志进度、待复核隐患与工具入口。',
    version: '0.1.0',
    status: 'ready',
  },
  {
    id: 'basic',
    name: '基础数据',
    group: '数据底座',
    icon: '▦',
    description: '工程档案、参建单位、作业班组、人员台账与部位树，所有工具共用。',
    version: '0.1.0',
    status: 'ready',
  },
  {
    id: 'safety-log',
    name: '安全日志',
    group: '安全检查',
    icon: '✎',
    description: '专职安全生产管理人员安全日志，一日一页，按日 / 按月导出 PDF。',
    version: '0.1.0',
    status: 'ready',
  },
  {
    id: 'inspection',
    name: '检查记录',
    group: '安全检查',
    icon: '☑',
    description: '登记每次检查、逐条列隐患并配整改前/后照片，一键导出检查记录表、整改通知书、整改回复。',
    version: '0.1.0',
    status: 'ready',
  },
  {
    id: 'risk',
    name: '风险辨识',
    group: '风险管控',
    icon: '◇',
    description: '作业活动与设备设施风险清单。',
    version: '0.1.0',
    status: 'planned',
  },
  {
    id: 'major-work',
    name: '危大工程',
    group: '风险管控',
    icon: '▲',
    description: '危大工程清单、专项方案关联与验收记录。',
    version: '0.1.0',
    status: 'planned',
  },
  {
    id: 'document',
    name: '文书与档案',
    group: '档案',
    icon: '▤',
    description: '整改通知单、处罚单等文书生成，原件统一归档。',
    version: '0.1.0',
    status: 'planned',
  },
];

const today = (offset = 0): string => {
  const d = new Date();
  d.setDate(d.getDate() + offset);
  return d.toISOString().slice(0, 10);
};

const seedLogs = (projectId: string): SafetyLog[] => [
  {
    id: 'log-1',
    projectId,
    logDate: today(-1),
    weather: '晴',
    workContent:
      '原料车间 2 层模板安装，木工 12 人、钢筋工 8 人；成品库地坪浇筑，瓦工 6 人；新进场 3 人。',
    mainRisk: '高处作业、模板支撑体系、起重吊装、临时用电',
    activity: '班前安全讲话；项目部周检查；模板支撑安全技术交底 2 次；新进场人员三级教育 3 人。',
    checkSite:
      '临边防护栏杆齐全，洞口盖板到位；动火作业已办审批票并设监护人；分包单位安全员到岗。',
    checkMajor:
      '原料车间高支模专项方案现场监督，立杆间距、扫地杆设置与方案一致；参加模板支撑验收 1 项，结论合格。',
    checkMachine:
      '塔吊 TC-01 力矩限位、高度限位有效；二级配电箱漏电保护正常，箱门已锁；灭火器 4 处压力正常。',
    checkViolation: '纠正木工班 1 人未系安全带行为，现场教育后立即整改并补签交底。',
    checkHazard: '未发现重大事故隐患；一般隐患 2 项已当场整改。',
    signer: '李建国',
    items: [
      {
        no: 1,
        location: '原料车间 2 层东侧',
        hazard: '临边防护栏杆缺失 2 处，未挂密目网',
        measure: '立即补齐 1.2m 防护栏杆并挂设密目网，整改前停止该区域作业',
        deadline: today(1),
        owner: '张伟',
        review: '',
      },
      {
        no: 2,
        location: '成品库配电箱',
        hazard: '二级配电箱未上锁，箱内接线杂乱',
        measure: '整理接线、加装上锁，挂「闲人免进」标识',
        deadline: today(0),
        owner: '王海涛',
        review: '已整改，12 月 10 日复核合格',
      },
    ],
    createdAt: today(-1),
    updatedAt: today(-1),
  },
  {
    id: 'log-2',
    projectId,
    logDate: today(-2),
    weather: '多云',
    workContent: '成品库基础钢筋绑扎，钢筋工 10 人；场地道路硬化，混凝土工 5 人。',
    mainRisk: '基坑临边、施工用电、车辆运输',
    activity: '班前教育；监理组织的工地例会；安全交底 1 次。',
    checkSite: '基坑周边防护与警示标志齐全；运输车辆限速执行到位。',
    checkMajor: '当日无危大工程施工。',
    checkMachine: '混凝土罐车进场检查 3 台，证件齐全；振捣器电缆无破损。',
    checkViolation: '未发现违规违章行为。',
    checkHazard: '未发现重大事故隐患。',
    signer: '李建国',
    items: [],
    createdAt: today(-2),
    updatedAt: today(-2),
  },
];

interface MockDb {
  logs: SafetyLog[];
  /** 危大工程台账（浏览器预览用；真实数据在 hw_def / hw_entry 两张表） */
  hwDefs?: HazardWorkDef[];
  hwEntries?: HazardWorkEntry[];
  penalties?: Penalty[];
  inspections?: Inspection[];
  penaltyAccounts?: PenaltyAccount[];
  penaltyConfigs?: Record<string, string>;
  penaltyHeaders?: Record<string, string>;
  orgs: Org[];
  /** 机构图部门（浏览器预览用；真实数据在 org_dept 表） */
  orgDepts?: OrgDept[];
  /** 机构图岗位（浏览器预览用；真实数据在 org_post 表） */
  orgPosts?: OrgPost[];
  persons: Person[];
  crews: Crew[];
  signatures: Signature[];
  locations: Location[];
  projects: Project[];
  currentProjectId: string;
}

const seedOrgs = (projectId: string): Org[] => [
  {
    id: 'org-0',
    projectId,
    name: '示例城建投资集团',
    kind: '建设',
    contact: '陈志远',
    phone: '13900000009',
    qualification: '',
    licenseNo: '',
    licenseExpire: '',
    businessScope: '项目业主，负责投资与建设管理',
  },
  {
    id: 'org-1',
    projectId,
    name: '中国五冶集团',
    kind: '施工',
    contact: '王建国',
    phone: '13900000001',
    qualification: '建筑工程施工总承包特级',
    licenseNo: '（川）JZ安许证字[2024]000188',
    licenseExpire: '2027-03-31',
    businessScope: '示例工程项目施工总承包',
  },
  {
    id: 'org-2',
    projectId,
    name: '四川建科监理',
    kind: '监理',
    contact: '刘工',
    phone: '13900000002',
    qualification: '房屋建筑工程监理甲级',
    licenseNo: '',
    licenseExpire: '',
    businessScope: '施工阶段监理、安全监理',
  },
  {
    id: 'org-3',
    projectId,
    name: '主体劳务一队',
    kind: '分包',
    contact: '李建国',
    phone: '13900000003',
    qualification: '模板脚手架专业承包',
    licenseNo: '（川）JZ安许证字[2026]001234',
    licenseExpire: '2027-01-20',
    businessScope: '主体结构劳务、模板脚手架搭设',
  },
  {
    id: 'org-4',
    projectId,
    name: '机电安装队',
    kind: '分包',
    contact: '王海涛',
    phone: '13900000004',
    qualification: '机电安装工程专业承包叁级',
    licenseNo: '',
    licenseExpire: '',
    businessScope: '机电安装、管道与通风工程',
  },
];

const seedPersons = (projectId: string): Person[] => [
  {
    id: 'per-0',
    projectId,
    orgId: 'org-0',
    name: '陈志远',
    role: '工程部经理',
    phone: '13900000009',
    idCardNo: '513001197806150012',
    idAddress: '四川省示例市通川区朝阳东路 88 号',
    age: 48,
    ethnicity: '汉族',
    certType: '',
    certNo: '',
    certExpire: '',
    trade: '工程管理',
    entryDate: '2026-02-20',
    status: '在场',
    dept: '',
    deptId: '',
  },
  {
    id: 'per-1',
    projectId,
    orgId: 'org-1',
    name: '王建国',
    role: '安全经理',
    phone: '13900000001',
    idCardNo: '510902199208120011',
    idAddress: '四川省示例市船山区育才路 1 号',
    age: 34,
    ethnicity: '汉族',
    certType: '安全生产考核合格证（B证）',
    certNo: '川建安B2026001',
    certExpire: '2028-06-30',
    trade: '土建',
    entryDate: '2026-03-01',
    status: '在场',
    dept: '',
    deptId: '',
  },
  {
    id: 'per-2',
    projectId,
    orgId: 'org-3',
    name: '李建国',
    role: '专职安全员',
    phone: '13900000003',
    idCardNo: '510902198805120011',
    idAddress: '四川省示例市达川区南外镇草街子 12 号',
    age: 38,
    ethnicity: '汉族',
    certType: '安全生产考核合格证（C证）',
    certNo: '川建安C2026012',
    certExpire: '2027-12-31',
    trade: '土建',
    entryDate: '2026-03-05',
    status: '在场',
    dept: '',
    deptId: '',
  },
  {
    id: 'per-3',
    projectId,
    orgId: 'org-4',
    name: '王海涛',
    role: '特种作业人员',
    phone: '13900000004',
    idCardNo: '510902198805120033',
    idAddress: '四川省示例市通川区西外镇金山北路 6 号',
    age: 38,
    ethnicity: '汉族',
    certType: '特种作业操作证（低压电工）',
    certNo: 'T510902198805120011',
    certExpire: today(45),
    trade: '电工',
    entryDate: '2026-04-02',
    status: '在场',
    dept: '',
    deptId: '',
  },
  {
    id: 'per-5',
    projectId,
    orgId: 'org-2',
    name: '刘建华',
    role: '总监理工程师',
    phone: '13900000002',
    idCardNo: '513001197203080019',
    idAddress: '四川省示例市通川区荷叶街 26 号',
    age: 54,
    ethnicity: '汉族',
    certType: '注册监理工程师',
    certNo: '51001234',
    certExpire: '2027-09-30',
    trade: '房屋建筑',
    entryDate: '2026-02-25',
    status: '在场',
    dept: '',
    deptId: '',
  },
];

const seedLocations = (projectId: string): Location[] => [
  { id: 'loc-1', projectId, parentId: null, name: '1#楼', kind: '单体' },
  { id: 'loc-2', projectId, parentId: 'loc-1', name: '三层', kind: '楼层' },
  { id: 'loc-3', projectId, parentId: 'loc-2', name: '东侧作业面', kind: '部位' },
  { id: 'loc-4', projectId, parentId: null, name: '地下室', kind: '单体' },
  { id: 'loc-5', projectId, parentId: 'loc-4', name: '配电房', kind: '部位' },
];

const seedCrews = (projectId: string): Crew[] => [
  {
    id: 'crew-1',
    projectId,
    name: '木工一班',
    trade: '木工',
    orgId: 'org-3',
    leader: '张伟',
    phone: '13900000011',
    headcount: 18,
    entryDate: '2026-03-08',
    status: '在场',
  },
  {
    id: 'crew-2',
    projectId,
    name: '钢筋班',
    trade: '钢筋工',
    orgId: 'org-3',
    leader: '何志强',
    phone: '13900000012',
    headcount: 12,
    entryDate: '2026-03-10',
    status: '在场',
  },
  {
    id: 'crew-3',
    projectId,
    name: '混凝土班',
    trade: '混凝土工',
    orgId: 'org-3',
    leader: '邓小军',
    phone: '13900000013',
    headcount: 10,
    entryDate: '2026-03-12',
    status: '在场',
  },
  {
    id: 'crew-4',
    projectId,
    name: '架子班',
    trade: '架子工',
    orgId: 'org-3',
    leader: '罗永红',
    phone: '13900000014',
    headcount: 8,
    entryDate: '2026-03-15',
    status: '在场',
  },
  {
    id: 'crew-5',
    projectId,
    name: '机电安装班',
    trade: '管道与设备安装',
    orgId: 'org-4',
    leader: '王海涛',
    phone: '13900000004',
    headcount: 9,
    entryDate: '2026-04-06',
    status: '在场',
  },
  {
    id: 'crew-6',
    projectId,
    name: '电工班',
    trade: '电工',
    orgId: 'org-4',
    leader: '周文斌',
    phone: '13900000016',
    headcount: 5,
    entryDate: '2026-04-06',
    status: '在场',
  },
];

const loadMock = (): MockDb => {
  const projectId = 'prj-001';
  const fallbackProjects = (): Project[] => [
    {
      ...mockProject(),
      id: projectId,
    },
  ];
  try {
    const raw = localStorage.getItem(MOCK_KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as Partial<MockDb>;
      const projects = (parsed.projects ?? fallbackProjects()).map((p) => ({
        ...p,
        archived: p.archived ?? false,
      }));
      const currentProjectId = parsed.currentProjectId ?? projects[0]?.id ?? projectId;
      return {
        logs: parsed.logs ?? seedLogs(currentProjectId),
        orgs: (parsed.orgs ?? seedOrgs(currentProjectId)).map((o) => ({
          ...o,
          qualification: o.qualification ?? '',
          licenseNo: o.licenseNo ?? '',
          licenseExpire: o.licenseExpire ?? '',
          businessScope: o.businessScope ?? '',
        })),
        persons: (parsed.persons ?? seedPersons(currentProjectId)).map((p) => ({
          ...p,
          idCardNo: p.idCardNo ?? '',
          idAddress: p.idAddress ?? '',
          age: p.age ?? 0,
          ethnicity: p.ethnicity ?? '',
          certType: p.certType ?? '',
          trade: p.trade ?? '',
          entryDate: p.entryDate ?? '',
          status: p.status ?? '在场',
          dept: p.dept ?? '',
          deptId: p.deptId ?? '',
        })),
        locations: parsed.locations ?? seedLocations(currentProjectId),
        crews: (parsed.crews ?? seedCrews(currentProjectId)).map((c) => ({
          ...c,
          trade: c.trade ?? '',
          orgId: c.orgId ?? null,
          leader: c.leader ?? '',
          phone: c.phone ?? '',
          headcount: c.headcount ?? 0,
          entryDate: c.entryDate ?? '',
          status: c.status ?? '在场',
        })),
        signatures: parsed.signatures ?? [],
        penalties: parsed.penalties ?? [],
        inspections: parsed.inspections ?? [],
        penaltyAccounts: parsed.penaltyAccounts ?? [],
        penaltyConfigs: parsed.penaltyConfigs ?? {},
        penaltyHeaders: parsed.penaltyHeaders ?? {},
        projects,
        currentProjectId,
      };
    }
  } catch {
    /* ignore */
  }
  const db: MockDb = {
    logs: seedLogs(projectId),
    orgs: seedOrgs(projectId),
    persons: seedPersons(projectId),
    crews: seedCrews(projectId),
    signatures: [],
    penalties: [],
    inspections: [],
    penaltyAccounts: [],
    penaltyConfigs: {},
    penaltyHeaders: {},
    locations: seedLocations(projectId),
    projects: fallbackProjects(),
    currentProjectId: projectId,
  };
  saveMock(db);
  return db;
};

const saveMock = (db: MockDb): void => {
  try {
    localStorage.setItem(MOCK_KEY, JSON.stringify(db));
  } catch {
    /* ignore */
  }
};

const monthOf = (date: string) => date.slice(0, 7);

const briefOf = (log: SafetyLog): SafetyLogBrief => ({
  id: log.id,
  logDate: log.logDate,
  weather: log.weather,
  signer: log.signer,
  itemCount: log.items.length,
  filledSections: [
    log.workContent,
    log.mainRisk,
    log.activity,
    log.checkSite,
    log.checkMajor,
    log.checkMachine,
    log.checkViolation,
    log.checkHazard,
  ].filter((s) => s.trim()).length,
});

const mockStats = (db: MockDb): DashboardStats => {
  const logs = db.logs.filter((l) => l.projectId === db.currentProjectId);
  const month = new Date().toISOString().slice(0, 7);
  const monthLogs = logs.filter((l) => monthOf(l.logDate) === month);
  const items = monthLogs.flatMap((l) => l.items);
  const penalties = (db.penalties ?? []).filter((p) => p.projectId === db.currentProjectId);
  const hazards = (db.inspections ?? [])
    .filter((i) => i.projectId === db.currentProjectId)
    .flatMap((i) => i.hazards.map((h) => ({ h, checkDate: i.checkDate, rectifyDays: i.rectifyDays ?? 0 })));
  const today = new Date().toISOString().slice(0, 10);
  const addDays = (date: string, days: number) => {
    const d = new Date(`${date}T00:00:00`);
    if (Number.isNaN(d.getTime())) return date;
    d.setDate(d.getDate() + Math.max(0, days));
    return d.toISOString().slice(0, 10);
  };
  const open = hazards.filter(({ h }) => {
    const s = (h.status ?? '').trim();
    return s === '' || s === '未整改' || s === '已整改';
  });
  return {
    totalLogs: logs.length,
    monthLogs: monthLogs.length,
    monthDays: new Date().getDate(),
    monthItems: items.length,
    pendingItems: items.filter((i) => !i.review.trim()).length,
    hazardsTotal: hazards.length,
    hazardsPending: open.length,
    hazardsOverdue: open.filter(({ checkDate, rectifyDays }) => addDays(checkDate, rectifyDays) < today)
      .length,
    hazardsDone: hazards.filter(({ h }) => (h.status ?? '').trim() === '已复核').length,
    monthFine: penalties
      .filter((p) => p.occurDate.startsWith(month))
      .reduce((sum, p) => sum + (p.amount || 0), 0),
    recent: [...logs]
      .sort((a, b) => b.logDate.localeCompare(a.logDate))
      .slice(0, 5)
      .map(briefOf),
  };
};

const mockProject = (): Project => ({
  id: 'prj-001',
  name: '示例某市政道路及安置房工程',
  code: 'DZ-2026-017',
  category: '房屋建筑 + 市政',
  address: '四川省示例市通川区',
  ownerOrg: '示例城建投资集团',
  contractorOrg: '中国五冶集团',
  supervisorOrg: '四川建科监理',
  startDate: '2026-03-01',
  endDate: '2027-10-30',
  status: '在建',
  buildArea: 128600,
  investWan: 46800,
  permitNo: '川建施许〔2026〕017号',
  archived: false,
  surveyOrg: '四川地矿勘察设计院',
  designOrg: '中国建筑西南设计研究院',
  unitCount: 6,
  structureTypes: '框架结构,剪力墙结构',
  siteArea: 38600,
  safetyCost: 18600000,
  contractScope: '施工图范围内的土建、安装、装饰及室外配套工程',
  floorsAbove: 18,
  floorsBelow: 2,
});

const mockCurrentProject = (db: MockDb): Project =>
  db.projects.find((p) => p.id === db.currentProjectId) ?? db.projects[0] ?? mockProject();

/** 单证抬头默认文案，与 Rust 侧 penalty::DEFAULT_HEADER 保持一致 */
const MOCK_DEFAULT_HEADER = '中国五冶  项目管理表格';

/** 浏览器里没有内置 Logo，用一个占位图顶上；桌面端由 Rust 侧下发真图 */
function mockDefaultLogo(): string {
  const svg =
    '<svg xmlns="http://www.w3.org/2000/svg" width="200" height="150">' +
    '<text x="100" y="70" font-size="34" font-family="Arial, sans-serif" fill="#6d6d72" ' +
    'text-anchor="middle">MCC</text>' +
    '<text x="100" y="102" font-size="15" font-family="sans-serif" fill="#8e8e93" ' +
    'text-anchor="middle">中国五冶</text></svg>';
  return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
}

/** 浏览器预览用的危大判据子集：真判据（32 条）在 Rust hazardwork.rs，桌面端从 hw_bootstrap 下发 */
const MOCK_HW_CATS: HazardWorkCategory[] = [
  { id: '基坑', label: '基坑工程', hint: '土方开挖、支护、降水' },
  { id: '模板', label: '模板工程及支撑体系', hint: '工具式模板、混凝土模板支撑' },
  { id: '起重', label: '起重吊装及安装拆卸', hint: '非常规吊装、起重机械安装拆卸' },
  { id: '脚手架', label: '脚手架工程', hint: '落地式、附着式、悬挑式、吊篮' },
  { id: '边坡', label: '边坡工程（川）', hint: '岩质 / 土质挖方边坡' },
  { id: '拆除', label: '拆除工程', hint: '影响他人安全的拆除' },
  { id: '暗挖', label: '暗挖工程', hint: '矿山法、盾构法、顶管法' },
  { id: '其它', label: '其它', hint: '幕墙、钢结构、人工挖孔桩等' },
];

const MOCK_HW_STD: HazardStandard[] = [
  {
    code: 'A-01',
    cat: '基坑',
    name: '基坑（槽）土方开挖、支护、降水',
    region: '',
    basis: '附1一／附2一',
    params: [{ key: 'depth', label: '开挖深度', unit: 'm', kind: 'num', hint: '自地面算至坑底' }],
    danger: { kind: 'any', cond: [{ key: 'depth', op: '>=', value: 3 }] },
    over: { kind: 'any', cond: [{ key: 'depth', op: '>=', value: 5 }] },
    note: '深度含 3 m / 5 m 本身',
  },
  {
    code: 'B-02',
    cat: '模板',
    name: '混凝土模板支撑',
    region: '',
    basis: '附1二／附2二',
    params: [
      { key: 'height', label: '支撑高度', unit: 'm', kind: 'num', hint: '' },
      { key: 'span', label: '跨度', unit: 'm', kind: 'num', hint: '' },
      { key: 'totalLoad', label: '总荷载', unit: 'kN/m²', kind: 'num', hint: '' },
      { key: 'lineLoad', label: '集中线荷载', unit: 'kN/m', kind: 'num', hint: '' },
    ],
    danger: {
      kind: 'any',
      cond: [
        { key: 'height', op: '>=', value: 5 },
        { key: 'span', op: '>=', value: 10 },
        { key: 'totalLoad', op: '>=', value: 10 },
        { key: 'lineLoad', op: '>=', value: 15 },
      ],
    },
    over: {
      kind: 'any',
      cond: [
        { key: 'height', op: '>=', value: 8 },
        { key: 'span', op: '>=', value: 18 },
        { key: 'totalLoad', op: '>=', value: 15 },
        { key: 'lineLoad', op: '>=', value: 20 },
      ],
    },
    note: '四项门槛任一达到即成立',
  },
  {
    code: 'D-01',
    cat: '脚手架',
    name: '落地式钢管脚手架（含采光井、电梯井）',
    region: '',
    basis: '附1四／附2四',
    params: [{ key: 'height', label: '搭设高度', unit: 'm', kind: 'num', hint: '' }],
    danger: { kind: 'any', cond: [{ key: 'height', op: '>=', value: 24 }] },
    over: { kind: 'any', cond: [{ key: 'height', op: '>=', value: 50 }] },
    note: '',
  },
  {
    code: 'G-01',
    cat: '暗挖',
    name: '矿山法、盾构法、顶管法隧道及洞室',
    region: '',
    basis: '附1六／附2六',
    params: [],
    danger: { kind: 'always' },
    over: { kind: 'always' },
    note: '浏览器预览只带 4 条示例判据，完整 32 条在桌面端',
  },
];

const mockHwDefs = (): HazardWorkDef[] => [];
const mockHwEntries = (): HazardWorkEntry[] => [];

const mockApi = {
  bootstrap: async (): Promise<Bootstrap> => ({
    project: mockCurrentProject(loadMock()),
    tools: TOOLS,
    runtime: '浏览器预览（Mock 数据）',
  }),
  basicData: async (): Promise<BasicData> => {
    const db = loadMock();
    const project = mockCurrentProject(db);
    return {
      project,
      orgs: db.orgs.filter((o) => o.projectId === project.id),
      persons: db.persons.filter((p) => p.projectId === project.id),
      crews: db.crews.filter((c) => c.projectId === project.id),
      locations: db.locations.filter((l) => l.projectId === project.id),
    };
  },
  projectList: async (): Promise<Project[]> => loadMock().projects,
  projectSelect: async (id: string): Promise<Project> => {
    const db = loadMock();
    const found = db.projects.find((p) => p.id === id);
    if (!found) throw new Error('工程不存在');
    db.currentProjectId = id;
    saveMock(db);
    return found;
  },
  projectSave: async (input: ProjectInput): Promise<Project> => {
    const db = loadMock();
    if (input.id) {
      const idx = db.projects.findIndex((p) => p.id === input.id);
      if (idx < 0) throw new Error('工程不存在');
      db.projects[idx] = { ...db.projects[idx], ...input } as Project;
      saveMock(db);
      return db.projects[idx];
    }
    if (db.projects.some((p) => p.code === input.code)) {
      throw new Error(`工程编号 ${input.code} 已存在`);
    }
    const created: Project = {
      ...input,
      id: `prj-${Date.now()}`,
      archived: false,
    } as Project;
    db.projects.push(created);
    db.currentProjectId = created.id;
    saveMock(db);
    return created;
  },
  projectArchive: async (id: string, archived: boolean): Promise<Project> => {
    const db = loadMock();
    const idx = db.projects.findIndex((p) => p.id === id);
    if (idx < 0) throw new Error('工程不存在');
    db.projects[idx] = { ...db.projects[idx], archived };
    if (archived && db.currentProjectId === id) {
      const next = db.projects.find((p) => !p.archived) ?? db.projects[0];
      db.currentProjectId = next.id;
    }
    saveMock(db);
    return db.projects[idx];
  },
  projectUsage: async (id: string): Promise<ProjectUsage> => {
    const db = loadMock();
    return {
      orgs: db.orgs.filter((o) => o.projectId === id).length,
      persons: db.persons.filter((p) => p.projectId === id).length,
      crews: db.crews.filter((c) => c.projectId === id).length,
      locations: db.locations.filter((l) => l.projectId === id).length,
      logs: db.logs.filter((l) => l.projectId === id).length,
    };
  },
  projectDelete: async (id: string): Promise<void> => {
    const db = loadMock();
    if (db.projects.length <= 1) throw new Error('至少要保留一条工程');
    db.projects = db.projects.filter((p) => p.id !== id);
    db.orgs = db.orgs.filter((o) => o.projectId !== id);
    db.persons = db.persons.filter((p) => p.projectId !== id);
    db.crews = db.crews.filter((c) => c.projectId !== id);
    db.signatures = db.signatures.filter((s) => s.projectId !== id);
    db.locations = db.locations.filter((l) => l.projectId !== id);
    db.logs = db.logs.filter((l) => l.projectId !== id);
    if (db.currentProjectId === id) db.currentProjectId = db.projects[0].id;
    saveMock(db);
  },
  orgSave: async (input: OrgInput): Promise<Org> => {
    const db = loadMock();
    if (input.id) {
      const idx = db.orgs.findIndex((o) => o.id === input.id);
      if (idx < 0) throw new Error('单位不存在');
      db.orgs[idx] = { ...db.orgs[idx], ...input } as Org;
      saveMock(db);
      return db.orgs[idx];
    }
    const created: Org = { ...input, id: `org-${Date.now()}` } as Org;
    db.orgs.push(created);
    saveMock(db);
    return created;
  },
  orgStructure: async (projectId: string): Promise<OrgStructure> => {
    const db = loadMock();
    const depts = db.orgDepts ?? [];
    return {
      departments: depts
        .filter((d) => d.projectId === projectId)
        .map((d) => ({
          ...d,
          posts: (db.orgPosts ?? [])
            .filter((p) => p.deptId === d.id)
            .map((p) => ({ ...p, leader: p.leader ?? false })),
        })),
      posts: (db.orgPosts ?? [])
        .filter((p) => p.projectId === projectId && !p.deptId)
        .map((p) => ({ ...p, leader: p.leader ?? false })),
    };
  },
  orgDeptSave: async (input: OrgDeptInput): Promise<OrgDept> => {
    const db = loadMock();
    db.orgDepts = db.orgDepts ?? [];
    if (input.id) {
      const hit = db.orgDepts.find((d) => d.id === input.id);
      if (!hit) throw new Error('部门不存在');
      Object.assign(hit, input);
      return { ...hit, posts: [] };
    }
    const dept: OrgDept = {
      id: `dep-${Date.now()}`,
      projectId: input.projectId,
      name: input.name,
      sortNo: input.sortNo ?? 999,
      posts: [],
    };
    db.orgDepts.push(dept);
    return dept;
  },
  orgDeptDelete: async (id: string): Promise<OrgDeleteReport> => {
    const db = loadMock();
    const dept = (db.orgDepts ?? []).find((d) => d.id === id);
    const posts = (db.orgPosts ?? []).filter((p) => p.deptId === id).length;
    const persons = db.persons.filter(
      (p) => p.deptId === id || (!p.deptId && (p.dept ?? '').trim() === (dept?.name ?? '').trim() && !!dept),
    ).length;
    db.orgDepts = (db.orgDepts ?? []).filter((d) => d.id !== id);
    db.orgPosts = (db.orgPosts ?? []).filter((p) => p.deptId !== id);
    db.persons = db.persons.map((p) => (p.deptId === id ? { ...p, deptId: '', dept: '' } : p));
    if (dept) {
      db.persons = db.persons.map((p) => (!p.deptId && (p.dept ?? '').trim() === dept.name.trim() ? { ...p, deptId: '', dept: '' } : p));
    }
    return { posts, persons };
  },
  orgPostSave: async (input: OrgPostInput): Promise<OrgPost> => {
    const db = loadMock();
    db.orgPosts = db.orgPosts ?? [];
    if (input.id) {
      const hit = db.orgPosts.find((p) => p.id === input.id);
      if (!hit) throw new Error('岗位不存在');
      Object.assign(hit, input);
      if (input.leader) {
        db.orgPosts.forEach((p) => {
          if (p.deptId && p.deptId === hit.deptId && p.id !== hit.id) p.leader = false;
        });
      }
      return hit;
    }
    const post: OrgPost = {
      id: `post-${Date.now()}`,
      projectId: input.projectId,
      name: input.name,
      level: input.level,
      deptId: input.deptId ?? null,
      sortNo: input.sortNo ?? 999,
      leader: input.leader ?? false,
    };
    db.orgPosts.push(post);
    return post;
  },
  orgPostDelete: async (id: string): Promise<OrgDeleteReport> => {
    const db = loadMock();
    const post = (db.orgPosts ?? []).find((p) => p.id === id);
    const persons = post
      ? db.persons.filter((p) => (p.role ?? '').trim() === post.name.trim()).length
      : 0;
    db.orgPosts = (db.orgPosts ?? []).filter((p) => p.id !== id);
    return { posts: 1, persons };
  },
  orgDelete: async (id: string): Promise<void> => {
    const db = loadMock();
    db.orgs = db.orgs.filter((o) => o.id !== id);
    db.persons = db.persons.map((p) => (p.orgId === id ? { ...p, orgId: null } : p));
    db.crews = db.crews.map((c) => (c.orgId === id ? { ...c, orgId: null } : c));
    saveMock(db);
  },
  personSave: async (input: PersonInput): Promise<Person> => {
    const db = loadMock();
    if (input.id) {
      const idx = db.persons.findIndex((p) => p.id === input.id);
      if (idx < 0) throw new Error('人员不存在');
      db.persons[idx] = { ...db.persons[idx], ...input } as Person;
      saveMock(db);
      return db.persons[idx];
    }
    const created: Person = { ...input, id: `per-${Date.now()}` } as Person;
    db.persons.push(created);
    saveMock(db);
    return created;
  },
  personDelete: async (id: string): Promise<void> => {
    const db = loadMock();
    db.persons = db.persons.filter((p) => p.id !== id);
    saveMock(db);
  },
  crewSave: async (input: CrewInput): Promise<Crew> => {
    const db = loadMock();
    const headcount = Number.isFinite(input.headcount) ? input.headcount : 0;
    if (input.id) {
      const idx = db.crews.findIndex((c) => c.id === input.id);
      if (idx < 0) throw new Error('班组不存在');
      db.crews[idx] = { ...db.crews[idx], ...input, headcount } as Crew;
      saveMock(db);
      return db.crews[idx];
    }
    const created: Crew = {
      ...input,
      headcount,
      status: input.status || '在场',
      id: `crew-${Date.now()}`,
    } as Crew;
    db.crews.push(created);
    saveMock(db);
    return created;
  },
  crewDelete: async (id: string): Promise<void> => {
    const db = loadMock();
    db.crews = db.crews.filter((c) => c.id !== id);
    saveMock(db);
  },
  locationSave: async (input: LocationInput): Promise<Location> => {
    const db = loadMock();
    if (input.id) {
      const idx = db.locations.findIndex((l) => l.id === input.id);
      if (idx < 0) throw new Error('部位不存在');
      db.locations[idx] = { ...db.locations[idx], ...input } as Location;
      saveMock(db);
      return db.locations[idx];
    }
    const created: Location = { ...input, id: `loc-${Date.now()}` } as Location;
    db.locations.push(created);
    saveMock(db);
    return created;
  },
  locationDelete: async (id: string): Promise<void> => {
    const db = loadMock();
    // 级联删除子部位
    const toRemove = new Set<string>([id]);
    let changed = true;
    while (changed) {
      changed = false;
      db.locations.forEach((l) => {
        if (l.parentId && toRemove.has(l.parentId) && !toRemove.has(l.id)) {
          toRemove.add(l.id);
          changed = true;
        }
      });
    }
    db.locations = db.locations.filter((l) => !toRemove.has(l.id));
    saveMock(db);
  },
  /* 危大工程台账（浏览器预览：判据只带 4 条示例，规则求值与后端同源） */
  hwBootstrap: async (): Promise<HazardWorkBootstrap> => {
    const db = loadMock();
    const projectId = db.currentProjectId;
    const defs = db.hwDefs ?? mockHwDefs();
    const entries = db.hwEntries ?? mockHwEntries();
    const byCat: Record<string, number> = {};
    let danger = 0;
    let over = 0;
    entries.forEach((e) => {
      byCat[e.cat] = (byCat[e.cat] ?? 0) + 1;
      if (e.level === 'over') over += 1;
      else if (e.level === 'danger') danger += 1;
    });
    return {
      categories: MOCK_HW_CATS,
      standards: MOCK_HW_STD,
      defs: defs.filter((d) => d.projectId === projectId),
      entries: entries.filter((e) => e.projectId === projectId),
      stats: {
        total: entries.filter((e) => e.projectId === projectId).length,
        danger,
        over,
        expert: over,
        byCat,
        defs: defs.filter((d) => d.projectId === projectId).length,
      },
    };
  },
  hwPreview: async (code: string, params: Record<string, number>): Promise<HazardVerdict> => {
    const std = MOCK_HW_STD.find((s) => s.code === code);
    if (!std) throw new Error('不认识的判定条目');
    return judgeStd(std, params);
  },
  hwSave: async (input: HazardWorkInput): Promise<HazardWorkEntry> => {
    const db = loadMock();
    db.hwEntries = db.hwEntries ?? [];
    const std = MOCK_HW_STD.find((s) => s.code === input.code);
    const verdict = std ? judgeStd(std, input.params) : null;
    const level = verdict?.level ?? (input.manualLevel || 'danger');
    const now = new Date().toISOString().slice(0, 19).replace('T', ' ');
    const row: HazardWorkEntry = {
      id: input.id ?? `hw-${Date.now()}`,
      projectId: input.projectId,
      cat: input.cat,
      code: input.code,
      defId: input.defId,
      name: input.name,
      part: input.part,
      params: input.params,
      level,
      reasons: verdict?.reasons ?? ['自建分部分项：等级由项目人工判定'],
      basis: std?.basis ?? '项目自定（参照 37 号令）',
      manual: !std,
      note: input.note,
      createdAt: now,
      updatedAt: now,
    };
    const idx = db.hwEntries.findIndex((e) => e.id === row.id);
    if (idx >= 0) db.hwEntries[idx] = { ...db.hwEntries[idx], ...row };
    else db.hwEntries.push(row);
    saveMock(db);
    return row;
  },
  hwDelete: async (id: string): Promise<void> => {
    const db = loadMock();
    db.hwEntries = (db.hwEntries ?? []).filter((e) => e.id !== id);
    saveMock(db);
  },
  hwDefSave: async (input: HazardWorkDefInput): Promise<HazardWorkDef> => {
    const db = loadMock();
    db.hwDefs = db.hwDefs ?? [];
    const row: HazardWorkDef = {
      id: input.id ?? `hwd-${Date.now()}`,
      projectId: input.projectId,
      cat: input.cat,
      name: input.name,
      params: input.params,
      note: input.note ?? '',
      createdAt: new Date().toISOString().slice(0, 19).replace('T', ' '),
      used: 0,
    };
    const idx = db.hwDefs.findIndex((d) => d.id === row.id);
    if (idx >= 0) db.hwDefs[idx] = row;
    else db.hwDefs.push(row);
    saveMock(db);
    return row;
  },
  hwDefDelete: async (id: string): Promise<void> => {
    const db = loadMock();
    if ((db.hwEntries ?? []).some((e) => e.defId === id)) {
      throw new Error('这个分部分项下还有台账，先把台账删掉');
    }
    db.hwDefs = (db.hwDefs ?? []).filter((d) => d.id !== id);
    saveMock(db);
  },
  hwImportXlsx: async (): Promise<HazardImportReport> => {
    throw new Error('浏览器预览不能读 Excel，请在桌面端导入');
  },
  hwImportTemplate: async (): Promise<string> => {
    throw new Error('浏览器预览不能写文件，请在桌面端下载模板');
  },

  dashboardStats: async (): Promise<DashboardStats> => mockStats(loadMock()),

  /* 安全日志 */
  safetyLogList: async (from?: string, to?: string): Promise<SafetyLog[]> => {
    const db = loadMock();
    return db.logs
      .filter((l) => l.projectId === db.currentProjectId)
      .filter((l) => (!from || l.logDate >= from) && (!to || l.logDate <= to))
      .sort((a, b) => a.logDate.localeCompare(b.logDate));
  },
  safetyLogSave: async (input: SafetyLogInput): Promise<SafetyLog> => {
    const db = loadMock();
    const now = new Date().toISOString().slice(0, 10);
    const items = input.items.map((item, i) => ({ ...item, no: i + 1 }));
    const idx = db.logs.findIndex(
      (l) =>
        (input.id && l.id === input.id) ||
        (!input.id && l.projectId === input.projectId && l.logDate === input.logDate),
    );
    if (idx >= 0) {
      const next: SafetyLog = {
        ...db.logs[idx],
        ...input,
        items,
        updatedAt: now,
      } as SafetyLog;
      db.logs[idx] = next;
      saveMock(db);
      return next;
    }
    const created: SafetyLog = {
      ...(input as Omit<SafetyLog, 'id' | 'createdAt' | 'updatedAt'>),
      id: `log-${Date.now()}`,
      items,
      createdAt: now,
      updatedAt: now,
    };
    db.logs.push(created);
    saveMock(db);
    return created;
  },
  safetyLogDelete: async (id: string): Promise<void> => {
    const db = loadMock();
    db.logs = db.logs.filter((l) => l.id !== id);
    saveMock(db);
  },
  safetyLogExport: async (): Promise<string> => {
    throw new Error('浏览器预览不能生成 PDF，请在桌面端（Tauri）使用导出');
  },
  revealFile: async (): Promise<void> => {
    throw new Error('浏览器预览无法打开资源管理器');
  },
  backupInfo: async (): Promise<BackupInfo> => ({
    dbPath: '浏览器预览（无本地库）',
    backupsDir: '浏览器预览（无备份目录）',
    dbBytes: 0,
    photoBytes: 0,
    photoCount: 0,
    mediaBytes: 0,
    mediaCount: 0,
    backups: [],
  }),
  backupCreate: async (): Promise<BackupEntry> => {
    throw new Error('浏览器预览不能写本地文件');
  },
  backupDaily: async (): Promise<BackupEntry | null> => null,
  backupRestore: async (): Promise<void> => {
    throw new Error('浏览器预览不能恢复备份');
  },
  backupOpenDir: async (): Promise<string> => {
    throw new Error('浏览器预览无法打开资源管理器');
  },
  appRestart: async (): Promise<void> => {
    throw new Error('浏览器预览无法重启程序');
  },
  signatureList: async (): Promise<Signature[]> => {
    const db = loadMock();
    return db.signatures.filter((s) => s.projectId === db.currentProjectId);
  },
  signatureSave: async (input: SignatureInput): Promise<Signature> => {
    const db = loadMock();
    const existing = db.signatures.find(
      (s) => s.projectId === input.projectId && s.name === input.name,
    );
    const now = new Date().toISOString();
    if (existing) {
      existing.image = input.image;
      existing.updatedAt = now;
      saveMock(db);
      return existing;
    }
    const created: Signature = { id: `sig-${Date.now()}`, ...input, updatedAt: now };
    db.signatures.push(created);
    saveMock(db);
    return created;
  },
  signatureDelete: async (name: string): Promise<void> => {
    const db = loadMock();
    db.signatures = db.signatures.filter(
      (s) => !(s.projectId === db.currentProjectId && s.name === name),
    );
    saveMock(db);
  },

  /* ---------- 浏览器预览：违约处罚单（导出会抛错，数据仍可存） ---------- */

  /* 浏览器预览用的占位 Logo：桌面端内置的公司标准 Logo 在 Rust 侧，由 bootstrap 下发 */
  penaltyBootstrap: async (today: string): Promise<PenaltyBootstrap> => {
    const db = loadMock();
    const pid = db.currentProjectId;
    const penalties = (db.penalties ?? []).filter((p) => p.projectId === pid);
    const accounts = (db.penaltyAccounts ?? [])
      .filter((a) => a.projectId === pid)
      .slice()
      .sort((a, b) => a.sort - b.sort);
    const persons = db.persons.filter((p) => p.projectId === pid);
    const pick = (roles: string[]) => persons.find((p) => roles.includes(p.role))?.name ?? '';
    const prefix = `WY-AQ-${today.replace(/-/g, '')}-`;
    let next = 1;
    for (const p of penalties) {
      if (!p.serial.startsWith(prefix)) continue;
      const n = Number(p.serial.slice(prefix.length));
      if (Number.isFinite(n) && n >= next) next = n + 1;
    }
    return {
      config: {
        projectId: pid,
        logo: db.penaltyConfigs?.[pid] ?? '',
        header: (db.penaltyHeaders?.[pid] ?? '').trim() || MOCK_DEFAULT_HEADER,
      },
      defaultLogo: mockDefaultLogo(),
      accounts,
      units: db.crews.filter((c) => c.projectId === pid).map((c) => c.name),
      unitDetails: db.crews
        .filter((c) => c.projectId === pid)
        .map((c) => ({ name: c.name, kind: '班组', leader: c.leader, phone: c.phone })),
      manager: pick(['项目经理']),
      inspector: pick(['安全经理', '专职安全员']),
      nextSerial: `${prefix}${String(next).padStart(2, '0')}`,
      penalties: penalties
        .slice()
        .sort((a, b) => `${b.occurDate}${b.serial}`.localeCompare(`${a.occurDate}${a.serial}`)),
    };
  },

  penaltySave: async (input: PenaltyInput): Promise<Penalty> => {
    const db = loadMock();
    db.penalties = db.penalties ?? [];
    const now = new Date().toISOString();
    if (input.id) {
      const idx = db.penalties.findIndex((p) => p.id === input.id);
      if (idx < 0) throw new Error('这张处罚单已经被删掉了');
      const next: Penalty = {
        ...db.penalties[idx],
        ...input,
        id: input.id,
        serial: input.serial,
        updatedAt: now,
      };
      db.penalties[idx] = next;
      saveMock(db);
      return next;
    }
    const day = input.occurDate.replace(/-/g, '');
    const sameDay = db.penalties.filter((p) => p.projectId === input.projectId && p.serial.startsWith(`WY-AQ-${day}-`));
    const serial = input.serial || `WY-AQ-${day}-${String(sameDay.length + 1).padStart(2, '0')}`;
    const created: Penalty = {
      ...input,
      id: `pen-${Date.now()}`,
      serial,
      createdAt: now,
      updatedAt: now,
    };
    db.penalties.push(created);
    saveMock(db);
    return created;
  },

  penaltyDelete: async (id: string): Promise<void> => {
    const db = loadMock();
    db.penalties = (db.penalties ?? []).filter((p) => p.id !== id);
    saveMock(db);
  },

  penaltyExport: async (): Promise<string> => {
    throw new Error('浏览器预览不能生成 Word / PDF，请在桌面端（Tauri）使用导出');
  },

  penaltyAccountSave: async (input: PenaltyAccountInput): Promise<PenaltyAccount> => {
    const db = loadMock();
    db.penaltyAccounts = db.penaltyAccounts ?? [];
    const id = input.id ?? `pacc-${Date.now()}`;
    const sort = input.makeDefault
      ? Math.min(0, ...db.penaltyAccounts.map((a) => a.sort)) - 1
      : input.sort;
    const saved: PenaltyAccount = {
      id,
      projectId: input.projectId,
      accountName: input.accountName,
      accountNo: input.accountNo,
      bank: input.bank,
      sort,
    };
    const idx = db.penaltyAccounts.findIndex((a) => a.id === id);
    if (idx >= 0) db.penaltyAccounts[idx] = saved;
    else db.penaltyAccounts.push(saved);
    saveMock(db);
    return saved;
  },

  penaltyAccountDelete: async (id: string): Promise<void> => {
    const db = loadMock();
    db.penaltyAccounts = (db.penaltyAccounts ?? []).filter((a) => a.id !== id);
    saveMock(db);
  },

  penaltyConfigSave: async (logo: string, header?: string): Promise<PenaltyConfig> => {
    const db = loadMock();
    db.penaltyConfigs = { ...(db.penaltyConfigs ?? {}), [db.currentProjectId]: logo };
    db.penaltyHeaders = { ...(db.penaltyHeaders ?? {}), [db.currentProjectId]: header ?? '' };
    saveMock(db);
    const h = (header ?? '').trim();
    return {
      projectId: db.currentProjectId,
      logo,
      header: h || MOCK_DEFAULT_HEADER,
    };
  },

  /* ---------- 浏览器预览：检查记录（导出会抛错，数据仍可存） ---------- */

  inspectBootstrap: async (today: string): Promise<InspectionBootstrap> => {
    const db = loadMock();
    const pid = db.currentProjectId;
    const inspections = (db.inspections ?? []).filter((i) => i.projectId === pid);
    const persons = db.persons.filter((p) => p.projectId === pid);
    const pick = (roles: string[]) => persons.find((p) => roles.includes(p.role))?.name ?? '';
    const project = db.projects.find((p) => p.id === pid) ?? mockProject();
    const prefix = `JC-AQ-${today.replace(/-/g, '')}-`;
    let next = 1;
    for (const i of inspections) {
      if (!i.serial.startsWith(prefix)) continue;
      const n = Number(i.serial.slice(prefix.length));
      if (Number.isFinite(n) && n >= next) next = n + 1;
    }
    return {
      projectName: project.name,
      orgName:
        db.orgs.find((o) => o.projectId === pid && o.kind === '施工')?.name ??
        project.contractorOrg ??
        '',
      orgOptions: db.orgs.filter((o) => o.projectId === pid).map((o) => o.name),
      personOptions: persons.map((p) => p.name),
      manager: pick(['项目经理']),
      inspector: pick(['安全经理', '专职安全员']),
      issueDept: '安全监督管理部',
      locations: db.locations.filter((l) => l.projectId === pid).map((l) => l.name),
      nextSerial: `${prefix}${String(next).padStart(2, '0')}`,
      inspections: inspections
        .slice()
        .sort((a, b) => `${b.checkDate}${b.serial}`.localeCompare(`${a.checkDate}${a.serial}`)),
    };
  },

  inspectSave: async (input: InspectionInput): Promise<Inspection> => {
    const db = loadMock();
    db.inspections = db.inspections ?? [];
    const now = new Date().toISOString();
    const hazards = input.hazards.map((h, i) => ({
      ...h,
      id: h.id ?? `haz-${Date.now()}-${i}`,
      inspectionId: input.id ?? '',
      sort: i,
    }));
    if (input.id) {
      const idx = db.inspections.findIndex((i) => i.id === input.id);
      if (idx < 0) throw new Error('这条检查记录已经被删掉了');
      const next: Inspection = { ...db.inspections[idx], ...input, id: input.id, hazards, updatedAt: now };
      db.inspections[idx] = next;
      saveMock(db);
      return next;
    }
    const day = input.checkDate.replace(/-/g, '');
    const sameDay = db.inspections.filter(
      (i) => i.projectId === input.projectId && i.serial.startsWith(`JC-AQ-${day}-`),
    );
    const created: Inspection = {
      ...input,
      id: `ins-${Date.now()}`,
      serial: input.serial || `JC-AQ-${day}-${String(sameDay.length + 1).padStart(2, '0')}`,
      hazards: hazards.map((h) => ({ ...h, inspectionId: `ins-${Date.now()}` })),
      createdAt: now,
      updatedAt: now,
    };
    db.inspections.push(created);
    saveMock(db);
    return created;
  },

  inspectDelete: async (id: string): Promise<void> => {
    const db = loadMock();
    db.inspections = (db.inspections ?? []).filter((i) => i.id !== id);
    saveMock(db);
  },

  inspectExport: async (): Promise<string> => {
    throw new Error('浏览器预览不能生成 Word / PDF，请在桌面端（Tauri）使用导出');
  },

  inspectShareOut: async (): Promise<string> => {
    throw new Error('浏览器预览不能写文件，请在桌面端（Tauri）导出记录文件');
  },

  inspectShareIn: async (): Promise<Inspection> => {
    throw new Error('浏览器预览不能导入记录文件，请在桌面端（Tauri）使用');
  },

  /** 浏览器预览：把检查记录里的隐患摊平成台账（期限按检查日期 + 整改天数算） */
  hazardLedger: async (): Promise<HazardLedgerRow[]> => {
    const db = loadMock();
    const pid = db.currentProjectId;
    const addDays = (date: string, days: number): string => {
      const d = new Date(`${date}T00:00:00`);
      if (Number.isNaN(d.getTime())) return date;
      d.setDate(d.getDate() + Math.max(0, days));
      return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(
        d.getDate(),
      ).padStart(2, '0')}`;
    };
    const rows: HazardLedgerRow[] = [];
    for (const ins of db.inspections ?? []) {
      if (ins.projectId !== pid) continue;
      for (const h of ins.hazards) {
        rows.push({
          id: h.id,
          inspectionId: ins.id,
          serial: ins.serial,
          checkDate: ins.checkDate,
          checkTypes: ins.checkTypes ?? [],
          unit: (ins.respUnit || '').trim() || ins.orgName || '',
          location: h.location,
          detail: h.detail,
          deadline: addDays(ins.checkDate, ins.rectifyDays ?? 0),
          rectifyDays: ins.rectifyDays ?? 0,
          finePerItem: ins.finePerItem ?? 0,
          status: h.status ?? '',
          reviewDate: h.reviewDate ?? '',
          reviewNote: h.reviewNote ?? '',
          hasBefore: !!h.beforePhoto,
          hasAfter: !!h.afterPhoto,
          source: 'inspection',
          owner: '',
          measure: '',
          penaltyId: '',
          logId: '',
        });
      }
    }
    return rows.sort(
      (a, b) =>
        `${b.checkDate}${b.serial}`.localeCompare(`${a.checkDate}${a.serial}`) ||
        a.location.localeCompare(b.location),
    );
  },

  hazardReview: async (input: HazardReviewInput): Promise<HazardLedgerRow> => {
    const db = loadMock();
    for (const ins of db.inspections ?? []) {
      const h = ins.hazards.find((x) => x.id === input.id);
      if (!h) continue;
      h.status = input.status;
      h.reviewDate = input.reviewDate;
      h.reviewNote = input.reviewNote;
      saveMock(db);
      const rows = await mockApi.hazardLedger();
      const row = rows.find((r) => r.id === input.id);
      if (!row) break;
      return row;
    }
    throw new Error('这条隐患已经被删掉了');
  },

  /** 浏览器预览：把 mock 数据拼成同一套交换格式，方便对照字段 */
  basicExport: async (): Promise<string> => {
    const db = loadMock();
    const orgName = (id: string | null) => db.orgs.find((o) => o.id === id)?.name ?? '';
    const projects = db.projects.map((p) => ({
      code: p.code,
      name: p.name,
      category: p.category,
      address: p.address,
      ownerOrg: p.ownerOrg,
      contractorOrg: p.contractorOrg,
      supervisorOrg: p.supervisorOrg,
      startDate: p.startDate,
      endDate: p.endDate,
      status: p.status,
      buildArea: p.buildArea,
      investWan: p.investWan,
      permitNo: p.permitNo,
      archived: p.archived,
      surveyOrg: p.surveyOrg ?? '',
      designOrg: p.designOrg ?? '',
      unitCount: p.unitCount ?? 0,
      structureTypes: p.structureTypes ?? '',
      siteArea: p.siteArea ?? 0,
      safetyCost: p.safetyCost ?? 0,
      contractScope: p.contractScope ?? '',
      floorsAbove: p.floorsAbove ?? 0,
      floorsBelow: p.floorsBelow ?? 0,
      orgs: db.orgs
        .filter((o) => o.projectId === p.id)
        .map((o) => ({
          name: o.name,
          kind: o.kind,
          contact: o.contact,
          phone: o.phone,
          qualification: o.qualification,
          licenseNo: o.licenseNo,
          licenseExpire: o.licenseExpire,
          businessScope: o.businessScope,
        })),
      persons: db.persons
        .filter((x) => x.projectId === p.id)
        .map((x) => ({
          name: x.name,
          orgName: orgName(x.orgId),
          role: x.role,
          phone: x.phone,
          idCardNo: x.idCardNo,
          idAddress: x.idAddress,
          age: x.age,
          ethnicity: x.ethnicity,
          certType: x.certType,
          certNo: x.certNo,
          certExpire: x.certExpire,
          trade: x.trade,
          entryDate: x.entryDate,
          status: x.status,
        })),
      locations: db.locations
        .filter((l) => l.projectId === p.id)
        .map((l) => ({ path: l.name, kind: l.kind })),
      crews: db.crews
        .filter((c) => c.projectId === p.id)
        .map((c) => ({
          name: c.name,
          trade: c.trade,
          orgName: orgName(c.orgId),
          leader: c.leader,
          phone: c.phone,
          headcount: c.headcount,
          entryDate: c.entryDate,
          status: c.status,
        })),
    }));
    return JSON.stringify({ version: 1, note: '浏览器预览导出（部位只带名称）', projects }, null, 2);
  },
  basicExportFile: async (): Promise<string> => {
    throw new Error('浏览器预览不支持写文件，请在桌面端使用，或直接复制 JSON');
  },
  /** 浏览器预览不做真实导入，只校验 JSON 能否解析 */
  basicImport: async (json: string, dryRun: boolean): Promise<ImportReport> => {
    let parsed: { projects?: unknown[] };
    try {
      parsed = JSON.parse(json) as { projects?: unknown[] };
    } catch {
      throw new Error('JSON 解析失败，请检查格式');
    }
    return {
      dryRun,
      projectsCreated: 0,
      projectsUpdated: 0,
      orgsCreated: 0,
      orgsUpdated: 0,
      personsCreated: 0,
      personsUpdated: 0,
      crewsCreated: 0,
      crewsUpdated: 0,
      locationsCreated: 0,
      locationsMatched: 0,
      errors: [
        `浏览器预览只是校验格式：识别到 ${parsed.projects?.length ?? 0} 条工程，未写入任何数据。请在桌面端执行导入。`,
      ],
    };
  },

  /* 软件更新：预览环境不联网，只把「当前版本」演出来 */
  appVersion: async (): Promise<string> => '0.1.2',
  updateCheck: async (): Promise<UpdateInfo> => ({
    current: '0.1.2',
    latest: null,
    has_update: false,
    note: '浏览器预览不联网，检查更新请在桌面端使用',
  }),
  updateDownload: async (): Promise<UpdateDownloadResult> => {
    throw new Error('浏览器预览不支持下载更新包，请在桌面端操作');
  },
  updateApply: async (): Promise<UpdateApplyResult> => {
    throw new Error('浏览器预览不支持覆盖更新，请在桌面端操作');
  },
};

export { mockApi };
