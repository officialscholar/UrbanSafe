/** 人员台账的排序与筛选（纯函数，和界面无关）
 *  排序是 Excel 那种多级排序：先按第一条比，分不出来再比第二条…… */

import type { Org, Person } from '@/core/types';
import { PERSON_ROLE_GROUPS_FLAT, orgKindWeight, personCategoryOfRole } from './constants';
import type { PersonCategory } from './constants';
import { ageFromIdCard } from './dates';

export type PersonSortKey = 'org' | 'dept' | 'category' | 'role' | 'trade' | 'age' | 'entry' | 'name' | 'status';
export type SortDir = 'asc' | 'desc';

/** 可排序字段：可以单字段，也可以叠成多级 */
export const PERSON_SORT_FIELDS: { id: PersonSortKey; label: string }[] = [
  { id: 'org', label: '所属单位' },
  { id: 'dept', label: '归口部门' },
  { id: 'category', label: '人员类别' },
  { id: 'role', label: '岗位' },
  { id: 'trade', label: '工种 / 专业' },
  { id: 'age', label: '年龄' },
  { id: 'entry', label: '进场日期' },
  { id: 'status', label: '在场状态' },
  { id: 'name', label: '姓名' },
];

/** 排序按钮上的摘要用短名，省得按钮撑得太长 */
export const SORT_SHORT: Record<PersonSortKey, string> = {
  org: '单位',
  dept: '部门',
  category: '类别',
  role: '岗位',
  trade: '工种',
  age: '年龄',
  entry: '进场',
  status: '状态',
  name: '姓名',
};

export const SORT_FIELD_LABEL: Record<PersonSortKey, string> = PERSON_SORT_FIELDS.reduce(
  (acc, f) => ({ ...acc, [f.id]: f.label }),
  {} as Record<PersonSortKey, string>,
);

export interface SortRule {
  key: PersonSortKey;
  dir: SortDir;
}

/** 机构图口径的顺序：部门按图上的排列、岗位按岗位层级（项目经理在最前，部门岗位在后）。
 *  没有机构图（老库）时传空数组，退回台账固定清单的顺序。 */
export interface SortOrder {
  depts: { id: string; name: string }[];
  roles: string[];
}

export const EMPTY_ORDER: SortOrder = { depts: [], roles: [] };

/** 默认：先单位（建设 → 监理 → 施工 → 分包…），再岗位（机构图层级：正职 → 副职 → 班子 → 部门），
 *  再归口部门，最后姓名兜底。这样一打开就是「项目经理在最前、施工员在后」。 */
export const DEFAULT_SORT: SortRule[] = [
  { key: 'org', dir: 'asc' },
  { key: 'role', dir: 'asc' },
  { key: 'dept', dir: 'asc' },
];

/**
 * 排序规则记在本地（关掉软件再打开还是上次那套）。
 * 存的是字段 key + 方向，读回来要重新校验：字段可能改过名、规则可能被手改坏，
 * 认不出来就退回默认，不让一条脏数据把整页排序搞崩。
 */
const SORT_STORE_KEY = 'urbsafe.person.sort.v3';
const SORT_KEYS = new Set<string>(PERSON_SORT_FIELDS.map((f) => f.id));

export function loadSortRules(): SortRule[] {
  try {
    const raw = localStorage.getItem(SORT_STORE_KEY);
    if (!raw) return DEFAULT_SORT.map((r) => ({ ...r }));
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return DEFAULT_SORT.map((r) => ({ ...r }));
    const seen = new Set<string>();
    const rules: SortRule[] = [];
    for (const item of parsed) {
      if (!item || typeof item !== 'object') continue;
      const { key, dir } = item as Partial<SortRule>;
      if (typeof key !== 'string' || !SORT_KEYS.has(key) || seen.has(key)) continue;
      if (dir !== 'asc' && dir !== 'desc') continue;
      seen.add(key);
      rules.push({ key: key as PersonSortKey, dir });
    }
    return rules.length ? rules : DEFAULT_SORT.map((r) => ({ ...r }));
  } catch {
    return DEFAULT_SORT.map((r) => ({ ...r }));
  }
}

export function saveSortRules(rules: SortRule[]) {
  try {
    localStorage.setItem(SORT_STORE_KEY, JSON.stringify(rules));
  } catch {
    /* 无痕模式之类写不进去，排序照样能用，不打扰用户 */
  }
}

/** 人员筛选条件：留空表示不限 */
export interface PersonFilter {
  query: string;
  orgId: string;
  category: '' | PersonCategory;
  role: string;
  trade: string;
  status: string;
}

export const EMPTY_FILTER: PersonFilter = { query: '', orgId: '', category: '', role: '', trade: '', status: '' };

export const orgOf = (orgs: Org[], id: string | null): Org | undefined =>
  orgs.find((o) => o.id === id);

/** 台账里的年龄：手填优先，没填就拿身份证号算，省得几十个人一条条补 */
export const personAge = (p: Person): number => p.age > 0 ? p.age : ageFromIdCard(p.idCardNo) ?? 0;

