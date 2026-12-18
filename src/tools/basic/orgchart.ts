/** 组织机构图：模型 + 排版引擎（纯函数，不碰 DOM）。
 *
 *  三张图共用这套几何：预览、PDF（打印 HTML）、PNG（canvas）、Word（内嵌 PNG）
 *  都从这里拿已经算好位置与换行的盒子，避免四路各排一遍、互相不一致。
 *
 *  单位统一用毫米（mm），打印坐标直接落到 A4 横 297×210 上；
 *  画布渲染时再按 px/mm 放大，字级用 pt 换算，两边观感一致。
 */

import type { Crew, Org, OrgDept, OrgPost, OrgStructure, Person } from '@/core/types';
import { PERSON_ROLE_GROUPS } from './constants';

/* ============================ 配置 ============================ */

export type ChartKind = 'project' | 'safety' | 'leading';

/** 部门：既能按岗位归口（roles），也能直接点名挂人（persons，存人员 id，点名优先） */
export type Dept = { id: string; name: string; roles: string[]; persons?: string[] };

export type ChartConfig = {
  /** 项目组织机构图的部门层：可增删、可改名、岗位归口可调 */
  departments: Dept[];
  /** 未归口岗位兜底框的名字，空串则不画 */
  orphanName: string;
  sheetNo: Record<ChartKind, string>;
  preparedBy: string;
  reviewedBy: string;
  /** YYYY-MM-DD */
  date: string;
  showVacant: boolean;
  showPhone: boolean;
  /** 班组框里带一句「所属：XX 公司」 */
  showCrewOrg: boolean;
  /** 部门框里列成员姓名（默认列）；关掉只留「负责人 + N 人」，图更矮更整齐 */
  showDeptMembers?: boolean;
  /** 主题（皮肤）id，默认 steel */
  skin?: SkinId;
  /** 显示电话的节点：chief（项目经理）/ ownerRep（建设单位代表）/ supervisor（总监理工程师） */
  phoneOn?: string[];
  /** 图一顶部「单位层」：建设单位 / 施工总承包单位 / 监理单位三个框一起显隐，默认显示。
   *  老存档里的 showOwner / showSupervisor / showContractor 不再分别生效，只为兼容保留。 */
  showUnits?: boolean;
  showOwner?: boolean;
  showSupervisor?: boolean;
  showContractor?: boolean;
  /** 「项目经理部」/「项目监理部」只是人员归口容器，**一律不画**：
 *  班子成员有岗位框、监理人员列在「监理单位」框的明细里，再画一层只会重复。
 *  两个字段保留只为兼容老存档（老配置里可能有），图一不再读。 */
  pmDeptShown?: boolean;
  supDeptShown?: boolean;
  /** 手动隐藏的节点 id（dept:xxx / post:xxx），可随时在图面设置里恢复 */
  hiddenNodes?: string[];
  /** 第二层岗位框的显示顺序（框 id：prod / site / exec / tech / quality / safety） */
  roleOrder?: string[];
  /** 领导小组副组长顺序（按岗位名） */
  deputyOrder?: string[];
};

/* ============================ 主题（皮肤） ============================ */

export type SkinId = 'steel' | 'navy' | 'graphite' | 'midnight' | 'cinnabar';

/** 一套皮肤只决定「长什么样」，不碰几何：换主题不动一个坐标。
 *  节点的层级靠色条区分（bar），底色统一，比每框一块淡彩更商务。 */
export type ChartSkin = {
  id: SkinId;
  name: string;
  desc: string;
  /** 纸面底色 */
  page: string;
  title: string;
  subtitle: string;
  boxBg: string;
  border: string;
  item: string;
  muted: string;
  line: string;
  bar: Record<BoxTone, string>;
  barSide: 'top' | 'left';
  /** 色条粗细 mm */
  barW: number;
  /** 节点圆角 mm，0.8 ≈ 直角公文风 */
  radius: number;
  /** 图名下方一道细分割线 */
  rule: boolean;
  ruleColor: string;
};

export const SKINS: Record<SkinId, ChartSkin> = {
  steel: {
    id: 'steel',
    name: '钢蓝',
    desc: '浅色 · 现代商务',
    page: '#FFFFFF',
    title: '#1C1C1E',
    subtitle: '#6E6E73',
    boxBg: '#FFFFFF',
    border: '#E3E6EC',
    item: '#3A3A3C',
    muted: '#8E8E93',
    line: '#C7C7CC',
    bar: { blue: '#2F6FED', red: '#D64545', orange: '#E8A33D', gray: '#A9ADB5' },
    barSide: 'top',
    barW: 1.1,
    radius: 2,
    rule: false,
    ruleColor: '#E3E6EC',
  },
  navy: {
    id: 'navy',
    name: '藏青',
    desc: '浅色 · 公文正式',
    page: '#FFFFFF',
    title: '#16324F',
    subtitle: '#5C6B7A',
    boxBg: '#FAFBFD',
    border: '#C9D3DF',
    item: '#2B3A47',
    muted: '#7C8896',
    line: '#9FB0C0',
    bar: { blue: '#16324F', red: '#A63A32', orange: '#C08B3E', gray: '#8C97A3' },
    barSide: 'left',
    barW: 1.6,
    radius: 0.8,
    rule: true,
    ruleColor: '#16324F',
  },
  graphite: {
    id: 'graphite',
    name: '石墨',
    desc: '浅色 · 极简单色',
    page: '#FFFFFF',
    title: '#1C1C1E',
    subtitle: '#8E8E93',
    boxBg: '#FFFFFF',
    border: '#E5E5EA',
    item: '#48484A',
    muted: '#A1A1A6',
    line: '#D1D1D6',
    bar: { blue: '#3A3A3C', red: '#3A3A3C', orange: '#6E6E73', gray: '#C7C7CC' },
    barSide: 'top',
    barW: 0.7,
    radius: 1.2,
    rule: true,
    ruleColor: '#D1D1D6',
  },
  midnight: {
    id: 'midnight',
    name: '夜幕',
    desc: '深色 · 沉稳',
    page: '#14161B',
    title: '#F5F6F8',
    subtitle: '#9AA1AE',
    boxBg: '#232833',
    border: '#3B4250',
    item: '#D9DEE7',
    muted: '#7E8794',
    line: '#4A5260',
    bar: { blue: '#4C8DFF', red: '#FF6B6B', orange: '#F0B429', gray: '#5A6272' },
    barSide: 'top',
    barW: 1.3,
    radius: 2.4,
    rule: false,
    ruleColor: '#343A45',
  },
  cinnabar: {
    id: 'cinnabar',
    name: '朱砂',
    desc: '中式 · 米纸红线',
    page: '#F7F2E9',
    title: '#8C2F21',
    subtitle: '#7A6F60',
    boxBg: '#FFFDF8',
    border: '#D8C4AE',
    item: '#463D33',
    muted: '#A79880',
    line: '#C9B49C',
    /* 顶部一条红脊，像正式表格的表头线；直角 + 米纸，比左色条更贴公文气质 */
    bar: { blue: '#A63A2C', red: '#84281C', orange: '#B5883F', gray: '#B9A894' },
    barSide: 'top',
    barW: 1,
    radius: 0.8,
    rule: true,
    ruleColor: '#C9A227',
  },
};

export const SKIN_LIST: ChartSkin[] = [
  SKINS.steel,
  SKINS.navy,
  SKINS.graphite,
  SKINS.midnight,
  SKINS.cinnabar,
];

/** 主题 id → 皮肤；老存档没有这个字段时用钢蓝 */
export const skinOf = (id?: string | null): ChartSkin =>
  (id && SKINS[id as SkinId]) || SKINS.steel;

export const CHART_TITLE: Record<ChartKind, string> = {
  project: '项目组织机构图',
  safety: '安全生产组织机构图',
  leading: '安全生产领导小组组织机构图',
};

export const DEFAULT_SHEET_NO: Record<ChartKind, string> = {
  project: 'US-JG-01',
  safety: 'US-JG-02',
  leading: 'US-JG-03',
};

/** 默认六个部门：按项目部常见条线分，用户可以整条删、改名、把岗位挪走 */
export const DEFAULT_DEPARTMENTS: Dept[] = [
  { id: 'd-eng', name: '工程技术部', roles: ['施工员', '测量员', '试验员', '标准员'] },
  { id: 'd-qua', name: '质量部', roles: ['质量员'] },
  { id: 'd-saf', name: '安全部', roles: ['安全经理', '专职安全员'] },
  { id: 'd-mat', name: '物资设备部', roles: ['材料员', '机械员'] },
  { id: 'd-biz', name: '商务合同部', roles: ['预算员'] },
  { id: 'd-off', name: '综合办公室', roles: ['资料员', '劳务员', '劳务负责人'] },
];

export const defaultConfig = (date: string): ChartConfig => ({
  departments: DEFAULT_DEPARTMENTS.map((d) => ({ ...d, roles: [...d.roles] })),
  orphanName: '其他岗位',
  sheetNo: { ...DEFAULT_SHEET_NO },
  preparedBy: '',
  reviewedBy: '',
  date,
  showVacant: true,
  showPhone: false,
  showCrewOrg: false,
  showUnits: true,
  skin: 'steel',
  phoneOn: [],
  pmDeptShown: false,
  supDeptShown: false,
  hiddenNodes: [],
});

/* ============================ 模型 ============================ */

export type Member = { id?: string; name: string; role: string; phone: string; concurrent?: boolean };

export type BoxTone = 'blue' | 'red' | 'orange' | 'gray';

