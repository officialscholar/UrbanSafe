/** 基础数据共用常量：页签、单位类别、班组工种、岗位、证件类型、状态。
 *  从这里改选项，五个页签的表单和筛选会一起跟着变，不用满文件找。 */

export type Tab = 'project' | 'org' | 'crew' | 'person' | 'location' | 'hazard' | 'orgchart';

export const TABS: { id: Tab; label: string }[] = [
  { id: 'project', label: '工程档案' },
  { id: 'org', label: '参建单位' },
  { id: 'crew', label: '作业班组' },
  { id: 'person', label: '人员台账' },
  { id: 'location', label: '部位树' },
  { id: 'hazard', label: '危大工程' },
  { id: 'orgchart', label: '机构图' },
];

export const ORG_KINDS = ['建设', '勘察', '设计', '施工', '监理', '分包', '租赁', '检测', '供应', '维保'];
export const LOC_KINDS = ['单体', '楼层', '部位', '区域'];

/** 工种类别 → 班组名，现场基本就这么叫；人员台账一线作业人员的「工种」也取这套 */
export const CREW_TRADE_GROUPS: { group: string; trades: string[] }[] = [
  { group: '土建', trades: ['土建', '木工', '钢筋工', '混凝土工', '砌筑工', '抹灰工', '镶贴（瓦工）', '架子工', '防水工', '涂料/油漆'] },
  { group: '钢结构 / 幕墙', trades: ['钢结构安装', '幕墙'] },
  { group: '安装', trades: ['电工', '焊工', '管道工', '通风工', '水暖工', '保温工', '机电'] },
  { group: '机械', trades: ['塔吊司机', '信号司索工', '起重（塔吊/信号）', '施工升降机司机', '机械维修工'] },
  { group: '土方 / 其他', trades: ['土方开挖', '普工', '杂工', '保洁', '绿化'] },
];

export const CREW_TRADES = CREW_TRADE_GROUPS.flatMap((g) => g.trades);
export const CREW_STATUS = ['在场', '退场'];

/** 人员分两大类：管理人员走「专业」，一线作业人员走「工种」 */
export type PersonCategory = 'manage' | 'worker';

export const PERSON_CATEGORY_LABEL: Record<PersonCategory, string> = {
  manage: '管理人员',
  worker: '一线作业人员',
};

/** 岗位按类别分组：顺序即人员台账默认的分组顺序 */
export const PERSON_ROLE_GROUPS: { group: string; category: PersonCategory; roles: string[] }[] = [
  {
    group: '项目管理层',
    category: 'manage',
    roles: [
      '项目经理', '项目副经理', '执行经理', '施工经理', '现场经理', '技术负责人', '质量总监', '安全总监', '安全经理', '专职安全员',
      '施工员', '质量员', '测量员', '试验员', '预算员',
      '资料员', '材料员', '机械员', '劳务员', '劳务负责人', '标准员',
    ],
  },
  {
    group: '监理 / 建设方',
    category: 'manage',
    roles: ['总监理工程师', '专业监理工程师', '监理员', '建设单位代表'],
  },
  {
    group: '一线作业人员',
    category: 'worker',
    roles: ['班组长', '特种作业人员', '作业人员'],
  },
];

export const PERSON_ROLE_GROUPS_FLAT = PERSON_ROLE_GROUPS.flatMap((g) => g.roles);

/** 管理人员的「专业」预设：按管理条线归组 */
export const MANAGE_SPECIALTY_GROUPS: { group: string; items: string[] }[] = [
  { group: '土建', items: ['土建', '结构', '建筑', '测量', '试验', '土方'] },
  { group: '安装', items: ['电气', '给排水', '暖通', '管道', '焊接', '机电'] },
  { group: '管理', items: ['安全管理', '技术管理', '质量管理', '资料管理', '造价', '材料', '机械', '劳务', '监理'] },
];