/** 一个人的归口部门在机构图里排第几：先认部门 id，再认部门名；对不上算没归口 */
const deptRank = (p: Person, order: SortOrder): number => {
  const name = (p.dept ?? '').trim();
  const id = (p.deptId ?? '').trim();
  const i = order.depts.findIndex((d) => (id && d.id === id) || d.name.trim() === name);
  return i < 0 ? 999 : i;
};

/** 岗位在机构图里的先后：正职 → 副职 → 班子成员 → 各部门岗位 → 一线工种，对不上的垫底 */
const roleRank = (role: string, order: SortOrder): number => {
  const r = (role ?? '').trim();
  const i = order.roles.indexOf(r);
  if (i >= 0) return i;
  const j = PERSON_ROLE_GROUPS_FLAT.indexOf(r);
  if (j >= 0) return order.roles.length + j;
  return 9999;
};

/** 单个字段的比较：返回 0 表示这一级分不出大小，交给下一级规则 */
function compareByKey(key: PersonSortKey, a: Person, b: Person, orgs: Org[], order: SortOrder): number {
  switch (key) {
    case 'org': {
      const oa = orgOf(orgs, a.orgId);
      const ob = orgOf(orgs, b.orgId);
      const wa = oa ? orgKindWeight(oa.kind) : 99;
      const wb = ob ? orgKindWeight(ob.kind) : 99;
      return wa - wb || (oa?.name ?? '').localeCompare(ob?.name ?? '', 'zh');
    }
    case 'dept':
      return deptRank(a, order) - deptRank(b, order);
    case 'category': {
      // 管理人员在前、一线作业人员在后，未分类垫底
      const rank = (v?: PersonCategory) => (v === 'manage' ? 0 : v === 'worker' ? 1 : 2);
      return rank(personCategoryOfRole(a.role)) - rank(personCategoryOfRole(b.role));
    }
    case 'role':
      return roleRank(a.role, order) - roleRank(b.role, order);
    case 'trade':
      return a.trade.localeCompare(b.trade, 'zh');
    case 'age': {
      const wa = personAge(a) || 999;
      const wb = personAge(b) || 999;
      return wa - wb;
    }
    case 'entry':
      return (a.entryDate || '9999-99-99').localeCompare(b.entryDate || '9999-99-99');
    case 'status':
      return (a.status || '在场').localeCompare(b.status || '在场', 'zh');
    default:
      return a.name.localeCompare(b.name, 'zh');
  }
}

/** 这一条排序字段上，这个人有没有值（年龄没填、没写进场日期、没定工种……）
 *  Excel 的习惯：空值不管升序降序都垫底，不参与翻面 */
function isMissing(key: PersonSortKey, p: Person, orgs: Org[], order: SortOrder): boolean {
  switch (key) {
    case 'age':
      return personAge(p) === 0;
    case 'entry':
      return !p.entryDate;
    case 'trade':
      return !p.trade;
    case 'role':
      return !p.role;
    case 'org':
      return !orgOf(orgs, p.orgId);
    case 'dept':
      return deptRank(p, order) === 999;
    default:
      return false;
  }
}

/**
 * 多级排序（Excel 式）：先按第一条比，分不出来再比第二条……
 * 最后统一用姓名兜底，保证同样的条件每次打开顺序都一致。
 */
export function sortPersons(
  list: Person[],
  rules: SortRule[],
  orgs: Org[],
  order: SortOrder = EMPTY_ORDER,
): Person[] {
  const out = [...list];
  const active = rules.length ? rules : DEFAULT_SORT;
  out.sort((a, b) => {
    for (const rule of active) {
      const ma = isMissing(rule.key, a, orgs, order);
      const mb = isMissing(rule.key, b, orgs, order);
      if (ma !== mb) return ma ? 1 : -1; // 空值永远垫底，升序降序都一样
      if (ma && mb) continue; // 两边都空，这一级分不出，看下一级
      const c = compareByKey(rule.key, a, b, orgs, order);
      if (c !== 0) return rule.dir === 'asc' ? c : -c;
    }
    return a.name.localeCompare(b.name, 'zh');
  });
  return out;
}

/** 人员筛选：关键词覆盖姓名/电话/证号/岗位/工种/单位名 */
export function filterPersons(list: Person[], f: PersonFilter, orgs: Org[]): Person[] {
  const q = f.query.trim().toLowerCase();
  return list.filter((p) => {
    if (f.orgId && (p.orgId ?? '') !== f.orgId) return false;
    if (f.category && personCategoryOfRole(p.role) !== f.category) return false;
    if (f.role && p.role !== f.role) return false;
    if (f.trade && p.trade !== f.trade) return false;
    if (f.status && (p.status || '在场') !== f.status) return false;
    if (!q) return true;
    const hay = [
      p.name,
      p.phone,
      p.idCardNo,
      p.certNo,
      p.role,
      p.trade,
      orgOf(orgs, p.orgId)?.name ?? '',
    ]
      .join(' ')
      .toLowerCase();
    return hay.includes(q);
  });
}