export type Box = {
  id: string;
  /** 岗位名 / 部门名 / 框名 */
  title: string;
  /** 标题右侧的小字：人数、分管、职责 */
  sub?: string;
  /** 一行一个人名；部门框里直接写「岗位 姓名」 */
  items: string[];
  /** 宽框（成员、班组、办公室）占满可印宽 */
  wide?: boolean;
  /** 宽框分几栏排 items */
  cols?: number;
  vacant?: boolean;
  tone: BoxTone;
  /** 点框时弹出的明细 */
  members: Member[];
  note?: string;
  /** 单位层的槽位：左（建设）/ 中（总包）/ 右（监理）。中间那块与项目经理框居中对齐 */
  slot?: 'left' | 'center' | 'right';
};

export type ChartModel = {
  kind: ChartKind;
  title: string;
  subtitle: string;
  levels: {
    boxes: Box[];
    /** 该层是「链式」单框（领导小组的成员/办公室） */
    chain?: boolean;
    /** 三槽位层：三块等宽等高、中间居中对齐上下，左右用单向箭头指中间。
     *  units = 单位层（图一最上面），people = 代表 / 项目经理 / 总监那一层 */
    kind?: 'units' | 'people' | 'lead';
    /** 中间留一个框宽的空档，框分左右两组：给上一层的单框留一条竖着穿下来的通道 */
    gap?: boolean;
  }[];
};

/** 同一层节点可调顺序：按 order 里的 id 排，没列到的保持原相对次序排在后面 */
const orderBoxes = (boxes: Box[], order?: string[]): Box[] => {
  if (!order || !order.length) return boxes;
  const idx = (id: string) => {
    const i = order.indexOf(id);
    return i < 0 ? order.length + boxes.findIndex((b) => b.id === id) : i;
  };
  return [...boxes].sort((a, b) => idx(a.id) - idx(b.id));
};

const rolePeople = (persons: Person[], roles: string[]): Person[] =>
  persons.filter((p) => roles.includes((p.role ?? '').trim()));

const memberOf = (p: Person, withRole = false): Member => ({
  id: p.id,
  name: p.name,
  role: withRole ? p.role : p.role,
  phone: p.phone ?? '',
});

/** 同名同姓去重（一人多岗时同一个名字只占一个位置，标「兼」） */
const dedupe = (list: Member[]): Member[] => {
  const seen = new Map<string, Member>();
  list.forEach((m) => {
    const key = m.name.trim();
    if (!key) return;
    const hit = seen.get(key);
    if (hit) hit.concurrent = true;
    else seen.set(key, { ...m });
  });
  return [...seen.values()];
};

const personBox = (
  id: string,
  title: string,
  people: Person[],
  tone: BoxTone,
  opts: { sub?: string; withRole?: boolean; vacantTitle?: string } = {},
): Box => {
  const members = dedupe(people.map((p) => memberOf(p, opts.withRole)));
  const items = members.map((m) =>
    opts.withRole && m.role && m.role !== title
      ? `${m.name}（${m.role}${m.concurrent ? '·兼' : ''}）`
      : `${m.name}${m.concurrent ? '（兼）' : ''}`,
  );
  return {
    id,
    title,
    sub: opts.sub,
    items,
    tone,
    vacant: members.length === 0,
    members,
  };
};

/** 部门框的人 = 归口部门写了本部门的人（优先）+ 点名挂进来的人 + 岗位归口的人，一人在图上只出现一次 */
const deptBox = (
  dep: Dept,
  persons: Person[],
  tone: BoxTone,
  pinnedElsewhere: Set<string>,
): Box => {
  const pinned = new Set(dep.persons ?? []);
  const deptOf = (p: Person) => (p.dept ?? '').trim();
  const byDept = persons.filter((p) => deptOf(p) === dep.name.trim());
  const byPin = persons.filter((p) => pinned.has(p.id) && !byDept.includes(p));
  const byRole = rolePeople(
    persons.filter((p) => !pinnedElsewhere.has(p.id) && !deptOf(p)),
    dep.roles,
  );
  const members = dedupe([...byDept, ...byPin, ...byRole].map((p) => memberOf(p, true)));
  const items = members.map((m) => `${m.name}${m.concurrent ? '（兼）' : ''}`);
  return {
    id: `dept:${dep.id}`,
    title: dep.name,
    sub: members.length ? `${members.length} 人` : undefined,
    items,
    tone,
    vacant: members.length === 0,
    members,
  };
};

/** 部门框（部门表口径）：人 = 显式归口本部门的人 + 本部门岗位对应的人；
 *  部门负责人（岗位 = 本部门 leader 岗位的人）排第一行并标「负责人」。 */
const deptBoxOf = (dep: OrgDept, people: Person[], showMembers = true): Box => {
  const headPost = dep.posts.find((p) => p.leader)?.name.trim() ?? '';
  const head = headPost ? people.filter((p) => (p.role ?? '').trim() === headPost) : [];
  const rest = people.filter((p) => !head.includes(p));
  const members = dedupe([...head, ...rest].map((p) => memberOf(p, true)));
  const isHead = (m: Member) => !!headPost && (m.role ?? '').trim() === headPost;
  /* 关掉「部门成员」时连负责人一起收起：负责人也是部门成员，
     只留「部门名 + N 人」的骨架框，八个部门才排得齐 */
  const listed = showMembers ? members : [];
  const items = listed.map((m) =>
    isHead(m)
      ? `负责人　${m.name}${m.concurrent ? '（兼）' : ''}`
      : `${m.name}${m.concurrent ? '（兼）' : ''}`,
  );
  return {
    id: `dept:${dep.id}`,
    title: dep.name,
    sub: members.length ? `${members.length} 人` : undefined,
    items,
    // 人多时两栏，撑高会把整张图挤出纸面
    cols: members.length > 6 ? 2 : 1,
    tone: 'blue',
    vacant: members.length === 0,
    members,
  };
};

/** 岗位下拉的候选：机构图建了部门 / 岗位表就按图上那套分组（正职 / 副职 / 班子成员 / 各部门），
 *  一个岗位都没有时退回台账固定清单。台账与机构图共用这一份，图上没有的岗位就不会被选中，
 *  也就不会出现「台账里加了一个人、图上哪儿都找不到」的情况。 */
export const roleOptionsFrom = (
  structure?: OrgStructure | null,
): { group: string; roles: string[] }[] => {
  const posts = structure ? allPosts(structure) : [];
  if (!structure || !posts.length) {
    return PERSON_ROLE_GROUPS.map((g) => ({ group: g.group, roles: [...g.roles] }));
  }
  const out: { group: string; roles: string[] }[] = [];
  /* 一个岗位只出现一次：先占位的组优先（正职 → 副职 → 班子 → 部门 → 建设监理 → 一线） */
  const seen = new Set<string>();
  const push = (group: string, roles: string[]) => {
    const clean: string[] = [];
    roles.forEach((r) => {
      const n = (r ?? '').trim();
      if (n && !seen.has(n)) {
        seen.add(n);
        clean.push(n);
      }
    });
    if (clean.length) out.push({ group, roles: clean });
  };
  const byLevel = (lv: number) =>
    posts
      .filter((p) => p.level === lv)
      .sort((a, b) => a.sortNo - b.sortNo)
      .map((p) => p.name);
  push('正职', byLevel(1));
  push('副职', byLevel(2));
  push('班子成员', byLevel(3));
  structure.departments.forEach((d) => {
    const name = d.name.trim();
    // 项目经理部只是班子成员的归口容器，岗位已在上面三层列过
    if (name === '项目经理部') return;
    push(`部门 · ${name}`, d.posts.map((p) => p.name));
  });
  // 建设单位 / 监理单位的人挂在参建单位上，不属于任何部门，固定留着这两类岗位
  push('建设 / 监理', ['建设单位代表', '总监理工程师', '专业监理工程师', '监理员']);
  push(
    '一线作业人员',
    PERSON_ROLE_GROUPS.find((g) => g.category === 'worker')?.roles ?? ['班组长', '特种作业人员', '作业人员'],
  );
  return out;
};

/** 把在册人员分到各部门：先认归口 id / 名字，再按部门岗位名兜底，一人只进一个部门框 */
export const assignDeptPeople = (
  depts: OrgDept[],
  persons: Person[],
  structure?: OrgStructure | null,
): Map<string, Person[]> => {
  const out = new Map<string, Person[]>(depts.map((d) => [d.id, []]));
  const taken = new Set<string>();
  const push = (id: string, p: Person) => {
    if (taken.has(p.id)) return;
    taken.add(p.id);
    out.get(id)!.push(p);
  };
  // 第一轮：显式归口（dept_id 优先，其次老的部门名字列）
  depts.forEach((d) =>
    persons.forEach((p) => {
      if ((p.deptId ?? '') === d.id) push(d.id, p);
    }),
  );
  depts.forEach((d) =>
    persons.forEach((p) => {
      if (!(p.deptId ?? '') && (p.dept ?? '').trim() === d.name.trim()) push(d.id, p);
    }),
  );
  // 第二轮：岗位归属（部门下挂了同名岗位，就算本部门的人）。
  // 归口部门名对不上任何现存部门（部门被删/改名）时也算「没归口」，让他按岗位回到该在的框，
  // 否则这个人会在图上彻底消失。
  const deptNames = new Set(depts.map((d) => d.name.trim()));
  depts.forEach((d) => {
    const names = new Set(d.posts.map((x) => x.name.trim()));
    persons.forEach((p) => {
      const byName = (p.dept ?? '').trim();
      const loose = !(p.deptId ?? '') && (!byName || !deptNames.has(byName));
      if (loose && names.has((p.role ?? '').trim())) push(d.id, p);
    });
  });
  // 第三轮：监理 / 建设方的人归「项目监理部」，班子成员归「项目经理部」（都没有就不管）
  const sup = depts.find((d) => d.name.trim() === '项目监理部');
  if (sup) {
    const supRoles = new Set([
      ...(PERSON_ROLE_GROUPS.find((g) => g.group === '监理 / 建设方')?.roles ?? []),
      ...sup.posts.map((p) => p.name.trim()),
    ]);
    persons.forEach((p) => {
      if ((p.deptId ?? '') || (p.dept ?? '').trim()) return;
      if (supRoles.has((p.role ?? '').trim())) push(sup.id, p);
    });
  }
  const pmDept = depts.find((d) => d.name.trim() === '项目经理部');
  if (pmDept && structure) {
    const boardRoles = new Set(
      allPosts(structure)
        .filter((p) => p.level < 4)
        .map((p) => p.name.trim()),
    );
    persons.forEach((p) => {
      if ((p.deptId ?? '') || (p.dept ?? '').trim()) return;
      if (boardRoles.has((p.role ?? '').trim())) push(pmDept.id, p);
    });
  }
  return out;
};