export const MANAGE_SPECIALTIES = MANAGE_SPECIALTY_GROUPS.flatMap((g) => g.items);

/** 旧数据里被当成岗位填的工种（v14 之前岗位下拉里混着木工、钢筋工等），归到一线 */
const LEGACY_WORKER_ROLES = ['特种作业人员', '作业人员', '班组长'];

/** 由岗位推断人员类别：岗位没填时返回 undefined，界面按「未分类」处理 */
export const personCategoryOfRole = (role: string | undefined): PersonCategory | undefined => {
  const r = (role ?? '').trim();
  if (!r) return undefined;
  const hit = PERSON_ROLE_GROUPS.find((g) => g.roles.includes(r));
  if (hit) return hit.category;
  if (LEGACY_WORKER_ROLES.includes(r) || CREW_TRADES.includes(r)) return 'worker';
  // 其余（工程部经理、总工等旧值）按管理人员算，不会丢人
  return 'manage';
};

/** 「工种/专业」候选：管理岗给专业，一线岗给工种；岗位未分类时两套合并 */
export const tradeOptionsForRole = (role: string | undefined): { group: string; items: string[] }[] => {
  const cat = personCategoryOfRole(role);
  if (cat === 'worker') return CREW_TRADE_GROUPS.map((g) => ({ group: g.group, items: g.trades }));
  if (cat === 'manage') return MANAGE_SPECIALTY_GROUPS;
  return [
    ...MANAGE_SPECIALTY_GROUPS,
    ...CREW_TRADE_GROUPS.map((g) => ({ group: `工种·${g.group}`, items: g.trades })),
  ];
};

/** 「工种/专业」字段名跟着岗位类别走 */
export const tradeFieldLabel = (role: string | undefined): string =>
  personCategoryOfRole(role) === 'worker' ? '工种' : '专业 / 工种';

export const ETHNICITIES = [
  '汉族', '蒙古族', '回族', '藏族', '维吾尔族', '苗族', '彝族', '壮族', '布依族', '朝鲜族',
  '满族', '侗族', '瑶族', '白族', '土家族', '哈尼族', '哈萨克族', '傣族', '黎族', '傈僳族',
  '佤族', '畲族', '高山族', '拉祜族', '水族', '东乡族', '纳西族', '景颇族', '柯尔克孜族',
  '土族', '达斡尔族', '仫佬族', '羌族', '布朗族', '撒拉族', '毛南族', '仡佬族', '锡伯族',
  '阿昌族', '普米族', '塔吉克族', '怒族', '乌孜别克族', '俄罗斯族', '鄂温克族', '德昂族',
  '保安族', '裕固族', '京族', '塔塔尔族', '独龙族', '鄂伦春族', '赫哲族', '门巴族',
  '珞巴族', '基诺族',
];

/** 单位在台账里的固定顺序：建设 → 监理 → 施工 → 分包 → … → 供应 → 维保 */
const ORG_KIND_WEIGHT: Record<string, number> = {
  建设: 0,
  监理: 1,
  施工: 2,
  分包: 3,
  勘察: 4,
  设计: 5,
  租赁: 6,
  检测: 7,
  供应: 8,
  维保: 9,
};

export const orgKindWeight = (kind: string | undefined): number =>
  ORG_KIND_WEIGHT[kind ?? ''] ?? 10;

export const CERT_TYPES = [
  '安全生产考核合格证（A证）',
  '安全生产考核合格证（B证）',
  '安全生产考核合格证（C证）',
  '特种作业操作证（低压电工）',
  '特种作业操作证（焊接与热切割）',
  '特种作业操作证（高处作业）',
  '特种作业操作证（起重机械）',
  '一级建造师',
  '注册监理工程师',
  '岗位证书',
  '其他',
];

export const PERSON_STATUS = ['在场', '退场'];
export const PROJECT_STATUS = ['在建', '停工', '竣工', '已结算'];