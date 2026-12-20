import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { api, photoUrl } from '@/core/api';
import { signatureToPng } from '@/core/signature';
import type {
  BasicData,
  CrewInput,
  ImportReport,
  Location,
  LocationInput,
  Org,
  OrgDept,
  OrgInput,
  OrgStructure,
  PersonInput,
  Project,
  ProjectInput,
  ProjectUsage,
  Signature,
} from '@/core/types';
import {
  Badge,
  Button,
  ComboCell,
  Empty,
  ExportsButton,
  Field,
  FormBreak,
  hasEdits,
  MenuSelect,
  Sheet,
  SigMark,
} from '@/ui';
import {
  CERT_TYPES,
  CREW_STATUS,
  CREW_TRADE_GROUPS,
  CREW_TRADES,
  ETHNICITIES,
  LOC_KINDS,
  ORG_KINDS,
  PERSON_CATEGORY_LABEL,
  PERSON_STATUS,
  PROJECT_STATUS,
  TABS,
  orgKindWeight,
  personCategoryOfRole,
  tradeFieldLabel,
  tradeOptionsForRole,
  type Tab,
} from './constants';
import {
  EMPTY_FILTER,
  PERSON_SORT_FIELDS,
  SORT_FIELD_LABEL,
  SORT_SHORT,
  filterPersons,
  loadSortRules,
  orgOf,
  personAge,
  saveSortRules,
  sortPersons,
  type PersonFilter,
  type PersonSortKey,
  type SortOrder,
  type SortRule,
} from './personSort';
import { csvText, textCell, todayStamp } from './csv';
import { HazardWorkTab } from './HazardWorkTab';
import { OrgChartTab } from './OrgChartTab';
import { roleOptionsFrom } from './orgchart';
import { bytesToBase64 } from './orgchartDocx';
import { buildProjectDocx } from './projectDocx';
import { IoSheet } from './IoSheet';
import {
  ageFromIdCard,
  certMain,
  certSub,
  expiryTone,
  idCardLooksValid,
  shortExpiry,
} from './dates';




/** 新建工程的空白草稿 */
const blankProject = (): ProjectInput => ({
  name: '',
  code: '',
  category: '房屋建筑',
  address: '',
  ownerOrg: '',
  contractorOrg: '',
  supervisorOrg: '',
  ownerOrgId: '',
  contractorOrgId: '',
  supervisorOrgId: '',
  startDate: '',
  endDate: '',
  status: '在建',
  buildArea: 0,
  investWan: 0,
  permitNo: '',
  surveyOrg: '',
  designOrg: '',
  unitCount: 0,
  structureTypes: '',
  siteArea: 0,
  safetyCost: 0,
  contractScope: '',
  floorsAbove: 0,
  floorsBelow: 0,
});

/** 五方责任主体在工程档案里的五个名称列 */
type PartyKey = 'ownerOrg' | 'surveyOrg' | 'designOrg' | 'contractorOrg' | 'supervisorOrg';

/**
 * 五方责任主体输入框（与参建单位同源）。
 * 打字只改本地文本，失焦 / 回车 / 选中候选时才提交，避免边打字边改名。
 */
function PartyField({
  label,
  kind,
  value,
  options,
  onCommit,
  basis,
}: {
  label: string;
  kind: string;
  value: string;
  options: string[];
  onCommit: (name: string) => void;
  /** 紧凑表单里按比例分宽（半行 / 三等分） */
  basis?: 'half' | 'third';
}) {
  const [text, setText] = useState(value);

  useEffect(() => {
    setText(value);
  }, [value]);

  const commit = () => {
    const name = text.trim();
    if (name === value.trim()) return;
    onCommit(name);
  };

  return (
    <Field label={label} wide={!basis} basis={basis}>
      <div
        onBlur={(e) => {
          if (!e.currentTarget.contains(e.relatedTarget as Node | null)) commit();
        }}
        onKeyDown={(e) => {
          if (e.key === 'Enter') commit();
        }}
      >
        <ComboCell
          ariaLabel={label}
          inputClassName="input"
          placeholder={
            options.length ? '选择或输入单位名称' : `输入${kind}单位名称，自动建到参建单位`
          }
          value={text}
          options={options}
          onChange={setText}
          onPick={(v) => {
            setText(v);
            onCommit(v);
          }}
        />
      </div>
    </Field>
  );
}

/**
 * 数字输入：默认显示 0，但允许整段删空再重填（原生 number 框里 0 在开头，删不干净）。
 * 只收整数：小数点和其它字符一律丢掉（粘贴「12.5」取整数部分 12），不做四舍五入。
 * 空串按 0 存，失焦时回填成 0，避免「删了没填」变成看不见的空值。
 */
/** 数值输入：面积 / 造价 / 费用可填两位小数；integer 给「层数、栋数」这类只收整数 */
function NumInput({
  value,
  onChange,
  ariaLabel,
  integer = false,
}: {
  value: number;
  onChange: (n: number) => void;
  ariaLabel?: string;
  /** 只收整数（层数、单体数量）：连小数点都不给敲 */
  integer?: boolean;
}) {
  const [text, setText] = useState(value ? String(value) : '0');
  const last = useRef(value);

  useEffect(() => {
    if (value !== last.current) {
      last.current = value;
      setText(value ? String(value) : '0');
    }
  }, [value]);

  /** 只留数字与一个小数点，小数最多两位（integer 时小数点及其后一律丢掉） */
  const clean = (raw: string) => {
    let s = raw.replace(/[^\d.]/g, '');
    const dot = s.indexOf('.');
    if (integer) return dot >= 0 ? s.slice(0, dot) : s;
    if (dot >= 0) {
      s = `${s.slice(0, dot + 1)}${s.slice(dot + 1).replace(/\./g, '').slice(0, 2)}`;
    }
    return s;
  };

  const push = (raw: string) => {
    const s = clean(raw);
    setText(s);
    const n = s === '' || s === '.' ? 0 : Number(s);
    last.current = n;
    onChange(n);
  };

  return (
    <input
      className="input"
      type="text"
      inputMode={integer ? 'numeric' : 'decimal'}
      aria-label={ariaLabel}
      value={text}
      onChange={(e) => push(e.target.value)}
      onBlur={() => {
        const t = text.trim();
        if (t === '' || t === '.') {
          setText('0');
          last.current = 0;
          onChange(0);
          return;
        }
        // 「12.」这种半截小数：补成 12，别让库里与界面不一致
        const fixed = t.replace(/\.$/, '');
        if (fixed !== t) {
          setText(fixed);
          last.current = Number(fixed);
          onChange(Number(fixed));
        }
      }}
    />
  );
}

/** 多行输入：高度跟着内容长，文字全部可见（承包范围这类长文本） */
function AutoTextarea({
  value,
  onChange,
  placeholder,
  ariaLabel,
}: {
  value: string;
  onChange: (v: string) => void;
  placeholder?: string;
  ariaLabel: string;
}) {
  const ref = useRef<HTMLTextAreaElement>(null);

  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    el.style.height = 'auto';
    // scrollHeight 不含边框，border-box 下要多给 2px，否则最后一行会被切掉一点
    el.style.height = `${Math.max(44, el.scrollHeight + 2)}px`;
  }, [value]);

  return (
    <textarea
      ref={ref}
      className="input auto-grow"
      rows={1}
      aria-label={ariaLabel}
      placeholder={placeholder}
      value={value}
      onChange={(e) => onChange(e.target.value)}
    />
  );
}

/** 结构形式常见值（可多选，也可在下面自己加）：房屋建筑与市政常见做法 */
const STRUCTURE_TYPES = [
  '框架结构',
  '框剪结构',
  '剪力墙结构',
  '框筒结构',
  '钢结构',
  '砌体结构',
  '排架结构',
  '装配式混凝土结构',
  '膜结构',
];

interface TreeItem extends Location {
  depth: number;
  children: number;
}