/** 部门表的岗位全都在部门里，取一张扁平表（画图、换位都要用） */
export const allPosts = (structure: OrgStructure): OrgPost[] => [
  ...structure.posts,
  ...structure.departments.flatMap((d) => d.posts),
];

const crewBox = (
  id: string,
  title: string,
  crews: Crew[],
  orgName: (id: string | null) => string,
  cfg: ChartConfig,
  tone: BoxTone,
): Box => {
  const items = crews.map((c) => {
    const bits = [c.name, `${c.headcount || 0} 人`, c.leader ? `组长 ${c.leader}` : ''].filter(Boolean);
    const line = bits.join(' · ');
    const org = cfg.showCrewOrg ? orgName(c.orgId) : '';
    return org ? `${line}（${org}）` : line;
  });
  return {
    id,
    title,
    sub: crews.length ? `${crews.length} 个班组 / ${crews.reduce((n, c) => n + (c.headcount || 0), 0)} 人` : undefined,
    items,
    wide: true,
    cols: crews.length > 8 ? 3 : 2,
    tone,
    vacant: crews.length === 0,
    members: crews.map((c) => ({ name: c.leader || c.name, role: '班组长', phone: c.phone ?? '' })),
  };
};

/* ---------------- 图一：项目组织机构图 ---------------- */

export function buildProjectChart(
  persons: Person[],
  crews: Crew[],
  orgs: Org[],
  cfg: ChartConfig,
  projectName: string,
  contractor: string,
  structure?: OrgStructure | null,
): ChartModel {
  const alive = persons.filter((p) => (p.status ?? '在场') !== '退场');
  const crewOrgName = (id: string | null) => orgs.find((o) => o.id === id)?.name ?? '';
  const crewsBox = () =>
    crewBox('crews', '作业班组', crews.filter((c) => (c.status ?? '在场') !== '退场'), crewOrgName, cfg, 'blue');

  /* 部门表口径（v22）：层级 1 / 2 / 3 各画一层，班组下按部门成框。
     缺层不占位：哪一层没有人、或者整层被隐藏，这一层直接从 levels 里拿掉，连线自动接到下一层。 */
  if (structure && (structure.departments.length || structure.posts.length)) {
    const posts = allPosts(structure);
    const bySortNo = (a: OrgPost, b: OrgPost) => a.sortNo - b.sortNo;
    const hidden = new Set(cfg.hiddenNodes ?? []);
    const keep = (id: string) => !hidden.has(id);
    const l1 = posts.filter((p) => p.level === 1).sort(bySortNo).filter((p) => keep(`post:${p.id}`));
    const l2 = posts.filter((p) => p.level === 2).sort(bySortNo).filter((p) => keep(`post:${p.id}`));
    const l3 = posts.filter((p) => p.level === 3).sort(bySortNo).filter((p) => keep(`post:${p.id}`));
    const postBox = (post: OrgPost): Box =>
      personBox(`post:${post.id}`, post.name, rolePeople(alive, [post.name]), 'blue');

    const deptPeople = assignDeptPeople(structure.departments, alive, structure);
    /* 真的画出来的部门：项目经理部 / 项目监理部只是人员归口容器，一律不画；
       被「隐藏节点」收起的部门同理。这些部门的人不算「已安置」，
       班子成员靠上面的岗位框、监理靠「监理单位」框的明细，其余落到「其他岗位」。 */
    const deptDrawn = (d: OrgDept) => {
      if (!keep(`dept:${d.id}`)) return false;
      const n = d.name.trim();
      if (n === '项目经理部' || n === '项目监理部') return false;
      // 建设单位 / 监理单位这类归口部门：人已经画在单位框和第二层的代表节点上
      return !isUnitDept(n);
    };
    const placed = new Set<string>();
    deptPeople.forEach((list, id) => {
      const dep = structure.departments.find((d) => d.id === id);
      if (dep && deptDrawn(dep)) list.forEach((p) => placed.add(p.id));
    });

    const skipRoles = new Set([
      ...posts.filter((p) => p.level < 4).map((p) => p.name.trim()),
      ...(PERSON_ROLE_GROUPS.find((g) => g.group === '监理 / 建设方')?.roles ?? []),
      ...(PERSON_ROLE_GROUPS.find((g) => g.group === '一线作业人员')?.roles ?? []),
    ]);
    const orphans = alive.filter((p) => {
      if (placed.has(p.id)) return false;
      const r = (p.role ?? '').trim();
      return r && !skipRoles.has(r);
    });

    /** 甲方的两个组织：建设单位、施工总承包单位、监理单位同在第一层。
 *  框里只写单位名（+ 联系人），人员明细点开可见；把每个人名都铺上去会挤成一堵墙。 */
    const unitBox = (id: string, title: string, unitKind: string, roles: string[]): Box | null => {
      const units = orgs.filter((o) => (o.kind ?? '').trim().includes(unitKind));
      const unitIds = new Set(units.map((u) => u.id));
      const people = alive.filter(
        (p) => unitIds.has((p.orgId ?? '') as string) || roles.includes((p.role ?? '').trim()),
      );
      if (!units.length && !people.length) return null;
      const members = dedupe(people.map((p) => memberOf(p, true)));
      // 单位框只写单位名：默认不铺人员，联系人等明细点框看
      const items = units.map((u) => u.name.trim()).filter(Boolean);
      return {
        id,
        title,
        items,
        sub: units.length > 1 ? `${units.length} 家` : undefined,
        tone: 'gray',
        vacant: items.length === 0,
        members,
      };
    };

    const depts = structure.departments.filter(deptDrawn);

    const levels: ChartModel['levels'] = [];

    /* 单位层：建设 / 施工总承包 / 监理 三块并排，站在项目经理**上面一层**。
       总包是我们自己的公司，放中间，下面挂项目经理；业主与监理在左右两侧，
       各用一根单向箭头指向总包（合同关系：业主发包、监理受业主委托，都归到总包这一侧）。
       三块一起显隐、一起不画人员姓名，只写单位名。 */
    const units: Box[] = [];
    if (cfg.showUnits !== false) {
      const owner = unitBox('owner', '建设单位', '建设', ['建设单位代表']);
      if (owner) units.push({ ...owner, slot: 'left' });
      /* kind 只认「施工」，分包 / 租赁 / 供应不算 */
      const gc = unitBox('contractor', '施工总承包单位', '施工', []);
      if (gc) units.push({ ...gc, slot: 'center' });
      const sup = unitBox('supervisor', '监理单位', '监理', ['总监理工程师', '专业监理工程师', '监理员']);
      if (sup) units.push({ ...sup, slot: 'right' });
    }
    if (units.length) levels.push({ boxes: units, kind: 'units' });

    /* 第二层：建设单位代表 / 项目经理 / 总监理工程师 三人站在同一层，
       左右两位各用一根单向箭头指向项目经理（业主、监理对项目负责人的指令线）。
       三个节点可以分别选择是否显示电话（图面设置里的三个电话开关）。 */
    const l1Boxes = l1.map(postBox);
    const phoneOn = new Set(cfg.phoneOn ?? []);
    /** 在姓名下面补一行电话；items 与 members 一一对应（personBox 保证） */
    const withPhoneRow = (b: Box, on: boolean): Box => {
      if (!on || !b.members.length) return b;
      const items: string[] = [];
      b.items.forEach((line, i) => {
        items.push(line);
        const ph = (b.members[i]?.phone ?? '').trim();
        if (ph) items.push(`电话 ${ph}`);
      });
      return { ...b, items };
    };
    const ownerOrg = orgs.find((o) => (o.kind ?? '').includes('建设'));
    const supOrg = orgs.find((o) => (o.kind ?? '').includes('监理'));
    /* 有人员记录就用记录（能显示电话），没有就退回参建单位里填的联系人 */
    const dutyBox = (
      id: string,
      title: string,
      sub: string,
      people: Person[],
      fallback: string,
      key: string,
      slot: 'left' | 'right',
    ): Box | null => {
      const members = dedupe(people.map((p) => memberOf(p, true)));
      if (!members.length && fallback.trim()) {
        members.push({ name: fallback.trim(), role: title, phone: '' });
      }
      if (!members.length) return null;
      const items: string[] = [];
      members.forEach((m) => {
        items.push(`${m.name}${m.concurrent ? '（兼）' : ''}`);
        const ph = (m.phone ?? '').trim();
        if (phoneOn.has(key) && ph) items.push(`电话 ${ph}`);
      });
      return { id, title, sub, items, tone: 'gray', vacant: false, members, slot };
    };

    const chiefBox = l1Boxes[0];
    const row2: Box[] = [];
    const ownerRep = dutyBox(
      'ownerRep',
      '建设单位代表',
      '业主方代表',
      alive.filter((p) => /建设单位代表|业主代表/.test((p.role ?? '').trim())),
      ownerOrg?.contact ?? '',
      'ownerRep',
      'left',
    );
    if (ownerRep && keep('ownerRep')) row2.push(ownerRep);
    if (chiefBox) {
      row2.push({ ...withPhoneRow(chiefBox, phoneOn.has('chief')), slot: 'center', sub: '项目负责人' });
    }
    const supervisorChief = dutyBox(
      'supervisorChief',
      '总监理工程师',
      '监理方负责人',
      alive.filter((p) => /总监理工程师|总监代表/.test((p.role ?? '').trim())),
      supOrg?.contact ?? '',
      'supervisor',
      'right',
    );
    if (supervisorChief && keep('supervisorChief')) row2.push(supervisorChief);
    /* 中间没人（岗位表里没有正职）时不按三槽位画，退回普通行，免得两块叠在一起 */
    if (row2.length) levels.push({ boxes: row2, kind: chiefBox ? 'people' : undefined });

    /* 第一层岗位只画岗位表里真实存在的正职岗位。以前 l1 空着会硬编码补一个「项目经理」框，
       用户把「项目经理」岗位删掉以后图上还挂着一个，看着像没删掉——所以这里不再兜底，
       删了就是删了（真要兜底，岗位表整个为空时会走下面的 legacy 分支）。
       正职若不止一个岗位，多出来的跟副职并在一层，不能丢。 */
    /* 多出来的正职（少见）与副职各占一层；两层的电话分别由「副职」「班子成员」开关控制 */
    levels.push({ boxes: l1Boxes.slice(1).map((b) => withPhoneRow(b, phoneOn.has('staff'))) });
    /* 拿住副职这一层的数组引用：下面「其他岗位」要往里挂框，
       不能再靠 levels[3] 这种下标——单位框一关，层号就整体前移一位，会挂错层。 */
    const deputyRow: Box[] = l2.map((p) => withPhoneRow(postBox(p), phoneOn.has('deputy')));
    levels.push({ boxes: deputyRow });
    levels.push({ boxes: l3.map((p) => withPhoneRow(postBox(p), phoneOn.has('staff'))) });
    levels.push({
      boxes: depts.map((d) => deptBoxOf(d, deptPeople.get(d.id) ?? [], cfg.showDeptMembers !== false)),
    });
    /* 图上找不到归口的人一律进「其他岗位」框，名字被清空也回退默认名——
       宁可多一个框，也不能让人凭空在图上消失 */
    if (orphans.length) {
      deputyRow.push(
        personBox('orphan', (cfg.orphanName ?? '').trim() || '其他岗位', orphans, 'gray', { withRole: true }),
      );
    }
    if (!hidden.has('crews')) levels.push({ boxes: [crewsBox()] });

    return {
      kind: 'project',
      title: CHART_TITLE.project,
      subtitle: [projectName, contractor].filter(Boolean).join(' · '),
      // 空层直接拿掉：没有副职就不占一层，项目经理直接连班子成员
      levels: levels.filter((l) => l.boxes.length > 0),
    };
  }

  return projectChartLegacy(persons, crews, orgs, cfg, projectName, contractor);
}

