import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { PointerEvent as ReactPointerEvent } from 'react';
import { api } from '@/core/api';
import type {
  Crew,
  Person,
  SafetyLog,
  SafetyLogInput,
  SafetyLogItem,
  Signature,
} from '@/core/types';
import { Badge, Button, ComboCell, Empty, ExportsButton, Field, Sheet, SigToggle } from '@/ui';
import { sigOn, toggleSigOff } from '@/core/signature';
import { AUTOSAVE_DELAY, useFlushOnLeave } from '@/core/useFlushOnLeave';

/** 天气常用值，可直接输入别的写法 */
const WEATHERS = [
  '晴',
  '多云',
  '阴',
  '小雨',
  '中雨',
  '大雨',
  '暴雨',
  '雷阵雨',
  '阵雨',
  '雪',
  '雾',
  '霾',
  '大风',
];

const isoDate = (d: Date): string =>
  `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;

const today = (): string => isoDate(new Date());
const shiftDate = (date: string, days: number): string => {
  const d = new Date(`${date}T00:00:00`);
  d.setDate(d.getDate() + days);
  return isoDate(d);
};

/** 日志日往后 n 天，返回「12 月 13 日」这种写法 */
function plusDays(iso: string, days: number): string {
  const d = new Date(`${iso}T00:00:00`);
  if (Number.isNaN(d.getTime())) return '';
  d.setDate(d.getDate() + days);
  return `${d.getMonth() + 1} 月 ${d.getDate()} 日`;
}

/** 复核整改情况的默认写法：已整改 + 当日推后两天的复核日期（用户可自行改） */
function autoReview(iso: string): string {
  const md = plusDays(iso, 2);
  return md ? `已整改，${md}复核合格` : '';
}

const blankItem = (logDate: string): SafetyLogItem => ({
  no: 0,
  location: '',
  hazard: '',
  measure: '',
  deadline: '',
  owner: '',
  review: autoReview(logDate),
});

const emptyDraft = (projectId: string, date: string): SafetyLogInput => ({
  projectId,
  logDate: date,
  weather: '',
  workContent: '',
  mainRisk: '',
  activity: '',
  checkSite: '',
  checkMajor: '',
  checkMachine: '',
  checkViolation: '',
  checkHazard: '',
  signer: '',
  // 新的一天：签字位默认「打名字」，要贴电子签名得在字段名后面点一下 ✍
  sigOff: 'signer',
  items: [blankItem(date), blankItem(date)],
});

const fromLog = (log: SafetyLog): SafetyLogInput => ({
  id: log.id,
  projectId: log.projectId,
  logDate: log.logDate,
  weather: log.weather,
  workContent: log.workContent,
  mainRisk: log.mainRisk,
  activity: log.activity,
  checkSite: log.checkSite,
  checkMajor: log.checkMajor,
  checkMachine: log.checkMachine,
  checkViolation: log.checkViolation,
  checkHazard: log.checkHazard,
  signer: log.signer,
  sigOff: log.sigOff ?? '',
  items:
    log.items.length > 0
      ? log.items.map((i) => ({ ...i, review: i.review || autoReview(log.logDate) }))
      : [blankItem(log.logDate), blankItem(log.logDate)],
});

type CheckKey =
  | 'checkSite'
  | 'checkMajor'
  | 'checkMachine'
  | 'checkViolation'
  | 'checkHazard';

const CHECK_FIELDS: {
  key: CheckKey;
  label: string;
  hint: string;
  guide: string;
  rows: number;
}[] = [
  {
    key: 'checkSite',
    label: '施工现场安全生产检查情况',
    hint: '临边洞口防护、当日作业安全管控措施、分包单位现场管理',
    guide:
      '1. 检查各种临边洞口防护是否及时安装到位。2. 检查当日实施作业的安全管控措施情况，特别是高处作业、动火作业、有限空间作业、吊装作业等危险作业。3. 检查分包单位现场安全生产管理情况。4. 其他检查内容。',
    rows: 4,
  },
  {
    key: 'checkMajor',
    label: '危险性较大工程安全专项施工方案实施情况',
    hint: '危大工程名称与作业内容、警示标志、安全技术交底、方案监督、验收结果',
    guide:
      '1. 记录当日危大工程名称、作业内容、作业班组等。2. 检查施工现场危险区域是否设置安全警示标志，施工作业人员实名登记情况。3. 确认现场管理人员向作业人员进行安全技术交底情况（交底内容、交底人和接受交底人签字等）。4. 现场监督专项施工方案实施情况。5. 记录当日参加的危大工程验收名称和验收结果。6. 其他检查内容。',
    rows: 4,
  },
  {
    key: 'checkMachine',
    label: '机械设备、临时施工用电、消防安全检查情况',
    hint: '设备安装加节、吊装作业、检测维保、用电规范、消防管控',
    guide:
      '1. 检查当日实施的机械设备安装、加节时安全管控措施情况。2. 检查当日进行吊装作业时安全管控措施情况。3. 检查现场机械设备使用状态是否良好，设备检测、维保等是否按照计划实施。4. 检查当日现场使用的各种设备用电是否符合规范。5. 当日施工区及办公区、生活区消防安全管控情况。6. 其他检查内容。',
    rows: 4,
  },
  {
    key: 'checkViolation',
    label: '现场作业人员违规违章行为纠正或查处情况',
    hint: '持证上岗抽查、违规人员姓名 / 行为 / 班组 / 时间地点',
    guide:
      '1. 抽查特种作业人员、分包有关人员持证上岗情况。2. 对现场作业人员违规违章行为纠正或查处，记录违规违章人员姓名、违规违章行为、所在班组，时间地点等。3. 其他检查内容。',
    rows: 3,
  },
  {
    key: 'checkHazard',
    label: '重大事故隐患排查治理情况',
    hint: '可能出现重大事故隐患的分部分项与作业环节、当日检查与处置',
    guide: '1. 检查可能出现重大事故隐患的分部分项和作业环节。2. 记录当日检查内容、处置情况。',
    rows: 3,
  },
];

const hasLogContent = (d: SafetyLogInput): boolean =>
  filledSections(d) > 0 ||
  d.items.some((it) => it.location.trim() || it.hazard.trim() || it.measure.trim());

const filledSections = (d: SafetyLogInput): number =>
  [d.workContent, d.mainRisk, d.activity, d.checkSite, d.checkMajor, d.checkMachine, d.checkViolation, d.checkHazard]
    .filter((s) => s.trim()).length;

/**
 * 新的一天默认沿用「上一篇日志」的签名口径（签名人 + 是否贴电子签名）。
 * 优先取日期在它之前最近的一份；之前没有就取之后最近的一份；一份都没有返回 null。
 */
const prevSignOf = (all: SafetyLog[], day: string): { signer: string; sigOff: string } | null => {
  const earlier = all
    .filter((l) => l.logDate < day)
    .sort((a, b) => b.logDate.localeCompare(a.logDate));
  const later = all.filter((l) => l.logDate > day).sort((a, b) => a.logDate.localeCompare(b.logDate));
  const prev = earlier[0] ?? later[0];
  if (!prev) return null;
  return { signer: prev.signer.trim(), sigOff: prev.sigOff ?? '' };
};

/* ---------------- 三处字段的预设点选 ---------------- */

/** 当日主要安全生产风险常用项 */
const RISK_PRESETS = [
  '高处作业',
  '动火作业',
  '起重吊装作业',
  '临时用电作业',
  '交叉施工',
  '基坑开挖',
  '有限空间作业',
  '起重设备安拆作业',
  '模板支撑体系搭拆作业',
];

/** 当日安全活动常用项 */
const ACTIVITY_PRESETS = [
  '班前教育',
  '入场安全教育',
  '项目部周检查',
  '项目部安全例会',
  '监理例会',
  '安全技术交底',
  '应急演练',
  '全员安全大会',
  '公司安全部检查',
  '公司领导带班检查',
  '专项安全检查',
];

/** 预设胶囊：label 是按钮上显示的字，text 是写进正文的原文，match 用来判断是否已带入（班组按名字认，人数改了也认） */
interface Chip {
  key: string;
  label?: string;
  text: string;
  match?: string;
  count?: string;
  title?: string;
}

const chipOf = (text: string): Chip => ({ key: text, text });

/** 去掉首尾的分隔符、句号和空白 */
const trimEdge = (s: string): string => s.replace(/^[\s；;，,、。]+/, '').replace(/[\s；;，,、。]+$/, '');

/**
 * 点一下带入、再点一下撤掉。
 * 撤的时候把「名字 + 后面的数字人数」和前后分号一起处理，删除中间项也不会把两边粘死。
 */
function toggleToken(value: string, token: string, match = token): string {
  if (!value.includes(match)) {
    const base = value.replace(/[\s；;，,、。]+$/, '');
    return base ? `${base}；${token}` : token;
  }
  const at = value.indexOf(match);
  let start = at;
  while (start > 0 && /[\s；;，,、]/.test(value[start - 1])) start -= 1;
  let end = at + match.length;
  const tail = value.slice(end).match(/^\s*[0-9０-９]+\s*人?/);
  if (tail) end += tail[0].length;
  while (end < value.length && /[\s；;，,、]/.test(value[end])) end += 1;
  const head = value.slice(0, start);
  const rest = value.slice(end);
  return trimEdge(head && rest ? `${head}；${rest}` : `${head}${rest}`);
}

/**
 * 带预设胶囊的多行输入：平时只显示输入框，聚焦后胶囊在上方展开，离开自动收起。
 * 胶囊按下时阻止焦点转移，所以能连着点好几个，不会一点就收。
 */
function ChipTextarea({
  value,
  onChange,
  chips,
  placeholder,
  minHeight,
  extra,
}: {
  value: string;
  onChange: (v: string) => void;
  chips: Chip[];
  placeholder?: string;
  minHeight?: number;
  extra?: React.ReactNode;
}) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <div
        className="chip-field"
        onFocus={() => setOpen(true)}
        onBlur={(e) => {
          if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setOpen(false);
        }}
      >
        {open && chips.length > 0 ? (
          <div className="chip-row">
            {chips.map((c) => {
              const on = value.includes(c.match ?? c.text);
              return (
                <button
                  key={c.key}
                  type="button"
                  className={`preset-chip${on ? ' is-on' : ''}`}
                  aria-pressed={on}
                  title={c.title}
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={() => onChange(toggleToken(value, c.text, c.match ?? c.text))}
                >
                  <span>{c.label ?? c.text}</span>
                  {c.count ? <span className="preset-chip-count">{c.count}</span> : null}
                </button>
              );
            })}
          </div>
        ) : null}
        <textarea
          className="textarea"
          style={minHeight ? { minHeight } : undefined}
          placeholder={placeholder}
          value={value}
          onChange={(e) => onChange(e.target.value)}
        />
        {extra}
      </div>
    </>
  );
}

/* 一览表列宽：默认值按「部位/处置措施收窄，安全隐患和复核整改情况放宽」定，可拖可记忆 */
const LOG_COL_KEY = 'urbsafe.log-items.cols.v8';
/** 序号和删行改成行首把手后不再占列，表里只剩可拖的这几列，外加「安全隐患」至少留的宽度 */
const LOG_COL_CHROME = 0;
const LOG_COL_FLEX_MIN = 110;
const LOG_COL_DEFAULT: Record<string, number> = {
  location: 100,
  measure: 92,
  deadline: 112,
  /* 「整改责任人」是一个词不拆行：76px = 5 个 12px 汉字 + 左右内边距 + 与分隔线的余量 */
  owner: 76,
  review: 146,
  ledger: 58,
};
const LOG_COL_MIN: Record<string, number> = {
  location: 56,
  measure: 64,
  deadline: 96,
  owner: 76,
  review: 116,
  ledger: 58,
};
/** 拖满也就 320，防止一列把整表挤没 */
const LOG_COL_MAX = 320;

function loadLogCols(): Record<string, number> {
  try {
    const raw = localStorage.getItem(LOG_COL_KEY);
    if (!raw) return { ...LOG_COL_DEFAULT };
    const saved = JSON.parse(raw) as Record<string, number>;
    const out = { ...LOG_COL_DEFAULT };
    Object.keys(out).forEach((k) => {
      const v = Number(saved[k]);
      if (Number.isFinite(v) && v >= LOG_COL_MIN[k]) out[k] = Math.round(v);
    });
    return out;
  } catch {
    return { ...LOG_COL_DEFAULT };
  }
}

export default function SafetyLogTool({ projectId }: { projectId: string }) {
  const [date, setDate] = useState<string>(() => today());
  const [draft, setDraft] = useState<SafetyLogInput>(() => emptyDraft(projectId, today()));
  const [logs, setLogs] = useState<SafetyLog[]>([]);
  const [persons, setPersons] = useState<Person[]>([]);
  const [crews, setCrews] = useState<Crew[]>([]);
  const [signatures, setSignatures] = useState<Signature[]>([]);
  const [dirty, setDirty] = useState(false);
  const [saving, setSaving] = useState(false);
  const [savedAt, setSavedAt] = useState('');
  const [saveTick, setSaveTick] = useState(0);
  const [exporting, setExporting] = useState<string | null>(null);
  /** 导出下拉（当日 / 整月）：触发器就在原「保存」的位置 */
  const [exportOpen, setExportOpen] = useState(false);
  const exportBoxRef = useRef<HTMLDivElement>(null);
  /** 待确认删除的那一条记录（右侧列表行尾的 ✕ 点出来的） */
  const [pendingDelete, setPendingDelete] = useState<{ id: string; logDate: string } | null>(
    null,
  );
  const [message, setMessage] = useState<{ tone: 'ok' | 'error'; text: string } | null>(
    null,
  );
  /** 部位候选：基础数据的部位树（与检查记录同一套） */
  const [locations, setLocations] = useState<string[]>([]);
  /** 已转进隐患台账的行（按「日志 id:序号」记，同一次会话里不再重复点） */
  const [promoted, setPromoted] = useState<string[]>([]);
  /** 一览表列宽：可以拖，拖完记住，下次打开还是这个宽度 */
  const [cols, setCols] = useState<Record<string, number>>(loadLogCols);
  /** 表格外层容器实测宽度，用来把各列 px 之和压进容器，避免拖宽后整表溢出盖住别处 */
  const tableRef = useRef<HTMLDivElement | null>(null);
  const [tableW, setTableW] = useState(0);

  useEffect(() => {
    const el = tableRef.current;
    if (!el) return;
    const sync = () => setTableW(el.clientWidth);
    sync();
    const ro = new ResizeObserver(sync);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  /* 各列 px 之和超过容器时按比例压缩，记的是「想多宽」，显示的是「放得下的多宽」 */
  const colScale = (() => {
    const sum = Object.keys(LOG_COL_DEFAULT).reduce(
      (a, k) => a + (cols[k] ?? LOG_COL_DEFAULT[k]),
      0,
    );
    const avail = tableW - LOG_COL_CHROME - LOG_COL_FLEX_MIN;
    if (!tableW || avail <= 0 || sum <= avail) return 1;
    return avail / sum;
  })();
  const colW = (key: string) =>
    Math.max(LOG_COL_MIN[key] ?? 40, Math.round((cols[key] ?? LOG_COL_DEFAULT[key]) * colScale));

  const month = date.slice(0, 7);

  // 列宽改了立刻落盘，下次打开沿用
  useEffect(() => {
    try {
      localStorage.setItem(LOG_COL_KEY, JSON.stringify(cols));
    } catch {
      /* 存不了就算了，不影响用 */
    }
  }, [cols]);

  /** 拖表头右沿改列宽 */
  const dragCol = (key: string, e: ReactPointerEvent<HTMLSpanElement>) => {
    e.preventDefault();
    e.stopPropagation();
    const grip = e.currentTarget;
    grip.classList.add('dragging');
    const startX = e.clientX;
    const startW = cols[key] ?? LOG_COL_DEFAULT[key];
    const move = (ev: PointerEvent) => {
      const delta = (ev.clientX - startX) / (colScale || 1);
      const w = Math.min(
        LOG_COL_MAX,
        Math.max(LOG_COL_MIN[key] ?? 48, Math.round(startW + delta)),
      );
      setCols((c) => ({ ...c, [key]: w }));
    };
    const up = () => {
      grip.classList.remove('dragging');
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
  };

  /* 自动保存要读到「此刻」的草稿和日期，回调里不能依赖闭包里的旧值 */
  const draftRef = useRef(draft);
  draftRef.current = draft;
  const dateRef = useRef(date);
  dateRef.current = date;
  /** 同一时刻只让一次保存跑在路上，避免同一行被并发写入 */
  const savingRef = useRef(false);
  /** 哪一天的草稿已经装载完成（默认签名人要等它） */
  const loadedDayRef = useRef('');
  /** 哪一天已经补过默认签名人：补过就不再补，用户删空要能删掉 */
  const signerFilledRef = useRef('');

  const loadMonth = useCallback(
    async (m: string) => {
      const list = await api.safetyLogList(`${m}-01`, `${m}-31`);
      setLogs(list);
      return list;
    },
    [],
  );

  /** 按日期装载：有记录就编辑，没有就空白草稿（签名沿用上一篇日志） */
  useEffect(() => {
    let alive = true;
    (async () => {
      try {
        const all = await api.safetyLogList('1900-01-01', '2999-12-31');
        if (!alive) return;
        setLogs(all.filter((l) => l.logDate.startsWith(date.slice(0, 7))));
        const found = all.find((l) => l.logDate === date);
        if (found) {
          setDraft(fromLog(found));
        } else {
          // 新的一天：签名人与「贴不贴电子签名」默认沿用上一篇，不用每天重选
          const prev = prevSignOf(all, date);
          setDraft({
            ...emptyDraft(projectId, date),
            signer: prev?.signer ?? '',
            sigOff: prev?.sigOff ?? 'signer',
          });
        }
        setDirty(false);
        setSavedAt('');
        setMessage(null);
        loadedDayRef.current = date;
      } catch (e) {
        if (alive) setMessage({ tone: 'error', text: String(e) });
      }
    })();
    return () => {
      alive = false;
    };
  }, [date, projectId]);

  /** 取人员台账里的安全管理人员、在场班组（供作业人数点选） */
  useEffect(() => {
    let alive = true;
    api
      .basicData()
      .then((d) => {
        if (!alive) return;
        const pick = d.persons.filter(
          (p) =>
            p.role.includes('安全') ||
            p.certType.includes('C证') ||
            p.role.includes('项目经理') ||
            p.role.includes('施工经理'),
        );
        setPersons(pick.length > 0 ? pick : d.persons);
        setCrews(d.crews.filter((c) => c.status !== '退场'));
      })
      .catch(() => undefined);
    return () => {
      alive = false;
    };
  }, []);

  /** 部位候选：与检查记录共用基础数据的部位树，日志里也能点选 */
  useEffect(() => {
    let alive = true;
    api
      .inspectBootstrap(today())
      .then((b) => {
        if (alive) setLocations(b.locations ?? []);
      })
      .catch(() => undefined);
    return () => {
      alive = false;
    };
  }, []);

  /** 默认签名人：安全经理优先，其次第一位专职安全员 */
  const prefSignerName = useMemo(
    () =>
      persons.find((p) => p.role === '安全经理')?.name ??
      persons.find((p) => p.role === '专职安全员')?.name ??
      '',
    [persons],
  );

  /** 签名人默认带入人员台账里的那个人，不用每天再选；老日志没填签名人的顺手补上并落库。
   *  只在「这一天的草稿装载完成」之后补一次：以前每次都判空，用户删一个字就被塞回全名，
   *  表现为退格跳字、根本输不进去——现在同一天补过就不再回填。 */
  useEffect(() => {
    if (!prefSignerName) return;
    if (loadedDayRef.current !== date) return; // 草稿还没装载完，等下一轮
    if (signerFilledRef.current === date) return; // 今天补过了，用户删空就尊重
    signerFilledRef.current = date;
    if (draft.signer.trim()) return; // 已经有名字，不动
    setDraft((d) => (d.signer.trim() ? d : { ...d, signer: prefSignerName }));
    if (draft.id) setDirty(true);
  }, [prefSignerName, date, draft.signer, draft.id]);

  /** 已有电子签名，按姓名对上日志的签名人 */
  useEffect(() => {
    let alive = true;
    api
      .signatureList()
      .then((list) => {
        if (alive) setSignatures(list);
      })
      .catch(() => undefined);
    return () => {
      alive = false;
    };
  }, []);

  const signerName = draft.signer.trim();
  const currentSignature = useMemo(
    () => signatures.find((s) => s.name.trim() === signerName && s.image.trim() !== ''),
    [signatures, signerName],
  );

  const patch = <K extends keyof SafetyLogInput>(key: K, value: SafetyLogInput[K]) => {
    setDraft((d) => ({ ...d, [key]: value }));
    setDirty(true);
  };

  const setItem = (idx: number, key: keyof SafetyLogItem, value: string) => {
    setDraft((d) => ({
      ...d,
      items: d.items.map((it, i) => (i === idx ? { ...it, [key]: value } : it)),
    }));
    setDirty(true);
  };

  const addItem = () => {
    setDraft((d) => ({ ...d, items: [...d.items, blankItem(date)] }));
    setDirty(true);
  };

  const removeItem = (idx: number) => {
    setDraft((d) => ({ ...d, items: d.items.filter((_, i) => i !== idx) }));
    setDirty(true);
  };

  /** 把这一行隐患转进隐患台账：先落库拿到日志 id，再立账；重复点不会多出一行 */
  const promoteItem = async (idx: number) => {
    const snap = draftRef.current;
    const item = snap.items[idx];
    if (!item || !item.hazard.trim()) {
      setMessage({ tone: 'error', text: '这一行还没写安全隐患，填好再转' });
      return;
    }
    let logId = snap.id ?? '';
    if (!logId) {
      // 新日志先静默存一次，拿到 id 才能挂立账记录
      await save(true);
      logId = draftRef.current.id ?? '';
    }
    if (!logId) {
      setMessage({ tone: 'error', text: '日志还没存下来，稍后再试' });
      return;
    }
    try {
      await api.logHazardPromote({ logId, itemIndex: idx });
      setPromoted((prev) => [...prev, `${logId}:${idx}`]);
      setMessage({ tone: 'ok', text: '已转进隐患台账，去「隐患」页做整改闭环和开罚单' });
    } catch (e) {
      setMessage({ tone: 'error', text: String(e) });
    }
  };

  /** 同一天、同一工程只有一条日志，保存就是按日期覆盖那一行，写多少存多少 */
  const save = useCallback(
    async (silent = false): Promise<boolean> => {
      const snapshot = draftRef.current;
      const snapshotDate = dateRef.current;
      if (!snapshot.id && !hasLogContent(snapshot)) {
        if (!silent) setMessage({ tone: 'error', text: '这一天还没写内容，填一句再保存' });
        return false;
      }
      if (savingRef.current) return false;
      savingRef.current = true;
      setSaving(true);
      if (!silent) setMessage(null);
      try {
        const saved = await api.safetyLogSave({ ...snapshot, projectId, logDate: snapshotDate });
        // 保存期间又改了：只记住 id，继续等下一轮自动保存，别把新打的字冲掉
        if (dateRef.current === snapshotDate && draftRef.current === snapshot) {
          setDraft(fromLog(saved));
          setDirty(false);
        } else {
          setDraft((d) => ({ ...d, id: saved.id }));
        }
        setSavedAt(new Date().toLocaleTimeString('zh-CN', { hour12: false }));
        await loadMonth(snapshotDate.slice(0, 7));
        if (!silent) setMessage({ tone: 'ok', text: `已保存 ${snapshotDate} 的安全日志` });
        return true;
      } catch (e) {
        setMessage({ tone: 'error', text: `保存失败：${String(e)}` });
        return false;
      } finally {
        savingRef.current = false;
        setSaving(false);
        setSaveTick((n) => n + 1);
      }
    },
    [projectId, loadMonth],
  );

  /* 停手 0.6 秒自动落库；只是敲了个签名人不算内容，不会凭空建出空日志 */
  useEffect(() => {
    if (!dirty || !hasLogContent(draft)) return;
    const timer = setTimeout(() => {
      void save(true);
    }, AUTOSAVE_DELAY);
    return () => clearTimeout(timer);
  }, [draft, dirty, save, saveTick]);

  /* 切走 / 最小化 / 关窗口前，把还没落库的内容补写一次（录入即保存的兜底） */
  useFlushOnLeave(() => {
    if (dirty && hasLogContent(draftRef.current)) return save(true);
    return undefined;
  });

  /* Ctrl/⌘ + S 立刻保存 */
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') {
        e.preventDefault();
        void save();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [save]);

  const goto = async (next: string) => {
    if (next === date) return;
    // 自动保存之后这里基本不会命中，留着兜底：切换前先把没落库的内容写进去
    if (dirty && hasLogContent(draft)) await save(true);
    setDate(next);
  };

  /** 删一条日志：右侧列表行尾的 ✕ 点出来，删除前先弹确认。
   *  删的是当前正在编辑的那一天，就把编辑区清空（签名人沿用上一条）。 */
  const removeLog = async (target: { id: string; logDate: string }) => {
    try {
      await api.safetyLogDelete(target.id);
      setPendingDelete(null);
      const all = await api.safetyLogList('1900-01-01', '2999-12-31');
      setLogs(all.filter((l) => l.logDate.startsWith(date.slice(0, 7))));
      if (target.logDate === date) {
        const prev = prevSignOf(all, date);
        setDraft({
          ...emptyDraft(projectId, date),
          signer: prev?.signer || prefSignerName,
          sigOff: prev?.sigOff ?? 'signer',
        });
        setDirty(false);
        setSavedAt('');
        signerFilledRef.current = date;
      }
      setMessage({ tone: 'ok', text: `已删除 ${target.logDate} 的日志` });
    } catch (e) {
      setPendingDelete(null);
      setMessage({ tone: 'error', text: String(e) });
    }
  };

  /* 导出下拉：点外部 / Esc 收起（和检查记录的「保存 / 导出」同一套交互） */
  useEffect(() => {
    if (!exportOpen) return;
    const onDown = (e: MouseEvent) => {
      if (!exportBoxRef.current?.contains(e.target as Node)) setExportOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setExportOpen(false);
    };
    window.addEventListener('mousedown', onDown);
    window.addEventListener('click', onDown);
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('mousedown', onDown);
      window.removeEventListener('click', onDown);
      window.removeEventListener('keydown', onKey);
    };
  }, [exportOpen]);

  /** 打开导出文件夹（按钮在日期选择器后面） */
  const openExports = () => {
    api.openExportsDir().catch((e) => setMessage({ tone: 'error', text: String(e) }));
  };

  const exportPdf = async (scope: 'day' | 'month') => {
    setExporting(scope);
    setMessage(null);
    try {
      // 导出前先把当天没落库的内容写进去，导出文件总是最新的
      if (dirty && hasLogContent(draft) && !(await save(true))) {
        setExporting(null);
        return;
      }
      const key = scope === 'day' ? date : month;
      if (scope === 'month') await loadMonth(month);
      // 导出成功不弹提示行，成品用工具条上的「导出文件夹」去看
      await api.safetyLogExport(scope, key);
    } catch (e) {
      setMessage({ tone: 'error', text: String(e) });
    } finally {
      setExporting(null);
    }
  };

  const copyPrevious = () => {
    const prev = [...logs]
      .filter((l) => l.logDate < date)
      .sort((a, b) => b.logDate.localeCompare(a.logDate))[0];
    if (!prev) {
      setMessage({ tone: 'error', text: '本月还没有更早的记录可以沿用' });
      return;
    }
    setDraft((d) => ({
      ...d,
      checkSite: prev.checkSite,
      checkMajor: prev.checkMajor,
      checkMachine: prev.checkMachine,
      checkViolation: prev.checkViolation,
      checkHazard: prev.checkHazard,
    }));
    setDirty(true);
    setMessage({ tone: 'ok', text: `已沿用 ${prev.logDate} 的检查内容，按今天实际情况改一改` });
  };

  const monthDays = useMemo(() => {
    const [y, m] = month.split('-').map(Number);
    const last = new Date(y, m, 0).getDate();
    const now = new Date();
    const isThisMonth = now.getFullYear() === y && now.getMonth() + 1 === m;
    return isThisMonth ? now.getDate() : last;
  }, [month]);

  const filled = filledSections(draft);

  /** 在场班组按人数从多到少排，点一下把「班组 + 人数」写进正文 */
  const crewChips = useMemo<Chip[]>(
    () =>
      [...crews]
        .sort((a, b) => b.headcount - a.headcount || a.name.localeCompare(b.name))
        .map((c) => ({
          key: c.id,
          label: c.name,
          text: c.headcount > 0 ? `${c.name} ${c.headcount} 人` : c.name,
          match: c.name,
          count: c.headcount > 0 ? `${c.headcount} 人` : '人数未填',
          title: `${c.trade}${c.leader ? ` · 负责人 ${c.leader}` : ''}`,
        })),
    [crews],
  );
  const pickedCrews = crews.filter((c) => draft.workContent.includes(c.name));
  const pickedPeople = pickedCrews.reduce((sum, c) => sum + c.headcount, 0);

  const riskChips = useMemo(() => RISK_PRESETS.map(chipOf), []);
  const activityChips = useMemo(() => ACTIVITY_PRESETS.map(chipOf), []);
  const monthList = useMemo(
    () => [...logs].sort((a, b) => b.logDate.localeCompare(a.logDate)),
    [logs],
  );

  return (
    <div className="canvas-inner">
      <div className="filters">
        <span style={{ fontSize: 'var(--text-footnote)', color: 'var(--label-secondary)' }}>日期</span>
        <input
          className="input"
          type="date"
          style={{ width: 168 }}
          value={date}
          onChange={(e) => void goto(e.target.value || date)}
          aria-label="日志日期"
        />
        <Button size="sm" variant="quiet" onClick={() => void goto(shiftDate(date, -1))}>
          前一天
        </Button>
        <Button size="sm" variant="quiet" onClick={() => void goto(today())}>
          今天
        </Button>
        <Button size="sm" variant="quiet" onClick={() => void goto(shiftDate(date, 1))}>
          后一天
        </Button>
        <ComboCell
          inputClassName="input"
          style={{ width: 128 }}
          value={draft.weather}
          options={WEATHERS}
          placeholder="天气"
          ariaLabel="天气状况"
          onChange={(v) => patch('weather', v)}
        />
        <ExportsButton onClick={openExports} />
        <div className="toolbar-right">
          <span className="toolbar-meta">
            本月 {logs.length}/{monthDays} 天 · 本页 {filled}/8 段
          </span>
          <span className="save-state" title="输入停顿 0.6 秒自动保存，也可以按 Ctrl+S">
            {saving
              ? '正在保存…'
              : dirty
                ? hasLogContent(draft)
                  ? '待保存…'
                  : '空页面，不保存'
                : savedAt
                  ? `已保存 ${savedAt}`
                  : '自动保存已开启'}
          </span>
          {/* 导出放在原「保存」的位置：保存已经全自动，这个位置留给唯一的手动动作 */}
          <div className="menu-select" ref={exportBoxRef}>
            <button
              type="button"
              className={`btn btn-primary${exportOpen ? ' is-open' : ''}`}
              aria-haspopup="menu"
              aria-expanded={exportOpen}
              disabled={exporting !== null}
              onClick={() => setExportOpen((v) => !v)}
            >
              {exporting !== null ? '生成中…' : '导出 PDF'}
              <span className="menu-caret" aria-hidden="true">
                ⌄
              </span>
            </button>
            {exportOpen ? (
              <div className="menu-panel output-panel" role="menu" aria-label="导出安全日志">
                <button
                  type="button"
                  role="menuitem"
                  className="menu-option"
                  onClick={() => {
                    setExportOpen(false);
                    void exportPdf('day');
                  }}
                >
                  <span className="menu-option-text">导出当日（{date.slice(5)}）</span>
                </button>
                <button
                  type="button"
                  role="menuitem"
                  className="menu-option"
                  onClick={() => {
                    setExportOpen(false);
                    void exportPdf('month');
                  }}
                >
                  <span className="menu-option-text">导出整月（{month}）</span>
                </button>
              </div>
            ) : null}
          </div>
        </div>
      </div>

      {message ? (
        <div className={`notice${message.tone === 'error' ? ' notice--error' : ''}`}>
          <span>{message.text}</span>
        </div>
      ) : null}

      <div className="log-split">
        <div className="stack">
          <div className="card">
            <div className="card-head">
              <span className="card-title">一、当日主要施工内容、安全风险和安全活动</span>
              <span className="card-hint">{date === today() ? '今天' : date}</span>
            </div>
            <div className="section-block">
              <Field label="当日施工主要部位、施工内容和作业人数">
                <ChipTextarea
                  value={draft.workContent}
                  onChange={(v) => patch('workContent', v)}
                  chips={crewChips}
                  placeholder="例：原料车间 2 层模板安装，木工 12 人、钢筋工 8 人；成品库地坪浇筑 6 人；新进场 3 人。"
                  extra={
                    pickedCrews.length > 0 ? (
                      <span className="chip-total">
                        已带入 {pickedCrews.length} 个班组 · 共 {pickedPeople} 人
                      </span>
                    ) : null
                  }
                />
              </Field>
              <Field label="当日主要安全生产风险">
                <ChipTextarea
                  value={draft.mainRisk}
                  onChange={(v) => patch('mainRisk', v)}
                  chips={riskChips}
                  minHeight={72}
                  placeholder="例：高处作业、起重吊装、模板支撑体系、临时用电、有限空间作业。"
                />
              </Field>
              <Field label="当日安全活动情况">
                <ChipTextarea
                  value={draft.activity}
                  onChange={(v) => patch('activity', v)}
                  chips={activityChips}
                  minHeight={72}
                  placeholder="例：班前教育；项目部周检查；监理组织的工地例会；安全技术交底 2 次；应急演练。"
                />
              </Field>
            </div>
          </div>

          <div className="card">
            <div className="card-head">
              <span className="card-title">二、检查情况</span>
              <div style={{ flex: 1 }} />
              <Button size="sm" variant="quiet" onClick={copyPrevious}>
                沿用上月最近一条
              </Button>
            </div>
            <div className="section-block">
              {CHECK_FIELDS.map((f) => (
                <Field key={f.key} label={f.label}>
                  <textarea
                    className="textarea"
                    style={{ minHeight: 72 }}
                    rows={f.rows}
                    placeholder={f.hint}
                    value={draft[f.key]}
                    onChange={(e) => patch(f.key, e.target.value)}
                  />
                  <details>
                    <summary
                      style={{
                        cursor: 'pointer',
                        fontSize: 'var(--text-caption1)',
                        color: 'var(--label-secondary)',
                      }}
                    >
                      填写说明
                    </summary>
                    <div className="guide-box" style={{ marginTop: 'var(--space-1)' }}>
                      {f.guide}
                    </div>
                  </details>
                </Field>
              ))}
            </div>
          </div>

          <div className="card">
            <div className="card-head">
              <span className="card-title">当日检查需限期整改的安全隐患一览表</span>
              <span className="card-hint">导出时不足 5 行自动补空行</span>
              <div style={{ flex: 1 }} />
              <Button size="sm" variant="quiet" onClick={() => setCols({ ...LOG_COL_DEFAULT })}>
                重置列宽
              </Button>
              <Button size="sm" variant="quiet" onClick={addItem}>
                ＋ 加一行
              </Button>
            </div>
            {draft.items.length === 0 ? (
              <Empty title="当天没有需限期整改的隐患" hint="点右上角「＋ 加一行」登记。" />
            ) : (
              <div className="log-items-wrap" ref={tableRef}>
              <table className="log-items">
                <colgroup>
                  <col style={{ width: colW('location') }} />
                  <col />
                  <col style={{ width: colW('measure') }} />
                  <col style={{ width: colW('deadline') }} />
                  <col style={{ width: colW('owner') }} />
                  <col style={{ width: colW('review') }} />
                  <col style={{ width: colW('ledger') }} />
                </colgroup>
                <thead>
                  <tr>
                    <th>
                      部位
                      <span className="col-grip" onPointerDown={(e) => dragCol('location', e)} />
                    </th>
                    <th>安全隐患</th>
                    <th>
                      处置措施
                      <span className="col-grip" onPointerDown={(e) => dragCol('measure', e)} />
                    </th>
                    <th>
                      整改期限
                      <span className="col-grip" onPointerDown={(e) => dragCol('deadline', e)} />
                    </th>
                    <th className="th-nowrap">
                      整改责任人
                      <span className="col-grip" onPointerDown={(e) => dragCol('owner', e)} />
                    </th>
                    <th>
                      复核整改情况 / 复核日期
                      <span className="col-grip" onPointerDown={(e) => dragCol('review', e)} />
                    </th>
                    <th>
                      台账
                      <span className="col-grip" onPointerDown={(e) => dragCol('ledger', e)} />
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {draft.items.map((item, idx) => (
                    <tr key={idx}>
                      <td className="cell-first">
                        <button
                          type="button"
                          className="row-handle"
                          onClick={() => removeItem(idx)}
                          title={`第 ${idx + 1} 行 · 点一下删掉这行`}
                          aria-label={`删除第 ${idx + 1} 行`}
                        >
                          <span className="row-no" aria-hidden="true">
                            {idx + 1}
                          </span>
                          <span className="row-x" aria-hidden="true">
                            ✕
                          </span>
                        </button>
                        <ComboCell
                          value={item.location}
                          options={locations}
                          onChange={(v) => setItem(idx, 'location', v)}
                          placeholder="原料车间 2 层东侧"
                          ariaLabel={`第 ${idx + 1} 行部位`}
                          inputClassName=""
                        />
                      </td>
                      <td>
                        <input
                          value={item.hazard}
                          onChange={(e) => setItem(idx, 'hazard', e.target.value)}
                          placeholder="临边防护栏杆缺失"
                          title={item.hazard || undefined}
                          aria-label={`第 ${idx + 1} 行安全隐患`}
                        />
                      </td>
                      <td>
                        <input
                          value={item.measure}
                          onChange={(e) => setItem(idx, 'measure', e.target.value)}
                          placeholder="补齐栏杆并挂密目网"
                          title={item.measure || undefined}
                          aria-label={`第 ${idx + 1} 行处置措施`}
                        />
                      </td>
                      <td>
                        <input
                          type="date"
                          value={item.deadline}
                          onChange={(e) => setItem(idx, 'deadline', e.target.value)}
                          aria-label={`第 ${idx + 1} 行整改期限`}
                        />
                      </td>
                      <td>
                        <input
                          value={item.owner}
                          onChange={(e) => setItem(idx, 'owner', e.target.value)}
                          placeholder="张伟"
                          title={item.owner || undefined}
                          aria-label={`第 ${idx + 1} 行整改责任人`}
                        />
                      </td>
                      <td>
                        <input
                          value={item.review}
                          onChange={(e) => setItem(idx, 'review', e.target.value)}
                          placeholder="已整改，12 月 10 日复核合格"
                          title={item.review || undefined}
                          aria-label={`第 ${idx + 1} 行复核情况`}
                        />
                      </td>
                      <td>
                        {draft.id && promoted.includes(`${draft.id}:${idx}`) ? (
                          <Badge tone="green">已转</Badge>
                        ) : (
                          <Button
                            size="sm"
                            variant="quiet"
                            style={{ whiteSpace: 'nowrap', paddingInline: 6 }}
                            onClick={() => void promoteItem(idx)}
                            title="把这一条隐患转到「隐患」页做闭环"
                          >
                            转台账
                          </Button>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
              </div>
            )}
          </div>

          <div className="card">
            <div className="card-head">
              <span className="card-title">签名</span>
            </div>

            <div className="form-grid">
              <Field
                label="专职安全员"
                addon={
                  currentSignature ? (
                    <SigToggle
                      name={signerName}
                      on={sigOn(draft.sigOff, 'signer')}
                      onToggle={() => patch('sigOff', toggleSigOff(draft.sigOff, 'signer'))}
                    />
                  ) : undefined
                }
              >
                <input
                  className="input"
                  value={draft.signer}
                  placeholder="签名人姓名"
                  onChange={(e) => patch('signer', e.target.value)}
                  onBlur={() => {
                    if (dirty && hasLogContent(draft)) void save(true);
                  }}
                />
              </Field>
            </div>
          </div>
        </div>

        <aside className="log-side">
          <div className="card">
            <div className="card-head">
              <span className="card-title">{month} 记录</span>
              <span className="card-hint">
                {logs.length} / {monthDays} 天
              </span>
            </div>
            <div className="log-progress" aria-hidden="true" style={{ marginBottom: 'var(--space-2)' }}>
              <span style={{ width: `${Math.min(100, (logs.length / Math.max(monthDays, 1)) * 100)}%` }} />
            </div>
            {monthList.length === 0 ? (
              <Empty title="本月还没记录" hint="填好左边内容，停手就会自动保存成当天的日志。" />
            ) : (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
                {monthList.map((l) => (
                  <div
                    key={l.id}
                    className={`log-day${l.logDate === date ? ' is-active' : ''}`}
                    role="button"
                    tabIndex={0}
                    onClick={() => void goto(l.logDate)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' || e.key === ' ') {
                        e.preventDefault();
                        void goto(l.logDate);
                      }
                    }}
                    title={`打开 ${l.logDate} 的日志`}
                  >
                    <span className="day-date">{l.logDate.slice(5)}</span>
                    <span>{l.weather || '—'}</span>
                    <span className="day-meta">
                      {l.items.length > 0 ? `隐患 ${l.items.length}` : '无隐患'}
                      {l.signer ? ` · ${l.signer}` : ''}
                    </span>
                    {/* 删除：平时隐藏，鼠标滑到这行才出现（键盘 Tab 到也能看见） */}
                    <button
                      type="button"
                      className="log-day-x"
                      aria-label={`删除 ${l.logDate} 的日志`}
                      title={`删除 ${l.logDate} 的日志`}
                      onClick={(e) => {
                        e.stopPropagation();
                        setPendingDelete({ id: l.id, logDate: l.logDate });
                      }}
                    >
                      ✕
                    </button>
                  </div>
                ))}
              </div>
            )}
          </div>
        </aside>
      </div>

      {pendingDelete ? (
        <Sheet
          title="删除安全日志"
          onClose={() => setPendingDelete(null)}
          footer={
            <>
              <Button variant="quiet" onClick={() => setPendingDelete(null)}>
                取消
              </Button>
              <Button variant="danger" onClick={() => void removeLog(pendingDelete)}>
                确认删除
              </Button>
            </>
          }
        >
          <p style={{ lineHeight: 'var(--line-height-relaxed)' }}>
            将删除 <strong>{pendingDelete.logDate}</strong> 的安全日志（含隐患条目）。该操作不可撤销，
            导出过的 PDF 不受影响。
          </p>
        </Sheet>
      ) : null}
    </div>
  );
}