export default function BasicDataTool({
  projectId,
  reloadBoot,
}: {
  projectId: string;
  reloadBoot: () => Promise<void>;
}) {
  const [tab, setTab] = useState<Tab>(() => {
    const seg = window.location.hash.split('/')[1];
    return (TABS.find((t) => t.id === seg)?.id ?? 'project') as Tab;
  });
  const [data, setData] = useState<BasicData | null>(null);
  const [projects, setProjects] = useState<Project[]>([]);
  const [error, setError] = useState<string | null>(null);

  const [projectDraft, setProjectDraft] = useState<ProjectInput | null>(null);
  /** 工程档案自动保存：有没有未落库的改动、编辑版本号、最近一次保存时间 */
  const draftDirty = useRef(false);
  const draftVersion = useRef(0);
  const draftSaving = useRef(false);
  const draftRef = useRef<ProjectInput | null>(null);
  /** 单位名单的最新快照：自动保存的回调里读它，避免闭包里拿到旧 orgs */
  const orgsRef = useRef<Org[]>([]);
  const [draftSavedAt, setDraftSavedAt] = useState<number | null>(null);
  const [newProject, setNewProject] = useState<ProjectInput | null>(null);
  const [orgDraft, setOrgDraft] = useState<OrgInput | null>(null);
  const [crewDraft, setCrewDraft] = useState<CrewInput | null>(null);
  const [crewTrade, setCrewTrade] = useState('');
  const [personDraft, setPersonDraft] = useState<PersonInput | null>(null);
  /** 保存被后端挡下来时（如「项目经理只能有一个」）在弹窗里就近说清楚，不用去页面顶部找提示 */
  const [personError, setPersonError] = useState<string | null>(null);
  /** 工种/专业切到「自定义手填」模式：清单外的老值也走这里，不会被清掉 */
  const [tradeCustom, setTradeCustom] = useState(false);
  /** 排序规则记在本机：下次打开软件还是上次那套（loadSortRules 会校验坏数据） */
  const [sortRules, setSortRules] = useState<SortRule[]>(loadSortRules);
  const [sortOpen, setSortOpen] = useState(false);
  const sortWrapRef = useRef<HTMLDivElement | null>(null);
  /** 导出完在按钮上就地回一句「已导出」，不额外占一行 */
  const [exported, setExported] = useState<'ledger' | 'contacts' | 'project' | null>(null);
  const [personFilter, setPersonFilter] = useState<PersonFilter>(EMPTY_FILTER);
  const [locDraft, setLocDraft] = useState<LocationInput | null>(null);
  const [confirm, setConfirm] = useState<{ kind: Tab; id: string; label: string } | null>(null);
  const [projectConfirm, setProjectConfirm] = useState<
    { project: Project; usage: ProjectUsage } | null
  >(null);
  // 数据交换（导入/导出）面板
  const [ioOpen, setIoOpen] = useState(false);
  const [ioExport, setIoExport] = useState('');
  const [ioInput, setIoInput] = useState('');
  const [ioReport, setIoReport] = useState<ImportReport | null>(null);
  const [ioMsg, setIoMsg] = useState<string | null>(null);
  /** Excel 导入：选中的文件名与文件字节（xlsx 走 Rust 解析） */
  const [xlsxName, setXlsxName] = useState('');
  const [xlsxBytes, setXlsxBytes] = useState<Uint8Array | null>(null);
  const ioReportRef = useRef<HTMLDivElement | null>(null);
  /** 危大台账 Excel 导入完成后 +1，让台账页重读 */
  const [hazardReload, setHazardReload] = useState(0);

  /** 机构图部门表（v22）：人员台账的「归口部门」下拉直接用这套 */
  const [orgDepts, setOrgDepts] = useState<OrgDept[] | null>(null);
  /** 同一份结构里的岗位（v23 四级）：人员台账的「岗位」下拉要带上机构图里自定义的岗位 */
  const [orgStruct, setOrgStruct] = useState<OrgStructure | null>(null);

  /* 电子签名：只在人员台账的「编辑人员」弹窗里定义，其余页面按姓名调用 */
  const [signatures, setSignatures] = useState<Signature[]>([]);
  const [sigBusy, setSigBusy] = useState(false);
  const [sigMsg, setSigMsg] = useState<string | null>(null);
  const sigFileRef = useRef<HTMLInputElement | null>(null);

  const reload = useCallback(async () => {
    try {
      const [next, list, sigs] = await Promise.all([
        api.basicData(),
        api.projectList(),
        api.signatureList(),
      ]);
      setData(next);
      setProjects(list);
      setSignatures(sigs);
      orgsRef.current = next.orgs ?? [];
      void api
        .orgStructure(next.project.id)
        .then((st) => {
          setOrgStruct(st);
          setOrgDepts(st.departments);
        })
        .catch(() => {
          setOrgStruct(null);
          setOrgDepts(null);
        });
      // 工程档案有没落库的改动时不覆盖草稿：别让「保存别的数据触发的刷新」把手上输入冲掉
      if (!draftDirty.current) {
        setProjectDraft(next.project);
        draftRef.current = next.project;
      }
      setError(null);
    } catch (e) {
      setError(String(e));
    }
  }, []);

  /** 这个人存了签名没有（按姓名 trim 后全等，与导出侧匹配口径一致） */
  const sigOf = (name: string): Signature | undefined => {
    const n = name.trim();
    if (!n) return undefined;
    return signatures.find((s) => s.name.trim() === n && s.image.trim() !== '');
  };

  const uploadSignature = async (file: File, rawName: string) => {
    const name = rawName.trim();
    if (!name || !data) return;
    setSigBusy(true);
    setSigMsg(null);
    try {
      const image = await signatureToPng(file);
      const saved = await api.signatureSave({
        projectId: data.project.id,
        name,
        image,
      });
      setSignatures((prev) => [...prev.filter((s) => s.name !== saved.name), saved]);
      setSigMsg(`已保存「${saved.name}」的电子签名`);
    } catch (e) {
      setSigMsg(String(e));
    } finally {
      setSigBusy(false);
      if (sigFileRef.current) sigFileRef.current.value = '';
    }
  };

  const removeSignature = async (rawName: string) => {
    const name = rawName.trim();
    if (!name) return;
    setSigBusy(true);
    setSigMsg(null);
    try {
      await api.signatureDelete(name);
      setSignatures((prev) => prev.filter((s) => s.name.trim() !== name));
      setSigMsg(`已清除「${name}」的电子签名，导出时改用手写`);
    } catch (e) {
      setSigMsg(String(e));
    } finally {
      setSigBusy(false);
    }
  };

  /** 站在人员台账页签时重新读一次部门 / 岗位，别让机构图刚改的东西等到下次启动才出现 */
  useEffect(() => {
    if (tab !== 'person' && tab !== 'org') return;
    let alive = true;
    api
      .orgStructure(data?.project.id ?? '')
      .then((st) => {
        if (!alive) return;
        setOrgStruct(st);
        setOrgDepts(st.departments);
      })
      .catch(() => undefined);
    return () => {
      alive = false;
    };
  }, [tab, data?.project.id]);

  useEffect(() => {
    void reload();
  }, [reload]);

  const tree = useMemo<TreeItem[]>(() => {
    if (!data) return [];
    const byParent = new Map<string | null, Location[]>();
    data.locations.forEach((l) => {
      const key = l.parentId ?? null;
      const list = byParent.get(key) ?? [];
      list.push(l);
      byParent.set(key, list);
    });
    const out: TreeItem[] = [];
    const walk = (parentId: string | null, depth: number) => {
      (byParent.get(parentId) ?? []).forEach((node) => {
        const childCount = (byParent.get(node.id) ?? []).length;
        out.push({ ...node, depth, children: childCount });
        walk(node.id, depth + 1);
      });
    };
    walk(null, 0);
    return out;
  }, [data]);


  /** 人员列表：先按条件筛，再按多级排序规则排。部门 / 岗位的先后跟机构图一致 */
  const personOrder = useMemo<SortOrder>(
    () => ({
      depts: (orgDepts ?? []).map((d) => ({ id: d.id, name: d.name })),
      roles: roleOptionsFrom(orgStruct).flatMap((g) => g.roles),
    }),
    [orgDepts, orgStruct],
  );
  const persons = useMemo(() => {
    const all = data?.persons ?? [];
    const orgs = data?.orgs ?? [];
    return sortPersons(filterPersons(all, personFilter, orgs), sortRules, orgs, personOrder);
  }, [data, personFilter, sortRules, personOrder]);

  /** 筛选条里的候选项：岗位/工种取台账里实际出现过的值，按固定顺序兜底 */
  const personFacets = useMemo(() => {
    const all = data?.persons ?? [];
    const roles = new Set<string>();
    const trades = new Set<string>();
    all.forEach((p) => {
      // 选了「人员类别」就只列这一类里出现的岗位/工种，免得选出来是空表
      if (personFilter.category && personCategoryOfRole(p.role) !== personFilter.category) return;
      if (p.role.trim()) roles.add(p.role.trim());
      if (p.trade.trim()) trades.add(p.trade.trim());
    });
    return {
      roles: [...roles].sort((a, b) => {
        const ia = personOrder.roles.indexOf(a);
        const ib = personOrder.roles.indexOf(b);
        return (ia < 0 ? 9999 : ia) - (ib < 0 ? 9999 : ib) || a.localeCompare(b, 'zh');
      }),
      trades: [...trades].sort((a, b) => a.localeCompare(b, 'zh')),
    };
  }, [data, personFilter.category, personOrder]);

  const personFiltered =
    personFilter.query.trim() !== '' ||
    personFilter.orgId !== '' ||
    personFilter.category !== '' ||
    personFilter.role !== '' ||
    personFilter.trade !== '' ||
    personFilter.status !== '';

  /** 排序规则一变就落本机：改完关掉软件，下次打开还是这套顺序 */
  useEffect(() => {
    saveSortRules(sortRules);
  }, [sortRules]);

  /** 排序面板：点面板外或按 Esc 收起 */
  useEffect(() => {
    if (!sortOpen) return;
    const onDown = (e: MouseEvent) => {
      if (sortWrapRef.current && !sortWrapRef.current.contains(e.target as Node)) {
        setSortOpen(false);
      }
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setSortOpen(false);
    };
    document.addEventListener('mousedown', onDown);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onDown);
      document.removeEventListener('keydown', onKey);
    };
  }, [sortOpen]);

  /** 排序按钮上的摘要：单位↑ · 年龄↓ */
  const sortSummary = sortRules
    .map((r) => `${SORT_SHORT[r.key]}${r.dir === 'asc' ? '↑' : '↓'}`)
    .join(' · ');

  const patchSortRule = (index: number, patch: Partial<SortRule>) =>
    setSortRules((rules) => rules.map((r, i) => (i === index ? { ...r, ...patch } : r)));

  const addSortRule = () =>
    setSortRules((rules) => {
      const unused = PERSON_SORT_FIELDS.find((f) => !rules.some((r) => r.key === f.id));
      return rules.length >= PERSON_SORT_FIELDS.length || !unused
        ? rules
        : [...rules, { key: unused.id, dir: 'asc' }];
    });

  /** 打开导出文件夹（导出成功后不弹提示，靠这个常驻控件去看文件） */
  const openExports = async () => {
    try {
      await api.openExportsDir();
    } catch (e) {
      setError(String(e));
    }
  };

  /** 导出台账 / 项目通讯录：有筛选条件就导筛选结果，没筛就导整本，不用再选 */
  const exportPersons = async (kind: 'ledger' | 'contacts') => {
    if (!data) return;
    const orgs = data.orgs;
    const scope = personFiltered ? 'filtered' : 'all';
    const list = scope === 'all' ? sortPersons(data.persons, sortRules, orgs, personOrder) : persons;
    if (list.length === 0) {
      setError('没有可导出的人员，先调整筛选条件');
      return;
    }
    const rows: (string | number)[][] =
      kind === 'contacts'
        ? [
            ['序号', '姓名', '岗位', '所属单位', '联系电话'],
            ...list.map((p, i) => [
              i + 1,
              p.name,
              p.role,
              orgOf(orgs, p.orgId)?.name ?? '',
              textCell(p.phone),
            ]),
          ]
        : [
            [
              '序号',
              '姓名',
              '年龄',
              '人员类别',
              '岗位',
              '工种/专业',
              '所属单位',
              '单位类型',
              '联系电话',
              '身份证号',
              '证书类型',
              '证书编号',
              '有效期至',
              '进场日期',
              '状态',
              '民族',
              '家庭住址',
              '归口部门',
            ],
            ...list.map((p, i) => [
              i + 1,
              p.name,
              personAge(p) || '',
              (() => {
                const cat = personCategoryOfRole(p.role);
                return cat ? PERSON_CATEGORY_LABEL[cat] : '';
              })(),
              p.role,
              p.trade,
              orgOf(orgs, p.orgId)?.name ?? '',
              orgOf(orgs, p.orgId)?.kind ?? '',
              textCell(p.phone),
              textCell(p.idCardNo),
              p.certType,
              textCell(p.certNo),
              p.certExpire,
              p.entryDate,
              p.status || '在场',
              p.ethnicity,
              p.idAddress,
              deptNameOf(p),
            ]),
          ];
    const fileName =
      `${kind === 'contacts' ? '项目通讯录' : '人员台账'}` +
      `${scope === 'filtered' ? '_筛选' : ''}_${todayStamp()}.csv`;
    try {
      await api.saveTextExport('基础数据', fileName, csvText(rows));
      setError(null);
      setExported(kind);
      window.setTimeout(() => setExported((cur) => (cur === kind ? null : cur)), 2400);
    } catch (e) {
      setError(String(e));
    }
  };

  /** 班组台账：按单位归堆（施工 → 分包 → 其他），同单位内按施工工序（基础→主体→装饰→安装）、班组名排 */
  const crews = useMemo(() => {
    const list = [...(data?.crews ?? [])];
    const orgOf = (id: string | null) => data?.orgs.find((o) => o.id === id);
    const tradeWeight = (trade: string) => {
      const i = CREW_TRADES.indexOf(trade);
      return i < 0 ? CREW_TRADES.length : i;
    };
    list.sort((a, b) => {
      const oa = orgOf(a.orgId);
      const ob = orgOf(b.orgId);
      const wa = oa ? orgKindWeight(oa.kind) : 9;
      const wb = ob ? orgKindWeight(ob.kind) : 9;
      return (
        wa - wb ||
        (oa?.name ?? '').localeCompare(ob?.name ?? '', 'zh') ||
        tradeWeight(a.trade) - tradeWeight(b.trade) ||
        a.name.localeCompare(b.name, 'zh')
      );
    });
    return crewTrade ? list.filter((c) => c.trade === crewTrade) : list;
  }, [data, crewTrade]);

  /** 在场班组与总人数：写安全日志的「作业人数」时直接引用这个数 */
  const crewStats = useMemo(() => {
    const list = data?.crews ?? [];
    const onSite = list.filter((c) => (c.status || '在场') === '在场');
    return {
      total: list.length,
      onSite: onSite.length,
      headcount: onSite.reduce((sum, c) => sum + (c.headcount || 0), 0),
    };
  }, [data]);

  const switchProject = async (id: string) => {
    if (id === projectId) return;
    try {
      // 换工程前先把上一个工程没落库的改动存掉，再把草稿清干净换成新工程
      flushDraft();
      draftDirty.current = false;
      await api.projectSelect(id);
      await reloadBoot();
      await reload();
    } catch (e) {
      setError(String(e));
    }
  };

  /**
   * 五方责任主体：与参建单位同一个数据源。
   * - 显示：工程档案里存的名字只要对得上该类型某家单位就照它显示（多家时可指定）；
   *   对不上（历史手填 / 那家改名或被删）才回落到该类型名称排序第一家。
   * - 修改：在框里改名 = 改参建单位那家单位的名称；该类型还没有单位时直接建一家。
   *   所以两边永远同一个名字，不用再点「保存到参建单位」。
   */
  const partyNames = (kind: string) =>
    (data?.orgs ?? [])
      .filter((o) => o.kind === kind && o.name.trim())
      .map((o) => o.name)
      .sort((a, b) => a.localeCompare(b, 'zh-Hans-CN'));

  /** 同上，但从任意一份单位名单算（自动保存的回调里用最新快照） */
  const namesOfKind = (orgs: Org[], kind: string) =>
    orgs
      .filter((o) => o.kind === kind && o.name.trim())
      .map((o) => o.name)
      .sort((a, b) => a.localeCompare(b, 'zh-Hans-CN'));

  const partyValue = (kind: string, valueKey: PartyKey) => {
    const cur = (projectDraft?.[valueKey] ?? '').trim();
    const names = partyNames(kind);
    if (cur && names.includes(cur)) return cur;
    return names[0] ?? cur;
  };

  /**
   * 提交五方的名称。
   * 先把「参建单位」里那家（没有就新建）改成这个名字，再把这一列连同其他已显示的值一起落库。
   * 不落库的话，切换工具后按「库里找不到这个名字」回落到第一家，看起来就像没保存。
   */
  const commitParty = async (kind: string, valueKey: PartyKey, raw: string) => {
    if (!projectDraft) return;
    const name = raw.trim();
    const next = { ...projectDraft, [valueKey]: name };
    const parties: [string, PartyKey][] = [
      ['建设', 'ownerOrg'],
      ['勘察', 'surveyOrg'],
      ['设计', 'designOrg'],
      ['施工', 'contractorOrg'],
      ['监理', 'supervisorOrg'],
    ];
    for (const [k, key] of parties) {
      if (key !== valueKey) next[key] = partyValue(k, key);
    }
    setProjectDraft(next);
    draftRef.current = next;
    draftDirty.current = false;
    try {
      const sameKind = (data?.orgs ?? []).filter((o) => o.kind === kind);
      if (name && !sameKind.some((o) => o.name.trim() === name)) {
        const cur = (projectDraft[valueKey] ?? '').trim();
        const target = sameKind.find((o) => o.name.trim() === cur) ?? sameKind[0];
        if (target) {
          await api.orgSave({ ...target, name, projectId });
        } else {
          await api.orgSave({
            projectId,
            name,
            kind,
            contact: '',
            phone: '',
            qualification: '',
            licenseNo: '',
            licenseExpire: '',
            businessScope: '',
          });
        }
      }
      await api.projectSave(next);
      setDraftSavedAt(Date.now());
      await reload();
    } catch (e) {
      setError(String(e));
    }
  };

  const partyField = (
    label: string,
    kind: string,
    valueKey: PartyKey,
    basis?: 'half' | 'third',
  ) => {
    if (!projectDraft) return null;
    const names = partyNames(kind);
    return (
      <PartyField
        label={label}
        kind={kind}
        basis={basis}
        value={partyValue(kind, valueKey)}
        options={names}
        onCommit={(name) => void commitParty(kind, valueKey, name)}
      />
    );
  };

  /** 结构形式：库里存逗号分隔串，界面用多选下拉（可勾选预设，也可自定义追加） */
  const pickedStructures = useMemo(
    () =>
      (projectDraft?.structureTypes ?? '')
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean),
    [projectDraft?.structureTypes],
  );

  /** 结构形式下拉的候选项：常见做法 + 已自定义的值（否则取消勾选后就没法再选回来） */
  const structureOptions = useMemo(
    () => [...STRUCTURE_TYPES, ...pickedStructures.filter((s) => !STRUCTURE_TYPES.includes(s))],
    [pickedStructures],
  );

  const setStructures = (next: string[]) => {
    patchProject({ structureTypes: next.join(',') });
  };

  /* ======================= 工程档案：改动即自动保存 ======================= */

  /** 五方列表（自动保存与手动保存共用同一套解析口径） */
  const PARTY_LIST: [string, PartyKey][] = [
    ['建设', 'ownerOrg'],
    ['勘察', 'surveyOrg'],
    ['设计', 'designOrg'],
    ['施工', 'contractorOrg'],
    ['监理', 'supervisorOrg'],
  ];

  /** 草稿里该存的五方名称（按「名字对得上就用，对不上回落第一家」的规则） */
  const resolvedPayload = (draft: ProjectInput) => {
    const payload: ProjectInput = { ...draft };
    for (const [kind, key] of PARTY_LIST) {
      const cur = (draft[key] ?? '').trim();
      const names = namesOfKind(orgsRef.current, kind);
      payload[key] = cur && names.includes(cur) ? cur : names[0] ?? cur;
    }
    return payload;
  };

  /** 落库一次当前草稿；保存期间又有改动时，保存完仍保持「脏」让下一轮再存 */
  const persistDraft = useCallback(async () => {
    const draft = draftRef.current;
    if (!draft || !draftDirty.current || draftSaving.current) return;
    draftSaving.current = true;
    const version = draftVersion.current;
    try {
      const saved = await api.projectSave(resolvedPayload(draft));
      if (draftVersion.current === version) draftDirty.current = false;
      setData((prev) => (prev ? { ...prev, project: saved } : prev));
      setDraftSavedAt(Date.now());
      void api.projectList().then(setProjects);
    } catch (e) {
      setError(String(e));
    } finally {
      draftSaving.current = false;
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  /** 提交一处改动：立刻进草稿，600ms 没人再动手就自动落库 */
  const patchProject = (patch: Partial<ProjectInput>) => {
    draftVersion.current += 1;
    draftDirty.current = true;
    setProjectDraft((prev) => {
      const next = prev ? { ...prev, ...patch } : prev;
      draftRef.current = next;
      return next;
    });
  };

  useEffect(() => {
    if (!projectDraft) return;
    draftRef.current = projectDraft;
    if (!draftDirty.current) return;
    const timer = window.setTimeout(() => void persistDraft(), 600);
    return () => window.clearTimeout(timer);
  }, [projectDraft, persistDraft]);

  /** 切页签 / 离开页面时先把手上的改动存掉，别等 debounce */
  const flushDraft = () => {
    if (draftDirty.current) void persistDraft();
  };

  /** 离开本工具（切到别的工具页）时也把手上的改动落库 */
  useEffect(
    () => () => {
      if (draftDirty.current) void persistDraft();
    },
    [persistDraft],
  );

  /** 导出工程概况表（Word，标准公文版式）：前端拼 OOXML，落盘走 save_binary_export */
  const exportProjectSheet = async () => {
    if (!projectDraft) return;
    try {
      const d = projectDraft;
      const now = new Date();
      const bytes = buildProjectDocx(
        {
          name: d.name ?? '',
          code: d.code ?? '',
          category: d.category ?? '',
          address: d.address ?? '',
          ownerOrg: d.ownerOrg ?? '',
          surveyOrg: d.surveyOrg ?? '',
          designOrg: d.designOrg ?? '',
          contractorOrg: d.contractorOrg ?? '',
          supervisorOrg: d.supervisorOrg ?? '',
          permitNo: d.permitNo ?? '',
          buildArea: d.buildArea ?? 0,
          siteArea: d.siteArea ?? 0,
          investWan: d.investWan ?? 0,
          safetyCost: d.safetyCost ?? 0,
          unitCount: d.unitCount ?? 0,
          floorsAbove: d.floorsAbove ?? 0,
          floorsBelow: d.floorsBelow ?? 0,
          contractScope: d.contractScope ?? '',
          startDate: d.startDate ?? '',
          endDate: d.endDate ?? '',
          status: d.status ?? '',
          /* 导出按常见做法在前、自定义在后，顺序稳定，不受点击先后影响 */
          structureTypes: [
            ...STRUCTURE_TYPES.filter((s) => pickedStructures.includes(s)),
            ...pickedStructures.filter((s) => !STRUCTURE_TYPES.includes(s)),
          ].join(','),
        },
        { issueDate: `${now.getFullYear()}年${now.getMonth() + 1}月${now.getDate()}日` },
      );
      const safeName = (d.name || '未命名工程').replace(/[\\/:*?"<>|]/g, '_');
      await api.saveBinaryExport(
        '工程概况',
        `工程概况表_${safeName}_${todayStamp()}.docx`,
        bytesToBase64(bytes),
      );
      setExported('project');
    } catch (e) {
      setError(String(e));
    }
  };

  const saveProject = async () => {
    if (!projectDraft) return;
    try {
      // 五方责任主体与参建单位同源：保存前按同一套解析规则把名字并进草稿，
      // 免得这五列和界面看到的不是同一个名字（后端 save_project 还会再同步一次）。
      const saved = await api.projectSave(resolvedPayload(projectDraft));
      draftRef.current = saved;
      draftDirty.current = false;
      setProjectDraft(saved);
      setData((prev) => (prev ? { ...prev, project: saved } : prev));
      setDraftSavedAt(Date.now());
      setProjects(await api.projectList());
    } catch (e) {
      setError(String(e));
    }
  };

  const createProject = async () => {
    if (!newProject) return;
    if (!newProject.name.trim() || !newProject.code.trim()) {
      setError('工程名称与工程编号必填');
      return;
    }
    try {
      const created = await api.projectSave(newProject);
      await api.projectSelect(created.id);
      setNewProject(null);
      await reloadBoot();
      await reload();
      setTab('project');
    } catch (e) {
      setError(String(e));
    }
  };

  const runDelete = async () => {
    if (!confirm) return;
    try {
      if (confirm.kind === 'org') await api.orgDelete(confirm.id);
      if (confirm.kind === 'person') await api.personDelete(confirm.id);
      if (confirm.kind === 'crew') await api.crewDelete(confirm.id);
      if (confirm.kind === 'location') await api.locationDelete(confirm.id);
      setConfirm(null);
      await reload();
    } catch (e) {
      setError(String(e));
    }
  };

  /** 归档 / 取消归档：归档只是收进「已归档」分组，数据全部保留 */
  const toggleArchive = async () => {
    if (!data) return;
    try {
      await api.projectArchive(data.project.id, !data.project.archived);
      await reloadBoot();
      await reload();
    } catch (e) {
      setError(String(e));
    }
  };

  /** 删除前先算影响范围，让用户看清会连带删掉多少条 */
  const askDeleteProject = async () => {
    if (!data) return;
    try {
      const usage = await api.projectUsage(data.project.id);
      setProjectConfirm({ project: data.project, usage });
    } catch (e) {
      setError(String(e));
    }
  };

  const runDeleteProject = async () => {
    if (!projectConfirm) return;
    try {
      await api.projectDelete(projectConfirm.project.id);
      setProjectConfirm(null);
      await reloadBoot();
      await reload();
    } catch (e) {
      setError(String(e));
    }
  };

  /* ---- 数据交换 ---- */
  const openIo = async () => {
    setIoOpen(true);
    setIoReport(null);
    setIoMsg(null);
    try {
      setIoExport(await api.basicExport());
    } catch (e) {
      setIoMsg(String(e));
    }
  };

  const exportToFile = async () => {
    try {
      const path = await api.basicExportFile();
      setIoMsg(`已写入：${path}`);
    } catch (e) {
      setIoMsg(String(e));
    }
  };

  const runImport = async (dryRun: boolean) => {
    if (!ioInput.trim()) {
      setIoMsg('先把 JSON 粘进下面的输入框');
      return;
    }
    try {
      const report = await api.basicImport(ioInput, dryRun);
      setIoReport(report);
      setIoMsg(dryRun ? '试运行完成，没有写入任何数据' : '导入完成');
      // 报告在面板下方，滚过去让用户直接看到结果
      window.setTimeout(() => ioReportRef.current?.scrollIntoView({ block: 'start' }), 60);
      if (!dryRun) {
        await reloadBoot();
        await reload();
      }
    } catch (e) {
      setIoReport(null);
      setIoMsg(String(e));
    }
  };

  /* ---- Excel 导入：选文件 → 试运行 / 执行，走与 JSON 同一套报告 ---- */
  const pickXlsx = async (file: File | null) => {
    if (!file) return;
    try {
      const buf = new Uint8Array(await file.arrayBuffer());
      setXlsxName(file.name);
      setXlsxBytes(buf);
      setIoReport(null);
      setIoMsg(`已选择 ${file.name}（${Math.max(1, Math.round(buf.byteLength / 1024))} KB）`);
    } catch (e) {
      setXlsxBytes(null);
      setXlsxName('');
      setIoMsg(String(e));
    }
  };

  const runXlsx = async (dryRun: boolean) => {
    if (!xlsxBytes) {
      setIoMsg('先选一个 .xlsx 文件');
      return;
    }
    try {
      const report = await api.basicImportXlsx(Array.from(xlsxBytes), dryRun);
      setIoReport(report);
      setIoMsg(dryRun ? '试运行完成，没有写入任何数据' : '导入完成');
      window.setTimeout(() => ioReportRef.current?.scrollIntoView({ block: 'start' }), 60);
      if (!dryRun) {
        await reloadBoot();
        await reload();
      }
    } catch (e) {
      setIoReport(null);
      setIoMsg(String(e));
    }
  };

  const saveTemplate = async () => {
    try {
      const path = await api.basicImportTemplate();
      setIoMsg(`模板已写到 ${path}`);
      await api.revealFile(path);
    } catch (e) {
      setIoMsg(String(e));
    }
  };

  const saveOrg = async () => {
    if (!orgDraft) return;
    if (!orgDraft.name.trim()) {
      setError('单位名称不能为空');
      return;
    }
    try {
      await api.orgSave({ ...orgDraft, projectId });
      setOrgDraft(null);
      await reload();
    } catch (e) {
      setError(String(e));
    }
  };

  const savePerson = async () => {
    if (!personDraft) return;
    setPersonError(null);
    if (!personDraft.name.trim()) {
      setPersonError('姓名不能为空');
      return;
    }
    const idCard = personDraft.idCardNo.trim();
    if (idCard && !idCardLooksValid(idCard)) {
      setPersonError('身份证号应为 15 位或 18 位（18 位末位可为 X）');
      return;
    }
    if (!Number.isFinite(personDraft.age) || personDraft.age < 0 || personDraft.age > 150) {
      setPersonError('年龄应在 0～150 之间（0 表示未登记）');
      return;
    }
    try {
      await api.personSave({ ...personDraft, idCardNo: idCard, projectId });
      setPersonError(null);
      setPersonDraft(null);
      await reload();
    } catch (e) {
      setPersonError(String(e).replace(/^.*?[:：]\s*/, ''));
    }
  };

  const saveCrew = async () => {
    if (!crewDraft) return;
    if (!crewDraft.name.trim()) {
      setError('班组名称不能为空');
      return;
    }
    const headcount = Number(crewDraft.headcount);
    if (!Number.isFinite(headcount) || headcount < 0 || headcount > 2000) {
      setError('班组人数应在 0～2000 之间（0 表示暂未登记）');
      return;
    }
    try {
      await api.crewSave({ ...crewDraft, headcount: Math.round(headcount), projectId });
      setCrewDraft(null);
      await reload();
    } catch (e) {
      setError(String(e));
    }
  };

  const saveLocation = async () => {
    if (!locDraft) return;
    if (!locDraft.name.trim()) {
      setError('部位名称不能为空');
      return;
    }
    try {
      await api.locationSave({ ...locDraft, projectId });
      setLocDraft(null);
      await reload();
    } catch (e) {
      setError(String(e));
    }
  };

  const orgName = (id: string | null) => data?.orgs.find((o) => o.id === id)?.name ?? '—';
  /** 归口部门候选：机构图部门表（v22）+ 台账里只剩名字的老值 */
  const deptOptions: { id: string; name: string }[] = (() => {
    const out = (orgDepts ?? []).map((d) => ({ id: d.id, name: d.name }));
    const known = new Set(out.map((d) => d.name));
    (data?.persons ?? []).forEach((p) => {
      const name = (p.dept ?? '').trim();
      if (name && !known.has(name)) {
        known.add(name);
        out.push({ id: '', name });
      }
    });
    return out;
  })();
  /** 岗位候选：直接用机构图那套（正职 / 副职 / 班子成员 / 各部门 / 一线作业人员）。
   *  图上没有的岗位这里也选不到，选完一定能在机构图上找到人；机构图一个岗位都没有时退回固定清单。 */
  const personRoleGroups = useMemo(() => roleOptionsFrom(orgStruct), [orgStruct]);
  const personRoleFlat = useMemo(() => personRoleGroups.flatMap((g) => g.roles), [personRoleGroups]);

  const deptNameOf = (p: { deptId: string; dept: string }) =>
    (orgDepts ?? []).find((d) => d.id === p.deptId)?.name ?? p.dept ?? '';
  const orgKind = (id: string | null) => data?.orgs.find((o) => o.id === id)?.kind ?? '';

  return (
    <div className="canvas-inner">
      <div className="filters">
        <div className="segmented" role="tablist" aria-label="基础数据分类">
          {TABS.map((t) => (
            <button
              key={t.id}
              role="tab"
              aria-selected={tab === t.id}
              className={tab === t.id ? 'is-active' : ''}
              onClick={() => {
                flushDraft();
                setTab(t.id);
              }}
            >
              {t.label}
            </button>
          ))}
        </div>
        <div style={{ flex: 1 }} />
        <Button variant="quiet" onClick={() => void openIo()}>
          导入 / 导出
        </Button>
        {/* 导出成功后不弹提示，用这个常驻控件直接去看文件；和「导入 / 导出」放在一起 */}
        <ExportsButton onClick={() => void openExports()} />
        {tab === 'person' ? (
          <Button
            variant="primary"
            onClick={() => {
              setPersonDraft({
                projectId,
                orgId: null,
                name: '',
                role: '施工员',
                phone: '',
                idCardNo: '',
                idAddress: '',
                age: 0,
                ethnicity: '汉族',
                certType: '安全生产考核合格证（C证）',
                certNo: '',
                certExpire: '',
                trade: '土建',
                entryDate: '',
                status: '在场',
                dept: '',
                deptId: '',
              });
              setTradeCustom(false);
              setTab('person');
            }}
          >
            ＋ 新增人员
          </Button>
        ) : null}
      </div>

      {error ? <div className="notice"><strong>提示：</strong>{error}</div> : null}

      {!data ? (
        <div className="card" style={{ color: 'var(--label-secondary)' }}>正在读取基础数据…</div>
      ) : tab === 'project' && projectDraft ? (
        <div className="stack">
          <div className="filters">
            <span className="toolbar-meta">当前工程</span>
            <select
              className="select"
              style={{ maxWidth: 360 }}
              value={projectId}
              onChange={(e) => void switchProject(e.target.value)}
              aria-label="切换当前工程"
            >
              {[
                { label: '在用工程', list: projects.filter((p) => !p.archived) },
                { label: '已归档', list: projects.filter((p) => p.archived) },
              ]
                .filter((g) => g.list.length > 0)
                .map((g) => (
                  <optgroup key={g.label} label={g.label}>
                    {g.list.map((p) => (
                      <option key={p.id} value={p.id}>
                        {p.name}（{p.code}）
                      </option>
                    ))}
                  </optgroup>
                ))}
            </select>
            <div style={{ flex: 1 }} />
            <Button variant="secondary" onClick={() => setNewProject(blankProject())}>
              ＋ 新建工程
            </Button>
          </div>

          <div className="card">
            <div className="card-head">
              <span className="card-title">
                工程档案
                {data.project.archived ? <Badge tone="blue">已归档</Badge> : null}
              </span>
              <span className="card-hint">所有工具的数据都挂在这条工程下</span>
              <span className="card-hint" style={{ marginLeft: 'auto' }} aria-live="polite">
                {draftSavedAt
                  ? `已自动保存 ${new Date(draftSavedAt).toLocaleTimeString('zh-CN', {
                      hour: '2-digit',
                      minute: '2-digit',
                    })}`
                  : '填写后自动保存'}
              </span>
            </div>
            <div className="form-grid is-dense">
              <Field label="工程名称" basis="half">
                <input
                  className="input"
                  value={projectDraft.name}
                  onChange={(e) => patchProject({ name: e.target.value })}
                />
              </Field>
              <Field label="工程编号" basis="half">
                <input
                  className="input"
                  value={projectDraft.code}
                  onChange={(e) => patchProject({ code: e.target.value })}
                />
              </Field>
              <FormBreak />
              <Field label="工程地址" span2>
                <input
                  className="input"
                  value={projectDraft.address}
                  onChange={(e) => patchProject({ address: e.target.value })}
                />
              </Field>
              <FormBreak />
              {partyField('建设单位', '建设', 'ownerOrg', 'third')}
              {partyField('施工单位', '施工', 'contractorOrg', 'third')}
              {partyField('监理单位', '监理', 'supervisorOrg', 'third')}
              <FormBreak />
              {partyField('设计单位', '设计', 'designOrg', 'half')}
              {partyField('勘察单位', '勘察', 'surveyOrg', 'half')}
              <FormBreak />
              <Field label="工程类别">
                <input
                  className="input"
                  placeholder="房屋建筑 / 市政 / 房建 + 市政"
                  value={projectDraft.category}
                  onChange={(e) => patchProject({ category: e.target.value })}
                />
              </Field>
              <Field label="工程状态">
                <select
                  className="select"
                  value={projectDraft.status}
                  onChange={(e) => patchProject({ status: e.target.value })}
                >
                  {PROJECT_STATUS.map((s) => (
                    <option key={s} value={s}>
                      {s}
                    </option>
                  ))}
                </select>
              </Field>
              <Field label="施工许可证号">
                <input
                  className="input"
                  placeholder="如 川建施许〔2026〕017号"
                  value={projectDraft.permitNo}
                  onChange={(e) => patchProject({ permitNo: e.target.value })}
                />
              </Field>
              <Field label="建筑面积（㎡）">
                <NumInput
                  value={projectDraft.buildArea ?? 0}
                  onChange={(n) => patchProject({ buildArea: n })}
                />
              </Field>
              <Field label="占地面积（㎡）">
                <NumInput
                  value={projectDraft.siteArea ?? 0}
                  onChange={(n) => patchProject({ siteArea: n })}
                />
              </Field>
              <Field label="工程造价（万元）">
                <NumInput
                  value={projectDraft.investWan ?? 0}
                  onChange={(n) => patchProject({ investWan: n })}
                />
              </Field>
              <Field label="安全文明施工费（元）">
                <NumInput
                  value={projectDraft.safetyCost ?? 0}
                  onChange={(n) => patchProject({ safetyCost: n })}
                />
              </Field>
              <Field label="单体数量（栋）">
                <NumInput
                  integer
                  value={projectDraft.unitCount ?? 0}
                  onChange={(n) => patchProject({ unitCount: n })}
                />
              </Field>
              <Field label="地上层数（层）">
                <NumInput
                  ariaLabel="地上层数"
                  integer
                  value={projectDraft.floorsAbove ?? 0}
                  onChange={(n) => patchProject({ floorsAbove: n })}
                />
              </Field>
              <Field label="地下层数（层）">
                <NumInput
                  ariaLabel="地下层数"
                  integer
                  value={projectDraft.floorsBelow ?? 0}
                  onChange={(n) => patchProject({ floorsBelow: n })}
                />
              </Field>
              <Field label="结构形式" span2>
                <MenuSelect
                  multiple
                  ariaLabel="结构形式"
                  placeholder="选择或添加"
                  value={pickedStructures}
                  options={structureOptions}
                  onChange={setStructures}
                  onAddCustom={(v) => {
                    if (!pickedStructures.includes(v)) setStructures([...pickedStructures, v]);
                  }}
                  customPlaceholder="其他结构形式"
                />
              </Field>
              <Field label="承包范围" span2>
                <AutoTextarea
                  ariaLabel="承包范围"
                  placeholder="如 施工图范围内的土建、安装、装饰及室外配套工程"
                  value={projectDraft.contractScope ?? ''}
                  onChange={(v) => patchProject({ contractScope: v })}
                />
              </Field>
              <Field label="开工日期">
                <input
                  className="input"
                  type="date"
                  value={projectDraft.startDate}
                  onChange={(e) => patchProject({ startDate: e.target.value })}
                />
              </Field>
              <Field label="计划竣工">
                <input
                  className="input"
                  type="date"
                  value={projectDraft.endDate}
                  onChange={(e) => patchProject({ endDate: e.target.value })}
                />
              </Field>
            </div>
            <div
              className="sheet-foot"
              style={{ borderTop: 0, background: 'transparent', padding: 'var(--space-4) 0 0' }}
            >
              <Button variant="quiet" onClick={toggleArchive}>
                {data.project.archived ? '取消归档' : '归档工程'}
              </Button>
              <Button variant="quiet" onClick={askDeleteProject} disabled={projects.length <= 1}>
                删除工程
              </Button>
              <Button variant="quiet" onClick={exportProjectSheet}>
                {exported === 'project' ? '已导出' : '导出工程概况表'}
              </Button>
              <div style={{ flex: 1 }} />
              <Button
                variant="quiet"
                onClick={() => {
                  // 回到库里最近一次保存的值（自动保存已生效，这里只用于撤销还没落库的输入）
                  draftRef.current = data.project;
                  draftDirty.current = false;
                  setProjectDraft(data.project);
                }}
              >
                还原
              </Button>
              <Button variant="primary" onClick={saveProject}>
                保存工程档案
              </Button>
            </div>
          </div>
        </div>
      ) : tab === 'org' ? (
        <div className="stack">
          <div className="filters">
            <span className="toolbar-meta">资质与安许证是分包准入审查的依据，可被人员台账引用</span>
            <div style={{ flex: 1 }} />
            <Button
              variant="primary"
              onClick={() =>
                setOrgDraft({
                  projectId,
                  name: '',
                  kind: '分包',
                  contact: '',
                  phone: '',
                  qualification: '',
                  licenseNo: '',
                  licenseExpire: '',
                  businessScope: '',
                })
              }
            >
              ＋ 新增单位
            </Button>
          </div>
          {data.orgs.length === 0 ? (
            <div className="card"><Empty title="还没有参建单位" hint="先添加施工、监理、分包单位。" /></div>
          ) : (
            <div className="table-wrap">
              <table className="data">
                <thead>
                  <tr>
                    <th>单位名称</th>
                    <th style={{ width: 78 }}>类型</th>
                    <th>业务范围</th>
                    <th style={{ width: 170 }}>资质等级</th>
                    <th style={{ width: 170 }}>安许证有效期</th>
                    <th style={{ width: 92 }}>联系人</th>
                    <th style={{ width: 126 }}>电话</th>
                    <th style={{ width: 108 }}>操作</th>
                  </tr>
                </thead>
                <tbody>
                  {(data?.orgs ?? []).map((o) => {
                    const tone = expiryTone(o.licenseExpire);
                    return (
                      <tr key={o.id}>
                        <td>{o.name}</td>
                        <td><Badge>{o.kind || '—'}</Badge></td>
                        <td className="cell-wrap" title={o.businessScope || ''}>
                          {o.businessScope || '—'}
                        </td>
                        <td>{o.qualification || '—'}</td>
                        <td className="mono">
                          {o.licenseExpire ? (
                            <div className="cell-inline">
                              <span>{o.licenseExpire}</span>
                              {tone ? <Badge tone={tone}>{shortExpiry(o.licenseExpire)}</Badge> : null}
                            </div>
                          ) : (
                            '—'
                          )}
                        </td>
                        <td>{o.contact || '—'}</td>
                        <td className="mono">{o.phone || '—'}</td>
                        <td className="actions">
                          <div>
                            <Button size="sm" variant="quiet" onClick={() => setOrgDraft({ ...o })}>
                              编辑
                            </Button>
                            <Button
                              size="sm"
                              variant="quiet"
                              style={{ color: 'var(--system-red)' }}
                              onClick={() => setConfirm({ kind: 'org', id: o.id, label: o.name })}
                            >
                              删除
                            </Button>
                          </div>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </div>
      ) : tab === 'crew' ? (
        <div className="stack">
          <div className="filters">
            <span className="toolbar-meta">
              班组是班前教育、安全交底和日志「作业人数」的落点；人数按进退场在这里更新
            </span>
            <div style={{ flex: 1 }} />
            <select
              className="select"
              style={{ maxWidth: 200 }}
              value={crewTrade}
              onChange={(e) => setCrewTrade(e.target.value)}
              aria-label="按班组类别筛选"
            >
              <option value="">全部类别</option>
              {CREW_TRADE_GROUPS.map((g) => (
                <optgroup key={g.group} label={g.group}>
                  {g.trades.map((t) => (
                    <option key={t} value={t}>{t}</option>
                  ))}
                </optgroup>
              ))}
            </select>
            <Button
              variant="primary"
              onClick={() =>
                setCrewDraft({
                  projectId,
                  name: '',
                  trade: crewTrade || '木工',
                  orgId: null,
                  leader: '',
                  phone: '',
                  headcount: 0,
                  entryDate: '',
                  status: '在场',
                })
              }
            >
              ＋ 新增班组
            </Button>
          </div>

          {crewStats.total > 0 ? (
            <div className="stat-grid">
              <div className="stat">
                <span className="stat-label">在场班组</span>
                <span className="stat-value">
                  {crewStats.onSite}
                  <span style={{ fontSize: 'var(--text-footnote)', color: 'var(--label-secondary)' }}> 个</span>
                </span>
              </div>
              <div className="stat">
                <span className="stat-label">在场作业人数</span>
                <span className="stat-value">
                  {crewStats.headcount}
                  <span style={{ fontSize: 'var(--text-footnote)', color: 'var(--label-secondary)' }}> 人</span>
                </span>
              </div>
              <div className="stat">
                <span className="stat-label">已退场班组</span>
                <span className="stat-value">{crewStats.total - crewStats.onSite}</span>
              </div>
            </div>
          ) : null}

          {data.crews.length === 0 ? (
            <div className="card">
              <Empty
                title="还没有作业班组"
                hint="按劳务分包队伍建档，填上负责人、电话与当前人数，日志里写作业人数就不用再翻纸质台账。"
              />
            </div>
          ) : crews.length === 0 ? (
            <div className="card">
              <Empty title={`没有「${crewTrade}」类班组`} hint="换个类别，或把班组类别改过来。" />
            </div>
          ) : (
            <div className="table-wrap">
              <table className="data">
                <thead>
                  <tr>
                    <th style={{ width: 150 }}>班组名称 / 类别</th>
                    <th style={{ width: 190 }}>所属单位</th>
                    <th style={{ width: 104 }}>负责人</th>
                    <th style={{ width: 132 }}>负责人电话</th>
                    <th style={{ width: 82 }}>当前人数</th>
                    <th style={{ width: 110 }}>进场日期</th>
                    <th style={{ width: 74 }}>状态</th>
                    <th style={{ width: 118 }}>操作</th>
                  </tr>
                </thead>
                <tbody>
                  {crews.map((c) => {
                    const org = data.orgs.find((o) => o.id === c.orgId);
                    return (
                      <tr key={c.id}>
                        <td>
                          <div className="cell-stack">
                            <span>{c.name}</span>
                            <span className="cell-sub">{c.trade || '未分类'}</span>
                          </div>
                        </td>
                        <td className="cell-wrap">
                          {org ? (
                            <div className="cell-stack">
                              <span>{org.name}</span>
                              <span className="cell-sub">{org.kind || '—'}</span>
                            </div>
                          ) : (
                            <span className="cell-sub">未指定单位</span>
                          )}
                        </td>
                        <td>{c.leader || '—'}</td>
                        <td className="mono">{c.phone || '—'}</td>
                        <td>
                          {c.headcount > 0 ? (
                            <span>{c.headcount} 人</span>
                          ) : (
                            <span className="cell-sub">未登记</span>
                          )}
                        </td>
                        <td className="mono">{c.entryDate || '—'}</td>
                        <td>
                          <Badge tone={c.status === '在场' ? 'green' : 'default'}>
                            {c.status || '在场'}
                          </Badge>
                        </td>
                        <td className="actions">
                          <div>
                            <Button size="sm" variant="quiet" onClick={() => setCrewDraft({ ...c })}>
                              编辑
                            </Button>
                            <Button
                              size="sm"
                              variant="quiet"
                              style={{ color: 'var(--system-red)' }}
                              onClick={() => setConfirm({ kind: 'crew', id: c.id, label: c.name })}
                            >
                              删除
                            </Button>
                          </div>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </div>
      ) : tab === 'person' ? (
        <div className="stack">
          <div className="filters filters--wrap">
            <input
              className="input"
              style={{ width: 160 }}
              placeholder="搜姓名 / 电话 / 证号"
              value={personFilter.query}
              onChange={(e) => setPersonFilter((f) => ({ ...f, query: e.target.value }))}
              aria-label="搜索人员"
            />
            <select
              className="select"
              style={{ width: 136 }}
              value={personFilter.orgId}
              onChange={(e) => setPersonFilter((f) => ({ ...f, orgId: e.target.value }))}
              aria-label="按所属单位筛选"
            >
              <option value="">全部单位</option>
              {data.orgs.map((o) => (
                <option key={o.id} value={o.id}>
                  {o.name}
                </option>
              ))}
            </select>
            <select
              className="select"
              style={{ width: 124 }}
              value={personFilter.category}
              onChange={(e) =>
                setPersonFilter((f) => ({ ...f, category: e.target.value as PersonFilter['category'] }))
              }
              aria-label="按人员类别筛选"
            >
              <option value="">全部类别</option>
              <option value="manage">管理人员</option>
              <option value="worker">一线作业人员</option>
            </select>
            <select
              className="select"
              style={{ width: 116 }}
              value={personFilter.role}
              onChange={(e) => setPersonFilter((f) => ({ ...f, role: e.target.value }))}
              aria-label="按岗位筛选"
            >
              <option value="">全部岗位</option>
              {personFacets.roles.map((r) => (
                <option key={r} value={r}>
                  {r}
                </option>
              ))}
            </select>
            <select
              className="select"
              style={{ width: 116 }}
              value={personFilter.trade}
              onChange={(e) => setPersonFilter((f) => ({ ...f, trade: e.target.value }))}
              aria-label="按工种筛选"
            >
              <option value="">全部工种</option>
              {personFacets.trades.map((t) => (
                <option key={t} value={t}>
                  {t}
                </option>
              ))}
            </select>
            <select
              className="select"
              style={{ width: 104 }}
              value={personFilter.status}
              onChange={(e) => setPersonFilter((f) => ({ ...f, status: e.target.value }))}
              aria-label="按在场状态筛选"
            >
              <option value="">全部状态</option>
              {PERSON_STATUS.map((s) => (
                <option key={s} value={s}>
                  {s}
                </option>
              ))}
            </select>
            <div className="sort-wrap" ref={sortWrapRef}>
              <Button
                size="sm"
                variant="secondary"
                aria-expanded={sortOpen}
                onClick={() => setSortOpen((v) => !v)}
              >
                排序：{sortSummary} ⌄
              </Button>
              {sortOpen ? (
                <div className="sort-panel" role="dialog" aria-label="排序规则">
                  <div className="sort-panel-head">
                    <span>排序规则</span>
                    <span className="sort-panel-hint">先按第 1 条，值相同再看下一条</span>
                  </div>
                  {sortRules.map((rule, i) => (
                    <div className="sort-row" key={`${rule.key}-${i}`}>
                      <span className="sort-index">{i + 1}</span>
                      <select
                        className="select"
                        value={rule.key}
                        onChange={(e) =>
                          patchSortRule(i, { key: e.target.value as PersonSortKey })
                        }
                        aria-label={`第 ${i + 1} 级排序字段：${SORT_FIELD_LABEL[rule.key]}`}
                      >
                        {PERSON_SORT_FIELDS.map((f) => (
                          <option key={f.id} value={f.id} disabled={sortRules.some((r, j) => j !== i && r.key === f.id)}>
                            {f.label}
                          </option>
                        ))}
                      </select>
                      <button
                        type="button"
                        className="sort-dir"
                        onClick={() => patchSortRule(i, { dir: rule.dir === 'asc' ? 'desc' : 'asc' })}
                        aria-label={`第 ${i + 1} 级排序方向`}
                      >
                        {rule.dir === 'asc' ? '升序 ↑' : '降序 ↓'}
                      </button>
                      <button
                        type="button"
                        className="icon-btn"
                        onClick={() => setSortRules((rules) => rules.filter((_, j) => j !== i))}
                        disabled={sortRules.length <= 1}
                        aria-label="删除这一级排序"
                        title="删除这一级排序"
                      >
                        ✕
                      </button>
                    </div>
                  ))}
                  <button
                    type="button"
                    className="sort-add"
                    onClick={addSortRule}
                    disabled={sortRules.length >= PERSON_SORT_FIELDS.length}
                  >
                    ＋ 添加排序字段
                  </button>
                </div>
              ) : null}
            </div>
            <Button
              size="sm"
              variant="secondary"
              onClick={() => void exportPersons('ledger')}
            >
              {exported === 'ledger' ? '已导出 ✓' : '导出台账'}
            </Button>
            <Button
              size="sm"
              variant="secondary"
              onClick={() => void exportPersons('contacts')}
            >
              {exported === 'contacts' ? '已导出 ✓' : '通讯录'}
            </Button>
            <span className="list-count">
              {personFiltered
                ? `筛选出 ${persons.length} / ${data.persons.length} 人`
                : `共 ${persons.length} 人`}
              {personFiltered ? (
                <button
                  type="button"
                  className="link-btn"
                  onClick={() => setPersonFilter(EMPTY_FILTER)}
                >
                  清空筛选
                </button>
              ) : null}
            </span>
          </div>
          {data.persons.length === 0 ? (
            <div className="card"><Empty title="还没有人员" hint="添加管理人员与特种作业人员。" /></div>
          ) : persons.length === 0 ? (
            <div className="card">
              <Empty
                title="没有符合条件的人员"
                hint="换个筛选条件，或点「清空筛选」回到全部人员。"
              />
              <div className="filters" style={{ justifyContent: 'center' }}>
                <Button size="sm" variant="secondary" onClick={() => setPersonFilter(EMPTY_FILTER)}>
                  清空筛选
                </Button>
              </div>
            </div>
          ) : (
            <>
              <div className="table-wrap">
                <table className="data">
                  <thead>
                    <tr>
                      <th style={{ width: 82 }}>姓名 / 年龄</th>
                      <th style={{ width: 92 }}>类别</th>
                      <th style={{ width: 104 }}>岗位 / 工种</th>
                      <th style={{ width: 104 }}>归口部门</th>
                      <th style={{ width: 124 }}>所属单位</th>
                      <th style={{ width: 170 }}>身份证号 / 住址</th>
                      <th style={{ width: 112 }}>证书类型</th>
                      <th style={{ width: 142 }}>证件编号</th>
                      <th style={{ width: 132 }}>有效期至</th>
                      <th style={{ width: 70 }}>状态</th>
                      <th style={{ width: 118 }}>操作</th>
                    </tr>
                  </thead>
                <tbody>
                  {persons.map((p) => {
                    const tone = expiryTone(p.certExpire);
                    const identity = [personAge(p) ? `${personAge(p)} 岁` : '', p.ethnicity || '']
                      .filter(Boolean)
                      .join(' · ');
                    return (
                      <tr key={p.id}>
                        <td>
                          <div className="cell-stack">
                            <span>
                              {p.name}
                              {sigOf(p.name) ? <SigMark name={p.name} /> : null}
                            </span>
                            <span className="cell-sub">{identity || '—'}</span>
                          </div>
                        </td>
                        <td>
                          {(() => {
                            const cat = personCategoryOfRole(p.role);
                            return cat ? (
                              <Badge tone={cat === 'manage' ? 'blue' : 'green'}>
                                {PERSON_CATEGORY_LABEL[cat]}
                              </Badge>
                            ) : (
                              <span className="cell-sub">未分类</span>
                            );
                          })()}
                        </td>
                        <td>
                          <div className="cell-stack">
                            <span>{p.role || '—'}</span>
                            {p.trade ? <span className="cell-sub">{p.trade}</span> : null}
                          </div>
                        </td>
                        <td>
                          {deptNameOf(p) ? (
                            <span>{deptNameOf(p)}</span>
                          ) : (
                            <span className="cell-sub">按岗位</span>
                          )}
                        </td>
                        <td className="cell-wrap">
                          {p.orgId ? (
                            <div className="cell-stack">
                              <span>{orgName(p.orgId)}</span>
                              <span className="cell-sub">{orgKind(p.orgId) || '—'}</span>
                            </div>
                          ) : (
                            <span className="cell-sub">未指定单位</span>
                          )}
                        </td>
                        <td className="cell-wrap">
                          {p.idCardNo || p.idAddress ? (
                            <div className="cell-stack">
                              <span className="mono">{p.idCardNo || '—'}</span>
                              {p.idAddress ? (
                                <span className="cell-sub" title={p.idAddress}>{p.idAddress}</span>
                              ) : null}
                            </div>
                          ) : (
                            '—'
                          )}
                        </td>
                        <td className="cell-wrap" title={p.certType || ''}>
                          {p.certType ? (
                            <div className="cell-stack">
                              <span>{certMain(p.certType)}</span>
                              {certSub(p.certType) ? (
                                <span className="cell-sub">{certSub(p.certType)}</span>
                              ) : null}
                            </div>
                          ) : (
                            '—'
                          )}
                        </td>
                        <td className="mono">{p.certNo || '—'}</td>
                        <td className="mono">
                          {p.certExpire ? (
                            <div className="cell-inline">
                              <span>{p.certExpire}</span>
                              {tone ? <Badge tone={tone}>{shortExpiry(p.certExpire)}</Badge> : null}
                            </div>
                          ) : (
                            '—'
                          )}
                        </td>
                        <td>
                          <Badge tone={p.status === '在场' ? 'green' : 'default'}>{p.status || '在场'}</Badge>
                        </td>
                        <td className="actions">
                          <div>
                            <Button size="sm" variant="quiet" onClick={() => { setTradeCustom(false); setPersonDraft({ ...p }); }}>
                              编辑
                            </Button>
                            <Button
                              size="sm"
                              variant="quiet"
                              style={{ color: 'var(--system-red)' }}
                              onClick={() => setConfirm({ kind: 'person', id: p.id, label: p.name })}
                            >
                              删除
                            </Button>
                          </div>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
            </>
          )}
        </div>
      ) : tab === 'location' ? (
        <div className="stack">
          <div className="filters">
            <span className="toolbar-meta">层级建议：单体 → 楼层 → 部位，写日志时按这个层级描述部位</span>
            <div style={{ flex: 1 }} />
            <Button
              variant="primary"
              onClick={() => setLocDraft({ projectId, parentId: null, name: '', kind: '单体' })}
            >
              ＋ 新增单体
            </Button>
          </div>
          {tree.length === 0 ? (
            <div className="card"><Empty title="还没有部位" hint="先建单体，再逐层拆分楼层与部位。" /></div>
          ) : (
            <div className="table-wrap">
              {tree.map((node) => (
                <div className="tree-row" key={node.id} style={{ paddingLeft: 12 + node.depth * 24 }}>
                  <span aria-hidden="true" style={{ color: 'var(--label-tertiary)' }}>
                    {node.children > 0 ? '▾' : '·'}
                  </span>
                  <span className="tree-name">{node.name}</span>
                  <Badge>{node.kind || '部位'}</Badge>
                  <div className="tree-tail">
                    <Button
                      size="sm"
                      variant="quiet"
                      onClick={() =>
                        setLocDraft({
                          projectId,
                          parentId: node.id,
                          name: '',
                          kind: node.kind === '单体' ? '楼层' : '部位',
                        })
                      }
                    >
                      ＋子级
                    </Button>
                    <Button size="sm" variant="quiet" onClick={() => setLocDraft({ ...node })}>
                      编辑
                    </Button>
                    <Button
                      size="sm"
                      variant="quiet"
                      style={{ color: 'var(--system-red)' }}
                      onClick={() => setConfirm({ kind: 'location', id: node.id, label: node.name })}
                    >
                      删除
                    </Button>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      ) : tab === 'hazard' ? (
        <HazardWorkTab
          projectId={projectId}
          projectName={projects.find((p) => p.id === projectId)?.name ?? ''}
          locations={data.locations}
          onError={setError}
          reloadToken={hazardReload}
        />
      ) : (
        <OrgChartTab
          projectId={projectId}
          projectName={projects.find((p) => p.id === projectId)?.name ?? ''}
          contractor={data.project.contractorOrg}
          persons={data.persons}
          orgs={data.orgs}
          crews={data.crews}
          onError={setError}
          onChanged={() => void reload()}
        />
      )}
      {newProject ? (
        <Sheet
          title="新建工程"
          onClose={() => setNewProject(null)}
          footer={
            <>
              <Button variant="quiet" onClick={() => setNewProject(null)}>取消</Button>
              <Button variant="primary" onClick={createProject}>创建并切换</Button>
            </>
          }
        >
          <div className="form-grid">
            <Field label="工程名称">
              <input
                className="input"
                value={newProject.name}
                onChange={(e) => setNewProject({ ...newProject, name: e.target.value })}
              />
            </Field>
            <Field label="工程编号">
              <input
                className="input"
                placeholder="全库唯一，如 DZ-2026-031"
                value={newProject.code}
                onChange={(e) => setNewProject({ ...newProject, code: e.target.value })}
              />
            </Field>
            <Field label="工程类别">
              <input
                className="input"
                value={newProject.category}
                onChange={(e) => setNewProject({ ...newProject, category: e.target.value })}
              />
            </Field>
            <Field label="工程状态">
              <select
                className="select"
                value={newProject.status}
                onChange={(e) => setNewProject({ ...newProject, status: e.target.value })}
              >
                {PROJECT_STATUS.map((s) => (
                  <option key={s} value={s}>{s}</option>
                ))}
              </select>
            </Field>
            <Field label="工程地址" span2>
              <input
                className="input"
                value={newProject.address}
                onChange={(e) => setNewProject({ ...newProject, address: e.target.value })}
              />
            </Field>
            <Field label="开工日期">
              <input
                className="input"
                type="date"
                value={newProject.startDate}
                onChange={(e) => setNewProject({ ...newProject, startDate: e.target.value })}
              />
            </Field>
            <Field label="计划竣工">
              <input
                className="input"
                type="date"
                value={newProject.endDate}
                onChange={(e) => setNewProject({ ...newProject, endDate: e.target.value })}
              />
            </Field>
          </div>
          <p style={{ fontSize: 'var(--text-footnote)', color: 'var(--label-secondary)', marginTop: 'var(--space-3)' }}>
            创建后自动切换为当前工程，单位、人员、部位都挂在它下面；工程编号不能重复。
          </p>
        </Sheet>
      ) : null}

      {/* 单位表单 */}
      {orgDraft ? (
        <Sheet
          title={orgDraft.id ? '编辑单位' : '新增单位'}
          onClose={() => setOrgDraft(null)}
          onBeforeClose={() =>
            !hasEdits(orgDraft, data?.orgs.find((o) => o.id === orgDraft.id)) ||
            window.confirm('这个窗口里还有没保存的内容，确定关闭？')
          }
          footer={
            <>
              <Button variant="quiet" onClick={() => setOrgDraft(null)}>取消</Button>
              <Button variant="primary" onClick={saveOrg}>保存</Button>
            </>
          }
        >
          <div className="form-grid">
            <Field label="单位名称" span2>
              <input
                className="input"
                value={orgDraft.name}
                onChange={(e) => setOrgDraft({ ...orgDraft, name: e.target.value })}
              />
            </Field>
            <Field label="单位类型">
              <select
                className="select"
                value={orgDraft.kind}
                onChange={(e) => setOrgDraft({ ...orgDraft, kind: e.target.value })}
              >
                {ORG_KINDS.map((k) => (
                  <option key={k} value={k}>{k}</option>
                ))}
              </select>
            </Field>
            <Field label="联系人">
              <input
                className="input"
                value={orgDraft.contact}
                onChange={(e) => setOrgDraft({ ...orgDraft, contact: e.target.value })}
              />
            </Field>
            <Field label="联系电话">
              <input
                className="input"
                value={orgDraft.phone}
                onChange={(e) => setOrgDraft({ ...orgDraft, phone: e.target.value })}
              />
            </Field>
            <Field label="资质等级/类别">
              <input
                className="input"
                placeholder="如 建筑工程施工总承包壹级"
                value={orgDraft.qualification}
                onChange={(e) => setOrgDraft({ ...orgDraft, qualification: e.target.value })}
              />
            </Field>
            <Field label="业务范围" span2>
              <input
                className="input"
                placeholder="如 主体结构劳务、模板脚手架搭设 / 商品混凝土、砂浆供应"
                value={orgDraft.businessScope}
                onChange={(e) => setOrgDraft({ ...orgDraft, businessScope: e.target.value })}
              />
            </Field>
            <Field label="安全生产许可证号" span2>
              <input
                className="input"
                placeholder="如（川）JZ安许证字[2026]001234"
                value={orgDraft.licenseNo}
                onChange={(e) => setOrgDraft({ ...orgDraft, licenseNo: e.target.value })}
              />
            </Field>
            <Field label="安许证有效期">
              <input
                className="input"
                type="date"
                value={orgDraft.licenseExpire}
                onChange={(e) => setOrgDraft({ ...orgDraft, licenseExpire: e.target.value })}
              />
            </Field>
          </div>
        </Sheet>
      ) : null}

      {/* 班组表单 */}
      {crewDraft ? (
        <Sheet
          title={crewDraft.id ? '编辑班组' : '新增班组'}
          onClose={() => setCrewDraft(null)}
          onBeforeClose={() =>
            !hasEdits(crewDraft, data?.crews.find((c) => c.id === crewDraft.id)) ||
            window.confirm('这个窗口里还有没保存的内容，确定关闭？')
          }
          footer={
            <>
              <Button variant="quiet" onClick={() => setCrewDraft(null)}>取消</Button>
              <Button variant="primary" onClick={() => void saveCrew()}>保存</Button>
            </>
          }
        >
          <div className="form-grid">
            <Field label="班组名称">
              <input
                className="input"
                placeholder="如 木工一班 / 钢筋班"
                value={crewDraft.name}
                onChange={(e) => setCrewDraft({ ...crewDraft, name: e.target.value })}
              />
            </Field>
            <Field label="班组类别">
              <select
                className="select"
                value={crewDraft.trade}
                onChange={(e) => setCrewDraft({ ...crewDraft, trade: e.target.value })}
              >
                {crewDraft.trade && !CREW_TRADES.includes(crewDraft.trade) ? (
                  <option value={crewDraft.trade}>{crewDraft.trade}（原值）</option>
                ) : null}
                {CREW_TRADE_GROUPS.map((g) => (
                  <optgroup key={g.group} label={g.group}>
                    {g.trades.map((t) => (
                      <option key={t} value={t}>{t}</option>
                    ))}
                  </optgroup>
                ))}
              </select>
            </Field>
            <Field label="所属单位">
              <select
                className="select"
                value={crewDraft.orgId ?? ''}
                onChange={(e) => setCrewDraft({ ...crewDraft, orgId: e.target.value || null })}
              >
                <option value="">未指定</option>
                {(data?.orgs ?? []).map((o) => (
                  <option key={o.id} value={o.id}>
                    {o.kind ? `${o.kind}｜${o.name}` : o.name}
                  </option>
                ))}
              </select>
            </Field>
            <Field label="班组负责人">
              <ComboCell
                inputClassName="input"
                value={crewDraft.leader}
                options={(data?.persons ?? [])
                  .filter((p) => p.status !== '退场')
                  .map((p) => p.name)}
                placeholder="选人员台账里的人，自动带出电话"
                ariaLabel="班组负责人"
                onChange={(leader) => {
                  const matched = data?.persons.find((p) => p.name === leader);
                  setCrewDraft({
                    ...crewDraft,
                    leader,
                    // 电话没填过才自动带出，手动改过的不覆盖
                    phone: crewDraft.phone.trim() ? crewDraft.phone : matched?.phone ?? '',
                  });
                }}
              />
            </Field>
            <Field label="负责人电话">
              <input
                className="input mono"
                placeholder="11 位手机号"
                value={crewDraft.phone}
                onChange={(e) => setCrewDraft({ ...crewDraft, phone: e.target.value })}
              />
            </Field>
            <Field label="当前总人数">
              <input
                className="input"
                type="number"
                min={0}
                max={2000}
                value={crewDraft.headcount || ''}
                placeholder="0 表示暂未登记"
                onChange={(e) =>
                  setCrewDraft({ ...crewDraft, headcount: Number(e.target.value) || 0 })
                }
              />
            </Field>
            <Field label="进场日期">
              <input
                className="input"
                type="date"
                value={crewDraft.entryDate}
                onChange={(e) => setCrewDraft({ ...crewDraft, entryDate: e.target.value })}
              />
            </Field>
            <Field label="在场状态">
              <select
                className="select"
                value={crewDraft.status}
                onChange={(e) => setCrewDraft({ ...crewDraft, status: e.target.value })}
              >
                {CREW_STATUS.map((s) => (
                  <option key={s} value={s}>{s}</option>
                ))}
              </select>
            </Field>
          </div>
          <p
            style={{
              fontSize: 'var(--text-footnote)',
              color: 'var(--label-secondary)',
              marginTop: 'var(--space-3)',
            }}
          >
            人数填「当前在场上岗人数」，人员进退场后直接改这个数字；班组退场后把状态改成「退场」，
            不计入在场作业人数。
          </p>
        </Sheet>
      ) : null}

      {personDraft ? (
        <Sheet
          title={personDraft.id ? '编辑人员' : '新增人员'}
          onClose={() => {
            setPersonDraft(null);
            setPersonError(null);
          }}
          onBeforeClose={() =>
            !hasEdits(personDraft, data?.persons.find((p) => p.id === personDraft.id)) ||
            window.confirm('这个窗口里还有没保存的内容，确定关闭？')
          }
          footer={
            <>
              {personError ? (
                <span
                  className="field-hint"
                  role="alert"
                  style={{
                    marginRight: 'auto',
                    maxWidth: 460,
                    color: 'var(--system-red)',
                    whiteSpace: 'normal',
                    textAlign: 'left',
                  }}
                >
                  {personError}
                </span>
              ) : null}
              <Button
                variant="quiet"
                onClick={() => {
                  setPersonDraft(null);
                  setPersonError(null);
                }}
              >
                取消
              </Button>
              <Button variant="primary" onClick={savePerson}>保存</Button>
            </>
          }
        >
          <div className="form-grid">
            <Field label="姓名">
              <input
                className="input"
                value={personDraft.name}
                onChange={(e) => setPersonDraft({ ...personDraft, name: e.target.value })}
              />
            </Field>
            <Field label="岗位">
              <select
                className="select"
                value={personDraft.role}
                onChange={(e) => {
                  const role = e.target.value;
                  // 岗位类别变了，工种/专业清单跟着换；原来的值不动，交给「（原值）」兜住
                  setPersonDraft({ ...personDraft, role });
                }}
              >
                {/* 老数据里的自定义岗位不在清单里时，先原样保留，避免一编辑就被改成第一项 */}
                {personDraft.role && !personRoleFlat.includes(personDraft.role) ? (
                  <option value={personDraft.role}>{personDraft.role}（原值）</option>
                ) : null}
                {personRoleGroups.map((g) => (
                  <optgroup key={g.group} label={g.group}>
                    {g.roles.map((r) => (
                      <option key={r} value={r}>{r}</option>
                    ))}
                  </optgroup>
                ))}
              </select>
            </Field>
            <Field label="所属单位">
              <select
                className="select"
                value={personDraft.orgId ?? ''}
                onChange={(e) => setPersonDraft({ ...personDraft, orgId: e.target.value || null })}
              >
                <option value="">未指定</option>
                {(data?.orgs ?? []).map((o) => (
                  <option key={o.id} value={o.id}>
                    {o.kind ? `${o.kind}｜${o.name}` : o.name}
                  </option>
                ))}
              </select>
            </Field>
            <Field label="归口部门">
              <select
                className="select"
                value={
                  personDraft.deptId ||
                  (personDraft.dept ? `n:${personDraft.dept}` : '')
                }
                onChange={(e) => {
                  const v = e.target.value;
                  if (v.startsWith('n:')) {
                    setPersonDraft({ ...personDraft, deptId: '', dept: v.slice(2) });
                    return;
                  }
                  const hit = deptOptions.find((d) => d.id === v);
                  setPersonDraft({ ...personDraft, deptId: v, dept: hit?.name ?? '' });
                }}
              >
                <option value="">按岗位自动归口（机构图）</option>
                {deptOptions.map((d) => (
                  <option key={d.id || d.name} value={d.id || `n:${d.name}`}>
                    {d.name}
                  </option>
                ))}
              </select>
            </Field>
            <Field label={tradeFieldLabel(personDraft.role)}>
              {(() => {
                const groups = tradeOptionsForRole(personDraft.role);
                const all = groups.flatMap((g) => g.items);
                const custom = tradeCustom || (personDraft.trade !== '' && !all.includes(personDraft.trade));
                if (custom) {
                  return (
                    <div className="cell-inline" style={{ gap: 'var(--space-2)' }}>
                      <input
                        className="input"
                        style={{ flex: 1 }}
                        placeholder="手填，如 起重（塔吊/信号）"
                        value={personDraft.trade}
                        onChange={(e) => setPersonDraft({ ...personDraft, trade: e.target.value })}
                      />
                      <Button
                        size="sm"
                        variant="quiet"
                        onClick={() => {
                          setTradeCustom(false);
                          setPersonDraft({ ...personDraft, trade: '' });
                        }}
                      >
                        从清单选
                      </Button>
                    </div>
                  );
                }
                return (
                  <select
                    className="select"
                    value={personDraft.trade}
                    onChange={(e) => {
                      const v = e.target.value;
                      if (v === '__custom__') {
                        setTradeCustom(true);
                        setPersonDraft({ ...personDraft, trade: '' });
                        return;
                      }
                      setPersonDraft({ ...personDraft, trade: v });
                    }}
                  >
                    <option value="">未填</option>
                    {groups.map((g) => (
                      <optgroup key={g.group} label={g.group}>
                        {g.items.map((t) => (
                          <option key={t} value={t}>{t}</option>
                        ))}
                      </optgroup>
                    ))}
                    <option value="__custom__">＋ 自定义…</option>
                  </select>
                );
              })()}
            </Field>
            <Field label="身份证号" span2>
              <input
                className="input mono"
                placeholder="18 位（末位可为 X），录入后自动推算年龄"
                value={personDraft.idCardNo}
                onChange={(e) => {
                  const idCardNo = e.target.value;
                  const derived = ageFromIdCard(idCardNo);
                  setPersonDraft({
                    ...personDraft,
                    idCardNo,
                    // 只有填了合法身份证号才覆盖年龄，手改过的年龄不在空号时被清零
                    age: derived ?? personDraft.age,
                  });
                }}
              />
            </Field>
            <Field label="身份证地址" span2>
              <input
                className="input"
                placeholder="如 四川省示例市通川区朝阳东路 88 号"
                value={personDraft.idAddress}
                onChange={(e) => setPersonDraft({ ...personDraft, idAddress: e.target.value })}
              />
            </Field>
            <Field label="年龄">
              <input
                className="input"
                type="number"
                min={0}
                max={150}
                value={personDraft.age || ''}
                placeholder="留空表示未登记"
                onChange={(e) =>
                  setPersonDraft({ ...personDraft, age: Number(e.target.value) || 0 })
                }
              />
            </Field>
            <Field label="民族">
              <select
                className="select"
                value={personDraft.ethnicity}
                onChange={(e) => setPersonDraft({ ...personDraft, ethnicity: e.target.value })}
              >
                <option value="">未登记</option>
                {personDraft.ethnicity && !ETHNICITIES.includes(personDraft.ethnicity) ? (
                  <option value={personDraft.ethnicity}>{personDraft.ethnicity}（原值）</option>
                ) : null}
                {ETHNICITIES.map((n) => (
                  <option key={n} value={n}>{n}</option>
                ))}
              </select>
            </Field>
            <Field label="证书类型">
              <select
                className="select"
                value={personDraft.certType}
                onChange={(e) => setPersonDraft({ ...personDraft, certType: e.target.value })}
              >
                <option value="">未登记</option>
                {CERT_TYPES.map((c) => (
                  <option key={c} value={c}>{c}</option>
                ))}
              </select>
            </Field>
            <Field label="证件编号">
              <input
                className="input"
                placeholder="如 川建安C2026012"
                value={personDraft.certNo}
                onChange={(e) => setPersonDraft({ ...personDraft, certNo: e.target.value })}
              />
            </Field>
            <Field label="证件有效期">
              <input
                className="input"
                type="date"
                value={personDraft.certExpire}
                onChange={(e) => setPersonDraft({ ...personDraft, certExpire: e.target.value })}
              />
            </Field>
            <Field label="进场日期">
              <input
                className="input"
                type="date"
                value={personDraft.entryDate}
                onChange={(e) => setPersonDraft({ ...personDraft, entryDate: e.target.value })}
              />
            </Field>
            <Field label="在场状态">
              <select
                className="select"
                value={personDraft.status}
                onChange={(e) => setPersonDraft({ ...personDraft, status: e.target.value })}
              >
                {PERSON_STATUS.map((s) => (
                  <option key={s} value={s}>{s}</option>
                ))}
              </select>
            </Field>
            <Field label="电话">
              <input
                className="input"
                value={personDraft.phone}
                onChange={(e) => setPersonDraft({ ...personDraft, phone: e.target.value })}
              />
            </Field>
            {(() => {
              const name = personDraft.name.trim();
              const sig = sigOf(name);
              return (
                <div className="field span-2">
                  <label>
                    电子签名
                    {sig ? <SigMark name={name} /> : null}
                  </label>
                  <input
                    ref={sigFileRef}
                    type="file"
                    accept="image/png,image/jpeg,image/webp"
                    style={{ display: 'none' }}
                    onChange={(e) => {
                      const file = e.target.files?.[0];
                      if (file) void uploadSignature(file, name);
                    }}
                  />
                  <div className="sig-edit-row">
                    {sig ? (
                      <img className="sig-edit-img" src={photoUrl(sig.image)} alt={`${name} 的电子签名`} />
                    ) : (
                      <span className="sig-edit-empty">
                        {name ? '还没上传' : '先填姓名'}
                      </span>
                    )}
                    <div style={{ flex: 1 }} />
                    {sig ? (
                      <Button
                        size="sm"
                        variant="quiet"
                        style={{ color: 'var(--system-red)' }}
                        disabled={sigBusy}
                        onClick={() => void removeSignature(name)}
                      >
                        清除
                      </Button>
                    ) : null}
                    <Button
                      size="sm"
                      variant={sig ? 'secondary' : 'primary'}
                      disabled={sigBusy || !name}
                      onClick={() => sigFileRef.current?.click()}
                      title={name ? `上传「${name}」的签名图片` : '先在上面填姓名'}
                    >
                      {sigBusy ? '处理中…' : sig ? '更换签名' : '上传签名'}
                    </Button>
                  </div>
                  {sigMsg ? (
                    <p
                      className="field-hint"
                      style={{
                        marginTop: 'var(--space-1)',
                        color: /已保存|已清除/.test(sigMsg) ? 'var(--system-green)' : 'var(--system-red)',
                      }}
                    >
                      {sigMsg}
                    </p>
                  ) : null}
                </div>
              );
            })()}
          </div>
        </Sheet>
      ) : null}

      {/* 部位表单 */}
      {locDraft ? (
        <Sheet
          title={locDraft.id ? '编辑部位' : '新增部位'}
          onClose={() => setLocDraft(null)}
          onBeforeClose={() => {
            /* 部位草稿是从树节点展开来的，带了 depth / children 这类只给界面看的字段，
               所以只比这几个业务字段，别拿整份 JSON 跟库里的行比。 */
            const origin = data?.locations.find((l) => l.id === locDraft.id);
            const sub = { name: locDraft.name, kind: locDraft.kind, parentId: locDraft.parentId };
            const base = origin
              ? { name: origin.name, kind: origin.kind, parentId: origin.parentId }
              : null;
            return !hasEdits(sub, base) || window.confirm('这个窗口里还有没保存的内容，确定关闭？');
          }}
          footer={
            <>
              <Button variant="quiet" onClick={() => setLocDraft(null)}>取消</Button>
              <Button variant="primary" onClick={saveLocation}>保存</Button>
            </>
          }
        >
          <div className="form-grid">
            <Field label="部位名称">
              <input
                className="input"
                placeholder="如 1#楼 / 三层 / 东侧作业面"
                value={locDraft.name}
                onChange={(e) => setLocDraft({ ...locDraft, name: e.target.value })}
              />
            </Field>
            <Field label="层级类型">
              <select
                className="select"
                value={locDraft.kind}
                onChange={(e) => setLocDraft({ ...locDraft, kind: e.target.value })}
              >
                {LOC_KINDS.map((k) => (
                  <option key={k} value={k}>{k}</option>
                ))}
              </select>
            </Field>
            <Field label="上级部位" span2>
              <select
                className="select"
                value={locDraft.parentId ?? ''}
                onChange={(e) => setLocDraft({ ...locDraft, parentId: e.target.value || null })}
              >
                <option value="">（顶层）</option>
                {(data?.locations ?? [])
                  .filter((l) => l.id !== locDraft.id)
                  .map((l) => (
                    <option key={l.id} value={l.id}>{l.name}</option>
                  ))}
              </select>
            </Field>
          </div>
        </Sheet>
      ) : null}

      <IoSheet
        open={ioOpen}
        onClose={() => setIoOpen(false)}
        ioExport={ioExport}
        ioInput={ioInput}
        setIoInput={setIoInput}
        ioMsg={ioMsg}
        setIoMsg={setIoMsg}
        ioReport={ioReport}
        ioReportRef={ioReportRef}
        xlsxName={xlsxName}
        xlsxBytes={xlsxBytes}
        onExportFile={exportToFile}
        onImportJson={runImport}
        onPickXlsx={pickXlsx}
        onRunXlsx={runXlsx}
        onSaveTemplate={saveTemplate}
        onHazardImported={() => setHazardReload((v) => v + 1)}
        onError={setError}
      />

      {/* 删除工程确认：先亮出影响范围 */}
      {projectConfirm ? (
        <Sheet
          title="删除工程"
          onClose={() => setProjectConfirm(null)}
          footer={
            <>
              <Button variant="quiet" onClick={() => setProjectConfirm(null)}>取消</Button>
              <Button variant="danger" onClick={runDeleteProject}>确认删除</Button>
            </>
          }
        >
          <div className="stack">
            <p style={{ lineHeight: 'var(--line-height-relaxed)', margin: 0 }}>
              将连同该工程下的全部基础数据一起删除，不可撤销：
            </p>
            <div>
              {[
                ['参建单位', projectConfirm.usage.orgs, '家'],
                ['人员台账', projectConfirm.usage.persons, '人'],
                ['作业班组', projectConfirm.usage.crews, '个'],
                ['部位', projectConfirm.usage.locations, '个'],
                ['安全日志', projectConfirm.usage.logs, '天'],
              ].map(([label, value, unit]) => (
                <div
                  key={String(label)}
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    gap: 'var(--space-3)',
                    minHeight: 44,
                    borderBottom: '1px solid var(--fill-tertiary)',
                  }}
                >
                  <span style={{ color: 'var(--label-secondary)' }}>{label}</span>
                  <div style={{ flex: 1 }} />
                  <span style={{ fontWeight: 600 }}>
                    {value} {unit}
                  </span>
                </div>
              ))}
            </div>
            <p style={{ margin: 0, color: 'var(--label-secondary)', fontSize: 'var(--text-footnote)' }}>
              「{projectConfirm.project.name}（{projectConfirm.project.code}）」如果只是不再使用、数据还要留档，
              请改用「归档工程」——归档后不出现在切换列表的「在用工程」里，数据一条不删。
            </p>
          </div>
        </Sheet>
      ) : null}

      {/* 删除确认 */}
      {confirm ? (
        <Sheet
          title="确认删除"
          onClose={() => setConfirm(null)}
          footer={
            <>
              <Button variant="quiet" onClick={() => setConfirm(null)}>取消</Button>
              <Button variant="danger" onClick={runDelete}>确认删除</Button>
            </>
          }
        >
          <p style={{ lineHeight: 'var(--line-height-relaxed)' }}>
            将删除「{confirm.label}」。
            {confirm.kind === 'location'
              ? '其下级部位会一并删除。'
              : confirm.kind === 'org'
                ? '关联人员和班组的单位将置空，不会删除人员或班组。'
                : '该操作不可撤销。'}
          </p>
        </Sheet>
      ) : null}
    </div>
  );
}