/** 兜底版图一（库里还没有部门表数据时用，口径与 v21 之前一致） */
function projectChartLegacy(
  persons: Person[],
  crews: Crew[],
  orgs: Org[],
  cfg: ChartConfig,
  projectName: string,
  contractor: string,
): ChartModel {
  /* 兜底（没读到部门表时）：按岗位名硬编码的三层 + 图面设置里的部门芯片 */
  const crewOrgName = (id: string | null) => orgs.find((o) => o.id === id)?.name ?? '';

  const alive = persons.filter((p) => (p.status ?? '在场') !== '退场');
  const pm = rolePeople(alive, ['项目经理']);
  const deputies = rolePeople(alive, ['项目副经理', '施工经理']);
  /* 现场经理、执行经理与施工经理同级，台账里有这个岗位才画，没有不占位 */
  const siteMgr = rolePeople(alive, ['现场经理']);
  const execMgr = rolePeople(alive, ['执行经理']);
  const tech = rolePeople(alive, ['技术负责人']);
  const quality = rolePeople(alive, ['质量总监']);
  const safety = rolePeople(alive, ['安全总监']);
  /* 点名挂到某个部门的人：跨部门去重用，一人只在一个部门框里出现 */
  const pinnedAll = new Set(cfg.departments.flatMap((d) => d.persons ?? []));

  const levels: ChartModel['levels'] = [
    { boxes: [personBox('pm', '项目经理', pm, 'blue')] },
    {
      boxes: orderBoxes(
        [
          personBox('prod', '施工经理', deputies, 'blue', { withRole: true }),
          ...(siteMgr.length ? [personBox('site', '现场经理', siteMgr, 'blue', { withRole: true })] : []),
          ...(execMgr.length ? [personBox('exec', '执行经理', execMgr, 'blue', { withRole: true })] : []),
          personBox('tech', '技术负责人', tech, 'blue'),
          personBox('quality', '质量总监', quality, 'blue'),
          personBox('safety', '安全总监', safety, 'blue'),
        ],
        cfg.roleOrder,
      ),
    },
    { boxes: cfg.departments.map((d) => deptBox(d, alive, 'blue', pinnedAll)) },
  ];

  // 岗位归口兜底：台账里有、但没进任何部门的岗位，画成「其他岗位」，不能凭空丢人
  const placedRoles = new Set(cfg.departments.flatMap((d) => d.roles));
  const skipRoles = new Set([
    '项目经理', '项目副经理', '施工经理', '现场经理', '执行经理', '技术负责人', '质量总监', '安全总监',
    ...PERSON_ROLE_GROUPS.find((g) => g.group === '监理 / 建设方')?.roles ?? [],
    ...PERSON_ROLE_GROUPS.find((g) => g.group === '一线作业人员')?.roles ?? [],
  ]);
  const orphans = alive.filter((p) => {
    if (pinnedAll.has(p.id)) return false; // 已经被某个部门点名挂走
    const r = (p.role ?? '').trim();
    return r && !placedRoles.has(r) && !skipRoles.has(r);
  });
  if (orphans.length) {
    const box = personBox('orphan', (cfg.orphanName ?? '').trim() || '其他岗位', orphans, 'gray', { withRole: true });
    levels[2].boxes.push(box);
  }

  levels.push({
    boxes: [crewBox('crews', '作业班组', crews.filter((c) => (c.status ?? '在场') !== '退场'), crewOrgName, cfg, 'blue')],
  });

  return {
    kind: 'project',
    title: CHART_TITLE.project,
    subtitle: [projectName, contractor].filter(Boolean).join(' · '),
    levels,
  };
}

/* ---------------- 图二：安全生产组织机构图 ---------------- */

/** 岗位名里带这些字的算「分管安全的领导」，改名成「安全负责人」也认得 */
const SAFETY_LEAD_RE = /安全总监|安全负责人|安全副经理|分管安全/;
/** 技术口：总工程师 / 技术负责人 / 技术总工 */
const TECH_LEAD_RE = /总工程师|技术负责人|技术总工/;
/** 生产口：施工经理 / 生产经理 */
const SITE_LEAD_RE = /施工经理|生产经理/;
/** 质量口：质量总监 / 质量负责人 */
const QUALITY_LEAD_RE = /质量总监|质量负责人/;
/** 经营口：商务经理 / 经营经理 */
const BIZ_LEAD_RE = /商务经理|经营经理/;
/** 领导小组的副组长：这些岗位一人一个节点，不再混在成员里 */
const DEPUTY_RE = /安全总监|安全负责人|安全副经理|总工程师|技术负责人|技术总工|施工经理|生产经理|项目副经理/;

/** 在岗位表里按名字找岗位（岗位改名也能跟上），找不到返回 undefined */
const postMatch = (posts: OrgPost[], re: RegExp): OrgPost | undefined =>
  posts
    .filter((p) => re.test(p.name.trim()))
    .sort((a, b) => a.level - b.level || a.sortNo - b.sortNo)[0];

/** 单位归口用的部门（建设单位 / 监理单位 / 分包单位…）：人在单位框与代表节点里，
 *  再画一个同名部门框就会重复。 */
const UNIT_DEPT_RE = /^(建设|施工总承包|施工|监理|勘察|设计|分包|租赁|供应|供货|检测|监督)单位$/;
const isUnitDept = (name: string): boolean => UNIT_DEPT_RE.test(name.trim());

/** 联系人是不是「xxx / 待填」这类占位符 */
const isPlaceholder = (s?: string | null): boolean => {
  const t = (s ?? '').trim();
  return !t || /^[xX×*_\-.．。 ]+$/.test(t) || /未填|待填|待定/.test(t);
};

/** 名字含「安全」的部门（安全部 / 安全环保部 / 安全管理部…） */
const safetyDeptOf = (structure?: OrgStructure | null): OrgDept | undefined =>
  structure?.departments
    .filter((d) => /安全/.test(d.name) || d.posts.some((p) => /安全/.test(p.name)))
    .sort((a, b) => a.sortNo - b.sortNo)[0];

export function buildSafetyChart(
  persons: Person[],
  crews: Crew[],
  orgs: Org[],
  cfg: ChartConfig,
  projectName: string,
  contractor: string,
  structure?: OrgStructure | null,
): ChartModel {
  const alive = persons.filter((p) => (p.status ?? '在场') !== '退场');
  const posts = structure ? allPosts(structure) : [];
  const bySortNo = (a: OrgPost, b: OrgPost) => a.sortNo - b.sortNo;

  /* 第一责任人：岗位表第一层（项目经理），没有岗位表就按名字找 */
  const chiefPost = posts.filter((p) => p.level === 1).sort(bySortNo)[0];
  const chief = chiefPost ? rolePeople(alive, [chiefPost.name]) : rolePeople(alive, ['项目经理']);
  const chiefName = chiefPost?.name.trim() || '项目经理';

  /* 一班人只认「不挂部门」的岗位：安全部部长不能被当成安全总监 */
  const boardPosts = (re: RegExp) =>
    posts.filter((p) => !p.deptId && re.test(p.name.trim())).sort(bySortNo);

  /** 一条业务线一个框：框名取这条线上排序最前的岗位名（用户在图上改了岗位名就跟过去），
   *  人取这条线所有岗位的人；岗位表里没有这条线就按默认岗位名找人。 */
  const lineBox = (id: string, re: RegExp, fallbackTitle: string, sub: string): Box => {
    const matched = boardPosts(re);
    const roles = [...new Set(matched.map((p) => p.name.trim()))];
    const people = roles.length ? rolePeople(alive, roles) : rolePeople(alive, [fallbackTitle]);
    return personBox(id, matched[0]?.name.trim() || fallbackTitle, people, 'red', { sub });
  };

  /* 分管安全的领导：项目经理之下的第二层，一个人一个框 */
  const safetyPost = boardPosts(SAFETY_LEAD_RE)[0];
  const safetyRoles = [...new Set(boardPosts(SAFETY_LEAD_RE).map((p) => p.name.trim()))];
  const safetyLeaders = safetyRoles.length
    ? rolePeople(alive, safetyRoles)
    : rolePeople(alive, ['安全总监', '安全负责人']);

  /* 安全生产管理机构：名字含「安全」的部门，人 = 该部门归口的全体（部长 / 安全员都算） */
  const safetyDept = safetyDeptOf(structure);
  const deptPeople = structure ? assignDeptPeople(structure.departments, alive, structure) : new Map<string, Person[]>();
  const safetyStaff = safetyDept
    ? deptPeople.get(safetyDept.id) ?? []
    : rolePeople(alive, ['安全经理', '专职安全员']);

  /* 框里按岗位归组写「部长（1 人）：曾干松」——比一人一行矮得多，
     窄框并排时不会因为安全部人多把整层撑高（参考图画法也是这个口径） */
  const groupByPost = (list: Person[], order: string[]): string[] => {
    const map = new Map<string, string[]>();
    list.forEach((p) => {
      const r = (p.role ?? '').trim() || '成员';
      map.set(r, [...(map.get(r) ?? []), p.name]);
    });
    const rank = (r: string) => {
      const i = order.indexOf(r);
      return i < 0 ? order.length + 99 : i;
    };
    return [...map.entries()]
      .sort((a, b) => rank(a[0]) - rank(b[0]))
      .map(([r, names]) => `${r}（${names.length} 人）：${names.join('、')}`);
  };

  const staffBox: Box = {
    id: 'safety-dept',
    // 框名用部门名（安全部）：窄框放「安全生产管理机构（安全部）」会折行、盖住下面的人
    title: safetyDept ? safetyDept.name : '安全生产管理机构',
    sub: safetyStaff.length ? `${safetyStaff.length} 人` : undefined,
    items: safetyDept
      ? groupByPost(
          safetyStaff,
          safetyDept.posts.map((p) => p.name.trim()),
        )
      : safetyStaff.map((p) => `${(p.role ?? '').trim() || '安全员'} ${p.name}`),
    cols: 1,
    tone: 'red',
    vacant: safetyStaff.length === 0,
    members: safetyStaff.map((p) => memberOf(p, true)),
  };

  /* 安全保证体系：其他条线部门（不含班子容器、监理部、安全部本身），一部门一框，写负责人 */
  const otherDepts = (structure?.departments ?? [])
    .filter((d) => {
      const n = d.name.trim();
      if (n === '项目经理部' || n === '项目监理部') return false;
      if (isUnitDept(n)) return false; // 同上：单位归口部门不成框
      if (safetyDept && d.id === safetyDept.id) return false;
      return true;
    })
    .sort((a, b) => a.sortNo - b.sortNo);
  const deptBoxes: Box[] = otherDepts.map((d) => {
    const headPost = d.posts.find((p) => p.leader)?.name.trim() ?? '';
    const list = deptPeople.get(d.id) ?? [];
    const head = headPost ? list.find((p) => (p.role ?? '').trim() === headPost) : list[0];
    const items = head
      ? [`负责人 ${head.name}${list.length > 1 ? `（${list.length} 人）` : ''}`]
      : list.slice(0, 2).map((p) => p.name);
    return {
      id: `safety-dept-${d.id}`,
      title: d.name,
      items,
      tone: 'red',
      vacant: items.length === 0,
      members: list.map((p) => memberOf(p, true)),
    } as Box;
  });

  const subcontractors = orgs.filter((o) => o.kind === '分包');
  // 只写公司名：联系人在明细里看，几十个「联系人 · 公司」会把框撑成一堵字墙
  const subItems = subcontractors.map((o) => o.name.trim()).filter(Boolean);
  const subBox: Box = {
    id: 'sub-safety',
    title: '分包单位安全员',
    sub: subcontractors.length ? `${subcontractors.length} 家` : undefined,
    items: subItems,
    wide: true,
    cols: subcontractors.length > 6 ? 2 : 1,
    tone: 'red',
    vacant: subcontractors.length === 0,
    members: subcontractors.map((o) => ({ name: o.contact || o.name, role: '分包负责人', phone: o.phone ?? '' })),
  };

  const crewItems = crews
    .filter((c) => (c.status ?? '在场') !== '退场')
    .map((c) => `${c.name} · ${c.leader || '（未填组长）'}`);
  const crewSafety: Box = {
    id: 'crew-safety',
    title: '作业班组安全员（班组长兼）',
    sub: crewItems.length ? `${crewItems.length} 个班组` : undefined,
    items: crewItems,
    wide: true,
    cols: crewItems.length > 8 ? 3 : 2,
    tone: 'red',
    vacant: crewItems.length === 0,
    members: [],
  };

  /* 结构照参考图：项目经理 → 分管安全领导（一人，左右引线下去连班子）→ 班子成员并排
     → 安全部（居中、在班子与部门之间）→ 各部门 → 分包与班组。色彩、框形不变。 */
  const boardBoxes = orderBoxes(
    [
      lineBox('tech', TECH_LEAD_RE, '总工程师', '安全技术保障'),
      lineBox('site', SITE_LEAD_RE, '施工经理', '现场落实'),
      lineBox('quality', QUALITY_LEAD_RE, '质量负责人', '质量把关'),
      lineBox('biz', BIZ_LEAD_RE, '商务经理', '经费保障'),
    ],
    cfg.roleOrder,
  );
  /* 安全部真的有人（或有岗位）才单独占一层、并在班子层中间留通道；
     空的就不画，班子层照常排满，不留一个洞 */
  const hasStaff = !staffBox.vacant;

  const levels: ChartModel['levels'] = [
    { boxes: [personBox('pm', chiefName, chief, 'red', { sub: '安全生产第一责任人' })] },
    {
      kind: 'lead',
      boxes: [
        personBox('safety-chief', safetyPost?.name.trim() || '安全总监', safetyLeaders, 'red', {
          sub: '分管安全生产',
        }),
      ],
    },
    { boxes: boardBoxes, gap: hasStaff },
  ];
  if (hasStaff) levels.push({ boxes: [staffBox] });
  if (deptBoxes.length) levels.push({ boxes: deptBoxes });
  levels.push({ boxes: [subBox, crewSafety] });

  return {
    kind: 'safety',
    title: CHART_TITLE.safety,
    subtitle: [projectName, contractor].filter(Boolean).join(' · '),
    levels: levels.filter((l) => l.boxes.length > 0),
  };
}

/* ---------------- 图三：安全生产领导小组 ---------------- */

export function buildLeadingChart(
  persons: Person[],
  orgs: Org[],
  cfg: ChartConfig,
  projectName: string,
  contractor: string,
  structure?: OrgStructure | null,
): ChartModel {
  const alive = persons.filter((p) => (p.status ?? '在场') !== '退场');
  const posts = structure ? allPosts(structure) : [];
  const orgMode = Boolean(structure && (structure.departments.length || structure.posts.length));
  const bySortNo = (a: OrgPost, b: OrgPost) => a.level - b.level || a.sortNo - b.sortNo;

  /* 组长：第一层岗位（项目经理），一个框 */
  const chiefPost = posts.filter((p) => p.level === 1).sort(bySortNo)[0];
  const chief = chiefPost ? rolePeople(alive, [chiefPost.name]) : rolePeople(alive, ['项目经理']);
  const chiefBox = personBox(
    chiefPost ? `post:${chiefPost.id}` : 'chief',
    '组长',
    chief,
    'orange',
    { sub: chiefPost?.name.trim() || '项目经理' },
  );

  /* 副组长：副职（level 2）全部 + 班子成员里分管安全 / 生产 / 技术的（安全总监、总工、施工经理…），
     一人一个节点。质量总监、商务经理这类进成员，不当副组长。 */
  const deputies = orgMode
    ? posts
        .filter((p) => p.level === 2 || (p.level === 3 && DEPUTY_RE.test(p.name.trim())))
        .sort(bySortNo)
    : [];
  const legacyDeputy = ['安全总监', '技术负责人', '施工经理', '项目副经理', '执行经理', '现场经理'];
  const deputyBoxes: Box[] = deputies.length
    ? deputies.map((p) => personBox(`post:${p.id}`, '副组长', rolePeople(alive, [p.name]), 'orange', { sub: p.name }))
    : legacyDeputy.flatMap((role) =>
        rolePeople(alive, [role]).map((p, i) =>
          personBox(`deputy-${role}-${i}`, '副组长', [p], 'orange', { sub: role }),
        ),
      );
  if (!deputyBoxes.length) deputyBoxes.push(personBox('deputy', '副组长', [], 'orange'));

  /* 办公室设在安全部：主任由分管安全的领导兼，副主任是安全部负责人，成员是专职安全员。
     先算出来，成员框里就不再重复列这批人——同一批名字挂在两个框里，看着像重复录入。 */
  const safetyPost = postMatch(posts, SAFETY_LEAD_RE);
  const safetyChief = safetyPost ? rolePeople(alive, [safetyPost.name])[0] : rolePeople(alive, ['安全总监'])[0];
  const safetyDept = safetyDeptOf(structure);
  const deptList =
    safetyDept && structure
      ? assignDeptPeople(structure.departments, alive, structure).get(safetyDept.id) ?? []
      : [];
  const headPostName = safetyDept?.posts.find((p) => p.leader)?.name.trim() ?? '';
  const officeHead =
    deptList.find((p) => (p.role ?? '').trim() === headPostName) ??
    deptList.find((p) => /经理|部长|主任/.test((p.role ?? '').trim())) ??
    rolePeople(alive, ['安全经理'])[0] ??
    null;
  const officeStaff = (deptList.length ? deptList : rolePeople(alive, ['专职安全员'])).filter(
    (p) => p !== officeHead && p !== safetyChief,
  );
  const officeItems = [
    safetyChief ? `主任　${safetyChief.name}（${safetyPost?.name.trim() || '安全总监'}兼）` : '',
    officeHead ? `副主任　${officeHead.name}` : '',
    officeStaff.length ? `成员　${officeStaff.map((p) => p.name).join('、')}` : '',
  ].filter(Boolean);

  /* 成员：班子成员里剩下的（质量总监、商务经理…）+ 各部门负责人 + 分包负责人 + 班组长代表。
     组长 / 副组长 / 办公室成员已经各占一个框，不再重复列进成员。 */
  const memberList: Member[] = [];
  const seen = new Set<string>();
  const occupied = new Set<string>();
  deputyBoxes.forEach((b) => b.members.forEach((m) => m.id && occupied.add(m.id)));
  chief.forEach((p) => occupied.add(p.id));
  [safetyChief, officeHead].forEach((p) => p && occupied.add(p.id));
  officeStaff.forEach((p) => occupied.add(p.id));

  const pushMember = (p: Person, role?: string) => {
    if (seen.has(p.id) || occupied.has(p.id)) return;
    seen.add(p.id);
    memberList.push({ ...memberOf(p, true), role: role ?? p.role });
  };

  const restPosts = orgMode
    ? posts.filter((p) => p.level === 3 && !DEPUTY_RE.test(p.name.trim())).sort(bySortNo)
    : [];
  restPosts.forEach((p) => rolePeople(alive, [p.name]).forEach((x) => pushMember(x, p.name)));
  if (!orgMode) {
    rolePeople(alive, ['质量总监']).forEach((p) => pushMember(p));
    rolePeople(alive, ['商务经理']).forEach((p) => pushMember(p));
  }

  if (orgMode) {
    const byDept = assignDeptPeople(structure!.departments, alive, structure);
    structure!.departments
      // 这两个是人员归口容器，不算领导小组的部门成员
      .filter((d) => d.name.trim() !== '项目经理部' && d.name.trim() !== '项目监理部')
      .forEach((d) => {
        const headPost = d.posts.find((p) => p.leader)?.name.trim() ?? '';
        const list = byDept.get(d.id) ?? [];
        const hit = headPost ? list.find((p) => (p.role ?? '').trim() === headPost) : list[0];
        if (hit) pushMember(hit, `${d.name}负责人`);
      });
  } else {
    cfg.departments.forEach((d) => {
      const pinned = (d.persons ?? []).map((id) => alive.find((p) => p.id === id)).filter(Boolean) as Person[];
      const byDept = alive.filter((p) => (p.dept ?? '').trim() === d.name.trim());
      const hit = byDept[0] ?? pinned[0] ?? rolePeople(alive, d.roles)[0];
      if (hit) pushMember(hit, `${d.name}负责人`);
    });
  }

  // 分包单位负责人：联系人填了真名才进成员框；「xxx」这类占位不画（图二已有「分包单位安全员」框列全公司名）
  const subs = orgs.filter((o) => o.kind === '分包' && !isPlaceholder(o.contact));
  subs.forEach((o) => {
    const id = `org:${o.id}`;
    if (seen.has(id)) return;
    seen.add(id);
    memberList.push({ name: o.contact.trim(), role: `${o.name}负责人`, phone: o.phone ?? '' });
  });
  // 班组长代表：取前 3 名，避免成员框被 13 个名字撑爆
  rolePeople(alive, ['班组长']).slice(0, 3).forEach((p) => pushMember(p, '班组长代表'));

  const members = dedupe(memberList);
  const memberBox: Box = {
    id: 'members',
    title: '成　员',
    sub: members.length ? `${members.length} 人` : undefined,
    items: members.map((m) => `${m.name}（${m.role}）`),
    wide: true,
    cols: members.length > 12 ? 3 : 2,
    tone: 'orange',
    vacant: members.length === 0,
    members,
  };

  const officeBox: Box = {
    id: 'office',
    title: safetyDept ? `领导小组办公室（设在${safetyDept.name}）` : '领导小组办公室（设在安全部）',
    items: officeItems,
    wide: true,
    tone: 'orange',
    vacant: officeItems.length === 0,
    members: [],
  };

  return {
    kind: 'leading',
    title: CHART_TITLE.leading,
    subtitle: [projectName, contractor].filter(Boolean).join(' · '),
    levels: [
      { boxes: [chiefBox] },
      { boxes: deputyBoxes },
      { boxes: [memberBox], chain: true },
      { boxes: [officeBox], chain: true },
    ].filter((l) => l.boxes.length > 0),
  };
}

/* ============================ 排版 ============================ */

export type Paper = { w: number; h: number; ml: number; mr: number; mt: number; mb: number };

/** A4 横向；页边距 12mm，页脚 8mm */
export const A4_LANDSCAPE: Paper = { w: 297, h: 210, ml: 12, mr: 12, mt: 12, mb: 10 };

export type PlacedBox = Box & {
  x: number;
  y: number;
  w: number;
  h: number;
  titleFont: number;
  itemFont: number;
  itemLines: string[];
};

export type PlacedText = { x: number; y: number; text: string; size: number; weight?: number; align?: 'left' | 'center' | 'right'; color?: string };
export type Line = {
  x1: number;
  y1: number;
  x2: number;
  y2: number;
  dashed?: boolean;
  /** 在 (x2, y2) 那头画箭头（指向 x2, y2） */
  arrow?: boolean;
};

export type ChartLayout = {
  paper: Paper;
  boxes: PlacedBox[];
  lines: Line[];
  texts: PlacedText[];
  /** 图表区（不含标题与页脚），PNG / Word 只用这一块 */
  chart: { x: number; y: number; w: number; h: number };
};

const FONT_TITLE = 8.5;
const FONT_ITEM = 7.5;
const TITLE_LINE = 5.0;
const ITEM_LINE = 4.0;
const PAD = 2.6;

/** 中文按字宽估算：1 个字约等于字号（pt）×0.353mm；ASCII 折半 */
const charW = (ch: string, pt: number): number =>
  /[\u4e00-\u9fa5\uff00-\uffef]/.test(ch) ? pt * 0.353 : pt * 0.19;

const wrapText = (text: string, maxW: number, pt: number): string[] => {
  const out: string[] = [];
  let line = '';
  let w = 0;
  for (const ch of text) {
    const cw = charW(ch, pt);
    if (w + cw > maxW && line) {
      out.push(line);
      line = ch;
      w = cw;
    } else {
      line += ch;
      w += cw;
    }
  }
  if (line) out.push(line);
  return out.length ? out : [''];
};

const boxHeight = (b: Box, itemLines: string[]): number => {
  const cols = b.wide ? Math.max(1, b.cols ?? 1) : 1;
  const perCol = Math.ceil(itemLines.length / cols);
  const h = PAD * 2 + TITLE_LINE + perCol * ITEM_LINE;
  return Math.max(19, Math.ceil(h));
};

export function layoutChart(model: ChartModel, paper: Paper = A4_LANDSCAPE): ChartLayout {
  const contentW = paper.w - paper.ml - paper.mr;
  const titleY = paper.mt + 2;
  const subtitleY = titleY + 8.4;
  const chartTop = subtitleY + 9;
  const chartBottom = paper.h - paper.mb - 8;
  const availH = chartBottom - chartTop;
  const texts: PlacedText[] = [];

  texts.push({ x: paper.ml + contentW / 2, y: titleY, text: model.title, size: 18, weight: 600, align: 'center' });
  if (model.subtitle) {
    texts.push({
      x: paper.ml + contentW / 2,
      y: subtitleY,
      text: model.subtitle,
      size: 9.5,
      align: 'center',
      color: '#6E6E73',
    });
  }

  /* 逐层算宽度与文字换行（空层先拿掉，否则 Math.max 空数组会算出 -Infinity） */
  type Raw = { box: Box; w: number; lines: string[]; h: number };
  const levels = model.levels.filter((level) => level.boxes.length > 0);
  const rows: Raw[][] = levels.map((level) => {
    const n = level.boxes.length;
    const gapX = n > 5 ? 6 : 8;
    /* 单位层三槽位等宽：总宽封顶 74mm，免得两块单位名之间空出一大片 */
    const unitW = Math.min(74, (contentW - gapX * 2) / 3);
    return level.boxes.map((box) => {
      const innerGap = box.wide ? 0 : gapX;
      // 宽框（部门 / 班组 / 分包）默认独占一行；同一层有多块宽框时按块数均分，不能都按整幅宽画
      const w =
        level.kind === 'units' || level.kind === 'people'
          ? unitW
          : level.gap
            ? /* 中间留一个框宽的空档：按「块数 + 1」个位置均分，安全部那条竖线从空档里穿下来 */
              Math.min(52, Math.max(22, (contentW - gapX * n) / (n + 1)))
            : box.wide
              ? (contentW - gapX * (n - 1)) / n
              : Math.min(52, Math.max(26, (contentW - innerGap * (n - 1)) / n));
      const cols = Math.max(1, box.cols ?? 1);
      const colW = (w - PAD * 2 - (cols - 1) * 4) / cols;
      const lines: string[] = [];
      box.items.forEach((it) => {
        wrapText(it, colW, FONT_ITEM).forEach((l) => lines.push(l));
      });
      // 宽框按栏均分：每栏行数取上限，避免最后一栏空一大截
      const per = Math.ceil(lines.length / cols);
      const balanced: string[] = [];
      for (let i = 0; i < lines.length; i += per) balanced.push(...lines.slice(i, i + per));
      return { box, w, lines: balanced, h: boxHeight(box, balanced) };
    });
  });

  /* 竖直方向：层高取该层最高框，剩余空间均摊到层间距（8–26mm） */
  const rowH = rows.map((r) => Math.max(...r.map((b) => b.h)));
  const totalH = rowH.reduce((a, b) => a + b, 0);
  /* 引线层与空档层上下只错开一点：安全总监→班子、班子→安全部这两段不参与均摊，
     固定取「本层框高的 6.25%」——半框高在预览里是 24px，用户最后定的观感是 3px，
     剩下的空间再均摊给其余层，看起来才是一串等节奏的节点 */
  const TIGHT_RATIO = 0.0625;
  const tight = rows.map(
    (_, i) => i < rows.length - 1 && (levels[i].kind === 'lead' || !!levels[i].gap),
  );
  const fixedH = tight.reduce((a, t, i) => a + (t ? rowH[i] * TIGHT_RATIO : 0), 0);
  const freeN = tight.filter((t, i) => !t && i < rows.length - 1).length;
  const freeGap = freeN
    ? Math.min(14, Math.max(4, (availH - totalH - fixedH) / freeN))
    : 0;
  let gaps = rows.map((_, i) =>
    i >= rows.length - 1 ? 0 : tight[i] ? rowH[i] * TIGHT_RATIO : freeGap,
  );
  /* 内容比纸面还高时按比例压所有间距，宁可挤一点也不出纸 */
  const gapSum = gaps.reduce((a, b) => a + b, 0);
  if (totalH + gapSum > availH && gapSum > 0) {
    const k = Math.max(0, availH - totalH) / gapSum;
    gaps = gaps.map((g) => g * k);
  }
  const totalGapH = gaps.reduce((a, b) => a + b, 0);
  const startY = chartTop + Math.max(0, (availH - totalH - totalGapH) / 2);

  const boxes: PlacedBox[] = [];
  const ys: number[] = [];
  let y = startY;
  rows.forEach((row, i) => {
    ys.push(y);
    /* 单位层：固定左 / 中 / 右三槽，中间那块的中心压在内容区中线上——
       下一层只有一个项目经理框、同样居中，于是「总包 ↔ 项目经理」左右居中对齐。 */
    if (levels[i].kind === 'units' || levels[i].kind === 'people') {
      const gapU = 8;
      const w = row[0]?.w ?? 60;
      const midX = paper.ml + contentW / 2;
      row.forEach((raw) => {
        const slot = raw.box.slot ?? 'center';
        const cx = slot === 'center' ? midX : slot === 'left' ? midX - w - gapU : midX + w + gapU;
        boxes.push({
          ...raw.box,
          x: cx - w / 2,
          y,
          w,
          // 三块等高：左右箭头才是水平线，斜线画不出来
          h: rowH[i],
          titleFont: FONT_TITLE,
          itemFont: FONT_ITEM,
          itemLines: raw.lines,
        });
      });
      y += rowH[i] + gaps[i];
      return;
    }
    const n = row.length;
    const gapX = n > 5 ? 6 : 8;
    /* 空档层：中间插一个框宽的空位，左右两组框各靠一边，中间那条通道留给上一层竖线 */
    const holeW = levels[i].gap && n > 1 ? row[0].w : 0;
    const at = holeW ? Math.ceil(n / 2) : -1;
    const rowW =
      row.reduce((a, b) => a + b.w, 0) + gapX * Math.max(0, n - 1) + (holeW ? holeW + gapX : 0);
    let x = paper.ml + (contentW - rowW) / 2;
    row.forEach((raw, k) => {
      if (holeW && k === at) x += holeW + gapX;
      boxes.push({
        ...raw.box,
        x,
        y,
        w: raw.w,
        /* 同一层统一取本层最高框：某个部门人一多，兄弟部门跟着一样高，
           免得一排框高低不齐、连线也参差。层内留白由框内 padding 吸收。 */
        h: rowH[i],
        titleFont: FONT_TITLE,
        itemFont: FONT_ITEM,
        itemLines: raw.lines,
      });
      x += raw.w + gapX;
    });
    y += rowH[i] + gaps[i];
  });

  /* 连线：父底中 → 母线 → 子顶中；单子节点直接竖线 */
  const lines: Line[] = [];
  let cursor = 0;
  const rowBoxes: PlacedBox[][] = rows.map((row) => {
    const list = boxes.slice(cursor, cursor + row.length);
    cursor += row.length;
    return list;
  });

  for (let lv = 0; lv < rowBoxes.length - 1; lv += 1) {
    /* 三槽位层：左右两块各画一根单向箭头指向中间，中间再向下接人。
       单位层（units）的中间是总包，只连下面的项目经理；people 层中间是项目经理，
       下面还有几个副职，要走母线分叉。 */
    const slotKind = levels[lv].kind;

    /* 引线层（图二的安全总监）：从框的左右两边把线引出、转折往下，连到下一层每个节点；
       下一层中间留了空档且再下一层是安全部时，再从框底正中一条竖线穿过空档直连下去。 */
    if (slotKind === 'lead') {
      const p = rowBoxes[lv][0];
      const kids = rowBoxes[lv + 1];
      if (p && kids && kids.length) {
        const cy = p.y + p.h / 2;
        const cxs = kids.map((k) => k.x + k.w / 2);
        const left = Math.min(...cxs);
        const right = Math.max(...cxs);
        if (left < p.x) lines.push({ x1: p.x, y1: cy, x2: left, y2: cy });
        if (right > p.x + p.w) lines.push({ x1: p.x + p.w, y1: cy, x2: right, y2: cy });
        kids.forEach((k) => {
          const cx = k.x + k.w / 2;
          // 正下方那根从框底下来更顺，两侧的从引线高度落下
          const top = cx > p.x + 0.2 && cx < p.x + p.w - 0.2 ? p.y + p.h : cy;
          lines.push({ x1: cx, y1: top, x2: cx, y2: k.y });
        });
      }
      const thru = rowBoxes[lv + 2];
      if (levels[lv + 1]?.gap && thru?.length === 1 && thru[0].id === 'safety-dept') {
        const b = thru[0];
        lines.push({ x1: p.x + p.w / 2, y1: p.y + p.h, x2: p.x + p.w / 2, y2: b.y });
      }
      continue;
    }

    /* 空档层到下一层的线由上面的引线层统一画；它到「部门层」的线要跨过安全部那一层，
       所以在这里一次画完：班子每块竖线从两侧穿过（不会压到安全部框），与安全部一起汇聚到部门层 */
    if (levels[lv].gap) {
      const board = rowBoxes[lv];
      const staffRow = rowBoxes[lv + 1];
      const next = rowBoxes[lv + 2];
      const staff = staffRow?.length === 1 && staffRow[0].id === 'safety-dept' ? staffRow[0] : undefined;
      if (staff && next && next.length) {
        const busY = (staff.y + staff.h + ys[lv + 2]) / 2;
        const parents = [...board, staff];
        const pxs = parents.map((p) => p.x + p.w / 2);
        const cxs = next.map((c) => c.x + c.w / 2);
        parents.forEach((p) => {
          lines.push({ x1: p.x + p.w / 2, y1: p.y + p.h, x2: p.x + p.w / 2, y2: busY });
        });
        lines.push({
          x1: Math.min(...pxs, ...cxs),
          y1: busY,
          x2: Math.max(...pxs, ...cxs),
          y2: busY,
        });
        next.forEach((c) => {
          lines.push({ x1: c.x + c.w / 2, y1: busY, x2: c.x + c.w / 2, y2: c.y });
        });
      }
      continue;
    }

    if (slotKind === 'units' || slotKind === 'people') {
      const cur = rowBoxes[lv];
      const next = rowBoxes[lv + 1];
      const mid = cur.find((b) => (b.slot ?? 'center') === 'center');
      const left = cur.find((b) => b.slot === 'left');
      const right = cur.find((b) => b.slot === 'right');
      if (mid) {
        const tip = 1.6; // 箭头尖端停在框边外 1.6mm，别被框盖住
        if (left)
          lines.push({
            x1: left.x + left.w,
            y1: left.y + left.h / 2,
            x2: mid.x - tip,
            y2: mid.y + mid.h / 2,
            arrow: true,
          });
        if (right)
          lines.push({
            x1: right.x,
            y1: right.y + right.h / 2,
            x2: mid.x + mid.w + tip,
            y2: mid.y + mid.h / 2,
            arrow: true,
          });
        if (slotKind === 'units') {
          /* 只挂到底下一层的中间那块（项目经理），不要去连左右两位代表 */
          const kid = next.find((b) => (b.slot ?? 'center') === 'center') ?? next[0];
          if (kid)
            lines.push({
              x1: mid.x + mid.w / 2,
              y1: mid.y + mid.h,
              x2: kid.x + kid.w / 2,
              y2: kid.y,
            });
        } else if (next.length === 1) {
          lines.push({
            x1: mid.x + mid.w / 2,
            y1: mid.y + mid.h,
            x2: next[0].x + next[0].w / 2,
            y2: next[0].y,
          });
        } else {
          const busY = (mid.y + mid.h + ys[lv + 1]) / 2;
          const pxc = mid.x + mid.w / 2;
          lines.push({ x1: pxc, y1: mid.y + mid.h, x2: pxc, y2: busY });
          const xs = next.map((c) => c.x + c.w / 2);
          const l = Math.min(pxc, ...xs);
          const r = Math.max(pxc, ...xs);
          lines.push({ x1: l, y1: busY, x2: r, y2: busY });
          next.forEach((c) => {
            lines.push({ x1: c.x + c.w / 2, y1: busY, x2: c.x + c.w / 2, y2: c.y });
          });
        }
      }
      continue;
    }
    const parents = rowBoxes[lv];
    const children = rowBoxes[lv + 1];
    const busY = (ys[lv] + rowH[lv] + ys[lv + 1]) / 2;
    const parentXs = parents.map((p) => p.x + p.w / 2);
    const childXs = children.map((c) => c.x + c.w / 2);
    if (parents.length === 1 && children.length === 1) {
      lines.push({
        x1: parentXs[0],
        y1: parents[0].y + parents[0].h,
        x2: parentXs[0],
        y2: ys[lv + 1],
      });
      continue;
    }
    parents.forEach((p, idx) => {
      lines.push({ x1: parentXs[idx], y1: p.y + p.h, x2: parentXs[idx], y2: busY });
    });
    const left = Math.min(...parentXs, ...childXs);
    const right = Math.max(...parentXs, ...childXs);
    lines.push({ x1: left, y1: busY, x2: right, y2: busY });
    children.forEach((c) => {
      lines.push({ x1: c.x + c.w / 2, y1: busY, x2: c.x + c.w / 2, y2: c.y });
    });
  }

  const chart = {
    x: paper.ml,
    y: chartTop,
    w: contentW,
    h: Math.max(40, chartBottom - chartTop),
  };

  return { paper, boxes, lines, texts, chart };
}

/* ============================ 导出用 HTML ============================ */

const esc = (s: string): string =>
  s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

export type ChartMeta = { preparedBy: string; reviewedBy: string; date: string; sheetNo: string; title: string };

/** 页脚：左编制、中审核、右日期 · 图号 · 页码 */
function footerHtml(meta: ChartMeta, paper: Paper): string {
  const y = paper.h - paper.mb - 3;
  return [
    `<div class="oc-foot" style="left:${paper.ml}mm;top:${y}mm;width:90mm">编制：${esc(meta.preparedBy || '　')}</div>`,
    `<div class="oc-foot" style="left:${paper.ml + 90}mm;top:${y}mm;width:90mm;text-align:center">审核：${esc(
      meta.reviewedBy || '　',
    )}</div>`,
    `<div class="oc-foot" style="left:${paper.ml + 180}mm;top:${y}mm;width:93mm;text-align:right">${esc(
      meta.date,
    )} · ${esc(meta.sheetNo)} · 第 1 / 1 页</div>`,
  ].join('');
}

/** 箭头长度 mm：线止于箭头底边。必须与 .oc-arrow 的宽度、canvas 里的三角长度一致，
 *  短了会留缝（线跟箭头断开），长了线穿进三角（三角被切掉一块）。 */
const ARROW_LEN = 2.4;

/** 整页 HTML（打印用，也用于预览）：所有坐标 mm，字号 pt，颜色取自皮肤 */
export function chartHtml(
  layout: ChartLayout,
  meta: ChartMeta,
  opts: { page?: boolean; scale?: number; skin?: ChartSkin } = {},
): string {
  const { paper } = layout;
  const page = opts.page !== false;
  const skin = opts.skin ?? SKINS.steel;
  const r = skin.radius;
  const contentW = paper.w - paper.ml - paper.mr;

  const boxHtml = layout.boxes
    .map((b) => {
      const tone = (b.vacant ? 'gray' : b.tone) as BoxTone;
      const barColor = b.vacant ? skin.muted : skin.bar[tone];
      const barCss =
        skin.barSide === 'left'
          ? `left:0;top:0;bottom:0;width:${skin.barW}mm;border-radius:${r}mm 0 0 ${r}mm`
          : `left:0;right:0;top:0;height:${skin.barW}mm;border-radius:${r}mm ${r}mm 0 0`;
      const items = b.itemLines
        .map((l) => `<div class="oc-item">${esc(l)}</div>`)
        .join('');
      const cols = Math.max(1, b.cols ?? 1);
      const inner =
        cols > 1
          ? `<div class="oc-cols" style="grid-template-columns:repeat(${cols},1fr)">${b.itemLines
              .map((l) => `<div class="oc-item">${esc(l)}</div>`)
              .join('')}</div>`
          : items;
      return `<div class="oc-box${b.vacant ? ' is-vacant' : ''}" data-box="${esc(b.id)}" style="left:${
        b.x
      }mm;top:${b.y}mm;width:${b.w}mm;height:${b.h}mm;background:${skin.boxBg};border-color:${
        b.vacant ? skin.muted : skin.border
      };border-radius:${r}mm">
        <div class="oc-bar" style="background:${barColor};${barCss}"></div>
        <div class="oc-title" style="font-size:${b.titleFont}pt">${esc(b.title)}${
        b.sub ? `<span class="oc-sub">${esc(b.sub)}</span>` : ''
      }</div>
        ${b.vacant ? '<div class="oc-item oc-empty">未配置</div>' : inner}
      </div>`;
    })
    .join('');

  const lineHtml = layout.lines
    .map((l) => {
      const dx = l.x2 - l.x1;
      const dy = l.y2 - l.y1;
      const len = Math.hypot(dx, dy) || 1;
      // 有箭头时线缩短到箭头底边，避免线穿进三角形
      const cut = l.arrow ? ARROW_LEN : 0;
      const ex = l.x2 - (dx / len) * cut;
      const ey = l.y2 - (dy / len) * cut;
      /* 反向线（监理 → 总包从左往右的 x2 < x1）必须用 min 定位：
         .oc-line 只有 border-left + border-top，left/top 取 x1/y1 的话整段会跑到另一侧、
         被白底框盖住，看起来就是「箭头有、直线没有」。 */
      const line = `<div class="oc-line" style="left:${Math.min(l.x1, ex)}mm;top:${Math.min(
        l.y1,
        ey,
      )}mm;width:${Math.abs(ex - l.x1) || 0.35}mm;height:${Math.abs(ey - l.y1) || 0.35}mm;border-color:${
        skin.line
      };${l.dashed ? 'border-style:dashed;' : ''}"></div>`;
      if (!l.arrow) return line;
      const deg = Math.round((Math.atan2(dy, dx) * 180) / Math.PI);
      /* 尖端对齐 (x2,y2)：元素右中即三角形尖，绕它旋转，三角向左展开 ARROW_LEN */
      return `${line}<div class="oc-arrow" style="left:${l.x2}mm;top:${l.y2}mm;background:${
        skin.line
      };transform-origin:100% 50%;transform:translate(-100%,-50%) rotate(${deg}deg)"></div>`;
    })
    .join('');

  const textHtml = layout.texts
    .map(
      (t) =>
        `<div class="oc-text" style="left:${t.x}mm;top:${t.y}mm;font-size:${t.size}pt;font-weight:${
          t.weight ?? 400
        };text-align:${t.align ?? 'left'};color:${t.color ?? skin.title};transform:translateX(${
          t.align === 'center' ? '-50%' : t.align === 'right' ? '-100%' : '0'
        })">${esc(t.text)}</div>`,
    )
    .join('');

  const ruleHtml = skin.rule
    ? `<div class="oc-rule" style="left:${paper.ml + contentW / 2 - 30}mm;top:${
        layout.chart.y - 4.5
      }mm;width:60mm;background:${skin.ruleColor}"></div>`
    : '';

  return `<div class="oc-paper" style="width:${paper.w}mm;height:${paper.h}mm;background:${
    skin.page
  };--oc-title:${skin.title};--oc-item:${skin.item};--oc-muted:${skin.muted}"${
    page ? '' : ' data-plain="1"'
  }>${ruleHtml}${textHtml}${lineHtml}${boxHtml}${page ? footerHtml(meta, paper) : ''}</div>`;
}

/** 独立打印文档：PDF 走 Edge 无头打印，@page 定死 A4 横、零边距 */
export function chartPrintDocument(layout: ChartLayout, meta: ChartMeta, skin: ChartSkin = SKINS.steel): string {
  return `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><title>${esc(meta.title)}</title>
<style>
  @page { size: A4 landscape; margin: 0; }
  * { box-sizing: border-box; }
  html, body { margin: 0; padding: 0; background: #fff; }
  body { font-family: "PingFang SC", "Microsoft YaHei", "Segoe UI", sans-serif; color: ${skin.title};
         -webkit-print-color-adjust: exact; print-color-adjust: exact; }
  .oc-paper { position: relative; overflow: hidden; }
  .oc-box { position: absolute; border: 0.5pt solid; padding: 2.4mm 2.6mm 2mm; overflow: hidden; }
  .oc-box.is-vacant { border-style: dashed; }
  .oc-bar { position: absolute; }
  .oc-title { font-weight: 600; line-height: 1.25; margin-top: 1.2mm; display: flex; align-items: baseline;
              gap: 1.6mm; color: var(--oc-title, #1C1C1E); }
  .oc-title .oc-sub { font-weight: 400; font-size: 6.8pt; color: var(--oc-muted, #8E8E93); }
  .oc-item { font-size: 7.5pt; line-height: 1.5; color: var(--oc-item, #3A3A3C);
             white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  .oc-cols { display: grid; column-gap: 4mm; margin-top: 0.6mm; }
  .oc-empty { color: var(--oc-muted, #8E8E93); }
  .oc-line { position: absolute; border-left: 0.75pt solid; border-top: 0.75pt solid; }
  .oc-arrow { position: absolute; width: 2.4mm; height: 3.2mm; clip-path: polygon(100% 50%, 0 0, 0 100%); }
  .oc-rule { position: absolute; height: 0.6mm; }
  .oc-text { position: absolute; white-space: nowrap; line-height: 1.2; }
  .oc-foot { position: absolute; font-size: 8pt; color: var(--oc-muted, #6E6E73); white-space: nowrap; }
</style></head><body>${chartHtml(layout, meta, { skin })}</body></html>`;
}

/** 界面预览用：只出 .oc-paper 片段（样式在 app.css 里，跟主题走） */
export function chartPreviewHtml(layout: ChartLayout, meta: ChartMeta, skin: ChartSkin = SKINS.steel): string {
  return chartHtml(layout, meta, { skin });
}