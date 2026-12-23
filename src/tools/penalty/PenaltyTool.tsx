import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { api, photoUrl } from '@/core/api';
import type {
  Penalty,
  PenaltyAccount,
  PenaltyAccountInput,
  PenaltyBootstrap,
  PenaltyInput,
} from '@/core/types';
import { Button, ComboCell, Empty, ExportsButton, Field, PhotoBox, Sheet, SigToggle } from '@/ui';
import { sigOn, toggleSigOff } from '@/core/signature';
import { AUTOSAVE_DELAY, useFlushOnLeave } from '@/core/useFlushOnLeave';

/* 安全违约处罚单：按公司标准表开单，导出 Word / PDF
   - 表格里的项目名称、项目经理、检查人员、班组都从基础数据来，开单时不用手打
   - 编号 WY-AQ-日期-序号，同一天自动往下排
   - Logo 与收款账户是一次配好、以后每张单都用的东西，放在右侧「单证设置」里 */

const isoDate = (d: Date): string =>
  `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
const today = (): string => isoDate(new Date());
const nowTime = (): string => {
  const d = new Date();
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
};

/* 罚款事由词库：不再写死，用户输入过的自动入库，用得多的排前面
   - 最多留 20 条，写满后新词挤掉「用得最少、最久没用」的那条
   - 存在 tool_state（键 reasons），跟库一起备份，重开软件还在
   - 事由是全工程通用词库，不分工程存 */

/** 词库上限 */
const REASON_MAX = 20;

/** 一张罚单最多几条事由（与后端 clean_reasons 的 truncate(9) 一致，多的一页放不下） */
const REASON_PER_DOC = 9;

/** 出厂种子：计数为 0，前面没有实际使用记录时按这个顺序显示，被挤掉时也从这些开始 */
const REASON_SEED = [
  '高处作业人员未佩戴安全带',
  '进入施工现场未戴安全帽 / 未系帽带',
  '临边、洞口防护缺失未及时恢复',
  '特种作业人员无证上岗',
  '未按专项施工方案施工',
  '临时用电私拉乱接，未做到一机一闸一漏一箱',
  '起重吊装作业无人指挥、无警戒区',
  '动火作业未办理动火证、无监护',
  '脚手架未经验收即投入使用',
  '现场材料堆放混乱，堵塞消防通道',
];

interface ReasonPreset {
  /** 事由正文（不含序号） */
  text: string;
  /** 用过几次（每张单据对同一条只计一次） */
  count: number;
  /** 最后一次使用时间 YYYY-MM-DD HH:mm */
  last: string;
  /** 出厂种子序号：一条都没用过时按这个排，别被打乱 */
  seed?: number;
}

/** 排序：用得多的在前，同样多时最近用过的在前，再按出厂顺序，最后按字面 */
const sortPresets = (list: ReasonPreset[]): ReasonPreset[] =>
  [...list].sort(
    (a, b) =>
      b.count - a.count ||
      b.last.localeCompare(a.last) ||
      (a.seed ?? 1e6) - (b.seed ?? 1e6) ||
      a.text.localeCompare(b.text),
  );

const stampNow = (): string => `${today()} ${nowTime()}`;

/** 写满 20 条后挤掉最不常用的（在已排好序的列表末尾） */
const clampPresets = (list: ReasonPreset[]): ReasonPreset[] => sortPresets(list).slice(0, REASON_MAX);

/** 去掉收尾标点，用来判断"是不是同一条" */
const coreOf = (t: string): string => t.replace(/[，,。.；;、\s]+$/, '');

/** 结尾挂着拼音（如「作业人员现场流动xi'yan」「作业人员xian'c」）——输入法没上屏的中间态，不进词库 */
const isImeFragment = (t: string): boolean => /[a-zA-Z][a-zA-Z']*$/.test(t) && /[a-zA-Z]{2,}/.test(t);

/**
 * 词库归一：每次写入前都跑一遍，保证库里只有"整条写完"的事由。
 * 1. 收尾标点不同视为同一条，次数合并；
 * 2. 短的那条是另一条的前缀、且自己没被真正用过（≤1 次）→ 是打字中间态，丢掉；
 * 3. 结尾是拼音的丢掉。
 */
const normalizePresets = (list: ReasonPreset[]): ReasonPreset[] => {
  const merged: ReasonPreset[] = [];
  list.forEach((p) => {
    const text = p.text.trim();
    if (!text) return;
    const hit = merged.find((q) => coreOf(q.text) === coreOf(text));
    if (hit) {
      hit.count += p.count;
      if (p.last > hit.last) hit.last = p.last;
      // 保留不带收尾标点的写法
      if (coreOf(text) === text && coreOf(hit.text) !== hit.text) hit.text = text;
      return;
    }
    merged.push({ ...p, text });
  });
  return merged.filter((p) => {
    // 真用过（≥2 次）就留着，不再当拼音残留
    if (p.count <= 1 && isImeFragment(p.text)) return false;
    // 出厂种子不参与折叠（它本来就是一条完整事由），只有后加的词才可能是打字中间态
    if (p.seed !== undefined) return true;
    const fragment = merged.some(
      (q) => q !== p && q.text.length > p.text.length && q.text.startsWith(p.text),
    );
    return !(fragment && p.count <= 1);
  });
};

const seedPresets = (): ReasonPreset[] =>
  REASON_SEED.map((text, i) => ({ text, count: 0, last: '', seed: i }));

/** 去掉行首序号（1、 / 1. / 1) / 1．） */
const stripNo = (line: string): string => line.replace(/^\s*\d+\s*[、.．)）]\s*/, '').trim();

/** 文本域内容 → 事由数组（去序号、去空行） */
const parseReasons = (text: string): string[] => text.split('\n').map(stripNo);

/** 事由数组 → 文本域内容（逐行带「1、」序号，与导出件一致） */
const formatReasons = (list: string[]): string =>
  list
    .map((r) => r.trim())
    .filter(Boolean)
    .map((r, i) => `${i + 1}、${r}`)
    .join('\n');

/** 图片统一压成 data URL：照片走 JPEG，Logo 保留 PNG 透明底 */
async function imageToDataUrl(
  file: File,
  maxWidth: number,
  type: 'image/jpeg' | 'image/png',
): Promise<string> {
  if (!file.type.startsWith('image/')) throw new Error('请选择 PNG、JPG 图片');
  if (file.size > 15 * 1024 * 1024) throw new Error('图片超过 15MB，先压缩一下再上传');
  const url = URL.createObjectURL(file);
  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const el = new Image();
      el.onload = () => resolve(el);
      el.onerror = () => reject(new Error('这张图片读不出来，换一张试试'));
      el.src = url;
    });
    if (!img.naturalWidth || !img.naturalHeight) throw new Error('这张图片是空的');
    const scale = Math.min(1, maxWidth / img.naturalWidth);
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.round(img.naturalWidth * scale));
    canvas.height = Math.max(1, Math.round(img.naturalHeight * scale));
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('当前环境不支持图片处理，请在桌面端上传');
    if (type === 'image/jpeg') {
      ctx.fillStyle = '#fff';
      ctx.fillRect(0, 0, canvas.width, canvas.height);
    }
    ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
    let out = canvas.toDataURL(type, type === 'image/jpeg' ? 0.85 : undefined);
    // 入库有上限，太大了再压一档
    if (out.length > 900_000 && type === 'image/jpeg') {
      out = canvas.toDataURL('image/jpeg', 0.7);
    }
    return out;
  } finally {
    URL.revokeObjectURL(url);
  }
}

/** 最近一张单据：按发生日期 + 编号排序取最新。新单据的单据基础信息默认照它带出。 */
const latestOf = (rows: Penalty[]): Penalty | undefined =>
  [...rows].sort((a, b) =>
    `${b.occurDate}${b.serial}`.localeCompare(`${a.occurDate}${a.serial}`),
  )[0];

const toInput = (p: Penalty): PenaltyInput => ({
  id: p.id,
  projectId: p.projectId,
  serial: p.serial,
  occurDate: p.occurDate,
  occurTime: p.occurTime,
  projectName: p.projectName,
  unit: p.unit,
  manager: p.manager,
  inspector: p.inspector,
  amount: p.amount,
  reasons: p.reasons.length > 0 ? p.reasons : [''],
  photos: p.photos,
  accountName: p.accountName,
  accountNo: p.accountNo,
  accountBank: p.accountBank,
  sigOff: p.sigOff ?? '',
  hazardIds: p.hazardIds ?? [],
});

/** 台账页点「开罚单」时把这条隐患带过来（只带一次，读完就删） */
const PENDING_KEY = 'urbsafe.pendingPenalty';
/** 工具页是常驻挂载的，跨页传参走自定义事件最稳：台账那边 dispatch，这边一直听着 */
export const OPEN_PENALTY_EVENT = 'urbsafe:open-penalty';

interface PendingPenalty {
  unit: string;
  reason: string;
  amount: number;
  hazardIds: string[];
}

function takePending(): PendingPenalty | null {
  try {
    const raw = sessionStorage.getItem(PENDING_KEY);
    if (!raw) return null;
    sessionStorage.removeItem(PENDING_KEY);
    const parsed = JSON.parse(raw) as PendingPenalty;
    if (!parsed || !Array.isArray(parsed.hazardIds)) return null;
    return parsed;
  } catch {
    return null;
  }
}

export default function PenaltyTool({ projectId }: { projectId: string }) {
  const [boot, setBoot] = useState<PenaltyBootstrap | null>(null);
  const [list, setList] = useState<Penalty[]>([]);
  const [draft, setDraft] = useState<PenaltyInput>({
    projectId,
    serial: '',
    occurDate: today(),
    occurTime: nowTime(),
    projectName: '',
    unit: '',
    manager: '',
    inspector: '',
    amount: 0,
    reasons: [''],
    photos: [],
    accountName: '',
    accountNo: '',
    accountBank: '',
    // 新罚单：两个签字位默认只打名字，点 ✍ 才贴电子签名
    sigOff: 'manager,inspector',
    hazardIds: [],
  });
  const [dirty, setDirty] = useState(false);
  const [saving, setSaving] = useState(false);
  const [savedAt, setSavedAt] = useState('');
  const [exporting, setExporting] = useState<'word' | 'pdf' | null>(null);
  const [message, setMessage] = useState<{ tone: 'ok' | 'error'; text: string } | null>(
    null,
  );
  const [accountsOpen, setAccountsOpen] = useState(false);
  const [logoOpen, setLogoOpen] = useState(false);
  const [presetsOpen, setPresetsOpen] = useState(false);
  const [headerText, setHeaderText] = useState('');
  const [confirmDelete, setConfirmDelete] = useState<Penalty | null>(null);
  const photoRef = useRef<HTMLInputElement | null>(null);
  /** 当前选中的照片格（粘贴 / 上传落到它上面） */
  const [photoSlot, setPhotoSlot] = useState(0);
  const photoSlotRef = useRef(0);
  const logoRef = useRef<HTMLInputElement | null>(null);
  /** 电子签名：签名图在人员台账上传，这里只按姓名标记「导出会贴图」 */
  const [signedNames, setSignedNames] = useState<Set<string>>(new Set());

  useEffect(() => {
    let alive = true;
    api
      .signatureList()
      .then((list) => {
        if (alive) {
          setSignedNames(new Set(list.filter((s) => s.image.trim()).map((s) => s.name.trim())));
        }
      })
      .catch(() => undefined);
    return () => {
      alive = false;
    };
  }, []);

  const draftRef = useRef(draft);
  draftRef.current = draft;
  const bootRef = useRef<PenaltyBootstrap | null>(boot);
  bootRef.current = boot;
  const savingRef = useRef(false);

  /* ---------------- 罚款事由词库 ---------------- */

  const [presets, setPresets] = useState<ReasonPreset[]>(seedPresets);
  const presetsRef = useRef(presets);
  presetsRef.current = presets;
  /** 词库读回来之前不要回写，免得把库里的换成种子 */
  const presetsReady = useRef(false);

  useEffect(() => {
    let alive = true;
    api
      .uiStateGet('penalty', 'reasons')
      .then((raw) => {
        if (!alive) return;
        const parsed = (() => {
          try {
            const v = JSON.parse(raw || '[]');
            return Array.isArray(v) ? v : [];
          } catch {
            return [];
          }
        })();
        const clean: ReasonPreset[] = parsed
          .filter((p: unknown) => {
            const t = (p as ReasonPreset | null)?.text;
            return typeof t === 'string' && t.trim() !== '';
          })
          .map((p: ReasonPreset) => ({
            text: String(p.text).trim(),
            count: Number.isFinite(Number(p.count)) ? Math.max(0, Number(p.count)) : 0,
            last: typeof p.last === 'string' ? p.last : '',
            seed: Number.isFinite(Number(p.seed)) ? Number(p.seed) : undefined,
          }));
        // 还没记过：先用出厂种子，等真用过再被逐步替换
        const list = clean.length ? clampPresets(normalizePresets(clean)) : seedPresets();
        setPresets(list);
        presetsRef.current = list;
        // 老库里有打字中间态（「作业」「作业人员现场liu」之类），读出来顺手清一次并回写
        if (clean.length && JSON.stringify(list) !== JSON.stringify(clean)) {
          void api
            .uiStateSet('penalty', 'reasons', JSON.stringify(list))
            .catch(() => undefined);
        }
      })
      .catch(() => undefined)
      .finally(() => {
        presetsReady.current = true;
      });
    return () => {
      alive = false;
    };
  }, []);

  const persistPresets = useCallback((next: ReasonPreset[]) => {
    const list = clampPresets(normalizePresets(next));
    setPresets(list);
    presetsRef.current = list;
    if (!presetsReady.current) return;
    void api.uiStateSet('penalty', 'reasons', JSON.stringify(list)).catch(() => undefined);
  }, []);

  /** 用过就加一次；库里没有就新增 */
  const bumpPresets = useCallback(
    (texts: string[]) => {
      const want = [...new Set(texts.map(stripNo).filter(Boolean))];
      if (!want.length) return;
      const map = new Map(presetsRef.current.map((p) => [p.text, { ...p }]));
      const now = stampNow();
      want.forEach((t) => {
        const hit = map.get(t);
        if (hit) {
          hit.count += 1;
          hit.last = now;
        } else {
          map.set(t, { text: t, count: 1, last: now });
        }
      });
      persistPresets([...map.values()]);
    },
    [persistPresets],
  );

  /** 入库：只在「这一行写完了」时调（失焦 / 保存单据），打字过程中不记 */
  const rememberPresets = useCallback(
    (texts: string[]) => {
      const want = [
        ...new Set(texts.map(stripNo).filter((t) => t.length >= 4 && !isImeFragment(t))),
      ];
      if (!want.length) return;
      const known = new Set(presetsRef.current.map((p) => p.text));
      const fresh = want.filter((t) => !known.has(t));
      if (!fresh.length) return;
      const now = stampNow();
      // 新词接在种子后面排，别让「事由1/事由10」这种按字面乱序
      const maxSeed = presetsRef.current.reduce((m, p) => Math.max(m, p.seed ?? -1), -1);
      persistPresets([
        ...presetsRef.current,
        ...fresh.map((text, i) => ({ text, count: 1, last: now, seed: maxSeed + 1 + i })),
      ]);
    },
    [persistPresets],
  );

  const applyBoot = useCallback(
    (b: PenaltyBootstrap, keepDraft = false) => {
      setBoot(b);
      setList(b.penalties);
      setHeaderText(b.config.header);
      if (keepDraft) return;
      setDraft((d) => {
        // 正在编辑已有单据：只补配置，不动单面
        if (d.id) return d;
        const base: PenaltyInput = {
          ...d,
          projectId,
          serial: b.nextSerial,
          occurDate: today(),
          occurTime: nowTime(),
          projectName: '',
          manager: d.manager || b.manager,
          inspector: d.inspector || b.inspector,
          accountName: b.accounts[0]?.accountName ?? '',
          accountNo: b.accounts[0]?.accountNo ?? '',
          accountBank: b.accounts[0]?.bank ?? '',
        };
        // 单据基础信息默认照最近一张带出；金额、事由、照片、联动的隐患属于本次事项，留给用户填
        const last = latestOf(b.penalties);
        if (!last) return base;
        return {
          ...base,
          unit: last.unit,
          manager: last.manager || base.manager,
          inspector: last.inspector || base.inspector,
          projectName: last.projectName,
          sigOff: last.sigOff ?? base.sigOff,
          amount: 0,
          reasons: [''],
          photos: [],
          hazardIds: [],
        };
      });
    },
    [projectId],
  );

  useEffect(() => {
    let alive = true;
    api
      .penaltyBootstrap(today())
      .then((b) => {
        if (!alive) return;
        // 默认值统一由 applyBoot 定（含「照最近一张带出单据基础信息」），这里不再覆盖项目经理 / 检查人员
        applyBoot(b);
        // 从隐患台账点「开罚单」过来的：把责任单位、事由、金额、隐患号一次带进来
        const pending = takePending();
        if (pending) {
          setDraft((d) => ({
            ...d,
            unit: pending.unit || d.unit,
            // 这条隐患所在的单位有负责人就用它，别被继承来的项目经理盖住
            manager:
              b.unitDetails.find((u) => u.name === pending.unit)?.leader ||
              d.manager ||
              b.manager,
            reasons: pending.reason ? [pending.reason] : d.reasons,
            amount: pending.amount > 0 ? pending.amount : d.amount,
            hazardIds: pending.hazardIds,
          }));
          setDirty(true);
        }
      })
      .catch((e) => alive && setMessage({ tone: 'error', text: String(e) }));
    return () => {
      alive = false;
    };
  }, [applyBoot]);

  const patch = <K extends keyof PenaltyInput>(key: K, value: PenaltyInput[K]) => {
    setDraft((d) => ({ ...d, [key]: value }));
    setDirty(true);
  };

  /** 隐患台账点「开罚单」：换一张空白单，把责任单位 / 事由 / 金额 / 隐患号带进来 */
  useEffect(() => {
    const onOpen = (e: Event) => {
      const payload = (e as CustomEvent<PendingPenalty>).detail;
      if (!payload) return;
      const leader = bootRef.current?.unitDetails.find((u) => u.name === payload.unit)?.leader;
      setDraft((d) => ({
        ...d,
        id: undefined,
        unit: payload.unit || d.unit,
        manager: leader || d.manager || '',
        reasons: payload.reason ? [payload.reason] : [''],
        amount: payload.amount > 0 ? payload.amount : d.amount,
        hazardIds: payload.hazardIds ?? [],
      }));
      setDirty(true);
      setSavedAt('');
      setMessage({ tone: 'ok', text: '已按这条隐患起草罚单，核对金额后保存' });
    };
    window.addEventListener(OPEN_PENALTY_EVENT, onOpen);
    return () => window.removeEventListener(OPEN_PENALTY_EVENT, onOpen);
  }, []);

  /* 罚款事由：多行一行一条，行首自动带「1、」序号（与导出件一致）；存库时剥掉序号 */
  const [reasonText, setReasonTextEditor] = useState(() => formatReasons(draft.reasons));
  const reasonRef = useRef<HTMLTextAreaElement | null>(null);
  /** 光标所在行，用来做关键词命中提示 */
  const [caretLine, setCaretLine] = useState('');

  /** draft.reasons 变了（切单、从隐患台账带出）就按带序号重排；自己打字时两边本就一致，不动它 */
  useEffect(() => {
    const fromDraft = draft.reasons.map(stripNo).filter(Boolean).join('\n');
    const fromEditor = parseReasons(reasonText).filter(Boolean).join('\n');
    if (fromDraft === fromEditor) return;
    setReasonTextEditor(formatReasons(draft.reasons));
  }, [draft.reasons, reasonText]);

  const syncCaretLine = (text: string, pos: number) => {
    const upto = text.slice(0, Math.max(0, pos));
    setCaretLine(stripNo(upto.slice(upto.lastIndexOf('\n') + 1)));
  };

  const setReasonText = (v: string) => {
    setReasonTextEditor(v);
    setDraft((d) => ({ ...d, reasons: parseReasons(v) }));
    setDirty(true);
  };

  /** 输入法还在拼（没上屏）时不要动词库，否则会把「作业人员现场liu」这种中间态存进去 */
  const composingRef = useRef(false);

  /** 关键词命中：当前这一行打到一半，就从词库里找能补全的整条 */
  const reasonHints = useMemo(() => {
    const q = caretLine.trim();
    if (q.length < 3) return [];
    const onDoc = new Set(parseReasons(reasonText).map((l) => l.trim()));
    return presets.filter((p) => p.text !== q && !onDoc.has(p.text) && p.text.includes(q)).slice(0, 4);
  }, [caretLine, presets, reasonText]);

  /** 命中提示点一下：把光标这一行整条换成词库里的，重排序号 */
  const applyReasonHint = (text: string) => {
    const pos = reasonRef.current?.selectionStart ?? reasonText.length;
    const idx = reasonText.slice(0, pos).split('\n').length - 1;
    const lines = reasonText.split('\n');
    lines[idx] = text;
    setReasonText(formatReasons(lines));
    setCaretLine('');
  };

  const filledReasons = draft.reasons.filter((r) => r.trim());
  const canSave = draft.unit.trim() !== '' && filledReasons.length > 0;
  /** 关窗口/切页时判断「这条能不能存」，得读此刻的值 */
  const canSaveRef = useRef(false);
  canSaveRef.current = canSave;

  /** 一张单对同一条事由只计一次使用（自动保存在反复触发，不能重复计） */
  const bumpedRef = useRef<Set<string>>(new Set());

  /* ---------------- 保存 ---------------- */

  const save = useCallback(
    async (silent = false): Promise<Penalty | null> => {
      const snap = draftRef.current;
      // 库里只存干净的事由（序号由导出件自己编），这里再剥一次兜底
      const cleanReasons = snap.reasons.map(stripNo).filter(Boolean);
      if (!snap.unit.trim() || !cleanReasons.length) {
        if (!silent) {
          setMessage({ tone: 'error', text: '填好「责任单位」和「罚款事由」就能保存了' });
        }
        return null;
      }
      if (savingRef.current) return null;
      savingRef.current = true;
      setSaving(true);
      try {
        const saved = await api.penaltySave({
          ...snap,
          reasons: cleanReasons,
          projectId,
          serial: snap.serial.trim(),
        });
        setDraft(toInput(saved));
        setDirty(false);
        setSavedAt(nowTime());
        // 只有"人点保存"才算真用出去一次；自动保存每 0.6 秒跑一次，
// 那时候用户可能还在打字，把半截内容当预设入库是最脏的
        if (!silent) {
          const fresh = cleanReasons.filter((t) => {
            const k = `${saved.serial}\u0000${t}`;
            if (bumpedRef.current.has(k)) return false;
            bumpedRef.current.add(k);
            return true;
          });
          if (fresh.length) bumpPresets(fresh);
        }
        setList((prev) => {
          const rest = prev.filter((p) => p.id !== saved.id);
          return [saved, ...rest].sort((a, b) =>
            `${b.occurDate}${b.serial}`.localeCompare(`${a.occurDate}${a.serial}`),
          );
        });
        if (!silent) setMessage({ tone: 'ok', text: `已保存 ${saved.serial}` });
        return saved;
      } catch (e) {
        setMessage({ tone: 'error', text: String(e) });
        return null;
      } finally {
        savingRef.current = false;
        setSaving(false);
      }
    },
    [projectId, bumpPresets],
  );

  /** 输入停顿 0.6 秒自动保存；Ctrl+S 立即保存 */
  useEffect(() => {
    if (!dirty || !canSave) return;
    const t = window.setTimeout(() => void save(true), AUTOSAVE_DELAY);
    return () => window.clearTimeout(t);
  }, [dirty, canSave, save, draft]);

  /* 切走 / 最小化 / 关窗口前补写一次（录入即保存的兜底） */
  useFlushOnLeave(() => {
    if (dirty && canSaveRef.current) return save(true);
    return undefined;
  });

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

  /* ---------------- 导出 ---------------- */

  /** 打开导出文件夹（按钮在日期选择器后面） */
  const openExports = () => {
    api.openExportsDir().catch((e) => setMessage({ tone: 'error', text: String(e) }));
  };

  const doExport = async (kind: 'word' | 'pdf') => {
    setMessage(null);
    const saved = await save(true);
    const id = saved?.id ?? draftRef.current.id;
    if (!id) {
      setMessage({ tone: 'error', text: '先填好内容并保存，才能导出' });
      return;
    }
    setExporting(kind);
    try {
      // 导出成功不弹提示行，成品用工具条上的「导出文件夹」去看
      await api.penaltyExport(id, kind);
    } catch (e) {
      setMessage({ tone: 'error', text: String(e) });
    } finally {
      setExporting(null);
    }
  };

  /* ---------------- 新建 / 编辑 / 删除 ---------------- */

  const startNew = async () => {
    try {
      const b = await api.penaltyBootstrap(today());
      setBoot(b);
      setList(b.penalties);
      const base: PenaltyInput = {
        projectId,
        serial: b.nextSerial,
        occurDate: today(),
        occurTime: nowTime(),
        projectName: '',
        unit: '',
        manager: b.manager,
        inspector: b.inspector,
        amount: 0,
        reasons: [''],
        photos: [],
        accountName: b.accounts[0]?.accountName ?? '',
        accountNo: b.accounts[0]?.accountNo ?? '',
        accountBank: b.accounts[0]?.bank ?? '',
        sigOff: 'manager,inspector',
        hazardIds: [],
      };
      // 单据基础信息默认照最近一张带出；金额与事由属于本次违约事项，保持空白
      const last = latestOf(b.penalties);
      setDraft(
        last
          ? {
              ...base,
              unit: last.unit,
              manager: last.manager || base.manager,
              inspector: last.inspector || base.inspector,
              projectName: last.projectName,
              sigOff: last.sigOff ?? base.sigOff,
            }
          : base,
      );
      setDirty(false);
      setSavedAt('');
      setMessage(
        last
          ? { tone: 'ok', text: `已照 ${last.serial} 带出责任单位、项目经理与检查人员，事由和金额按本次填` }
          : null,
      );
    } catch (e) {
      setMessage({ tone: 'error', text: String(e) });
    }
  };

  const removePenalty = async () => {
    if (!confirmDelete) return;
    try {
      await api.penaltyDelete(confirmDelete.id);
      setList((prev) => prev.filter((p) => p.id !== confirmDelete.id));
      if (draft.id === confirmDelete.id) void startNew();
      setMessage({ tone: 'ok', text: `已删除 ${confirmDelete.serial}` });
    } catch (e) {
      setMessage({ tone: 'error', text: String(e) });
    } finally {
      setConfirmDelete(null);
    }
  };

  /* ---------------- 照片 / Logo ---------------- */

  /** 把选好的图片放到第 at 格，多张就依次往后排（与检查记录同一套逻辑） */
  const placePhotosAt = useCallback(async (files: File[], at: number) => {
    if (files.length === 0) return;
    const room = 4 - at;
    if (room <= 0) {
      setMessage({ tone: 'error', text: '现场照片最多 4 张，先移除一张再加' });
      return;
    }
    try {
      const picked = files.slice(0, room);
      const urls: string[] = [];
      for (const f of picked) urls.push(await imageToDataUrl(f, 1600, 'image/jpeg'));
      setDraft((d) => {
        const next = [...d.photos];
        urls.forEach((u, k) => {
          next[at + k] = u;
        });
        return { ...d, photos: next.filter(Boolean).slice(0, 4) };
      });
      const landed = Math.min(4, at + urls.length);
      setPhotoSlot(landed);
      photoSlotRef.current = landed;
      setDirty(true);
      if (files.length > room) {
        setMessage({ tone: 'ok', text: '现场照片最多 4 张，多的那几张没加进去' });
      }
    } catch (e) {
      setMessage({ tone: 'error', text: String(e) });
    } finally {
      if (photoRef.current) photoRef.current.value = '';
    }
  }, []);

  /** 「＋ 粘贴」：直接读剪贴板里的图片，读不到就提示按 Ctrl+V */
  const pastePhotoAt = async (at: number) => {
    setPhotoSlot(at);
    photoSlotRef.current = at;
    try {
      const items = await navigator.clipboard.read();
      for (const item of items) {
        const type = item.types.find((t) => t.startsWith('image/'));
        if (!type) continue;
        const blob = await item.getType(type);
        const ext = type.split('/')[1] || 'png';
        await placePhotosAt([new File([blob], `clipboard.${ext}`, { type })], at);
        return;
      }
      setMessage({ tone: 'error', text: '剪贴板里没有图片，先截个图再点「＋ 粘贴」' });
    } catch {
      setMessage({ tone: 'error', text: '系统没允许直接读剪贴板，点一下照片框再按 Ctrl+V' });
    }
  };

  /** Ctrl+V 直接粘截图：手机拍完发到电脑、微信截图都能用 */
  useEffect(() => {
    const onPaste = (e: ClipboardEvent) => {
      const items = e.clipboardData?.items;
      if (!items || items.length === 0) return;
      const files: File[] = [];
      for (const item of Array.from(items)) {
        if (item.kind !== 'file' || !item.type.startsWith('image/')) continue;
        const f = item.getAsFile();
        if (f) files.push(f);
      }
      if (files.length === 0) return;
      e.preventDefault();
      void placePhotosAt(files, photoSlotRef.current);
    };
    window.addEventListener('paste', onPaste);
    return () => window.removeEventListener('paste', onPaste);
  }, [placePhotosAt]);

  const pickLogo = async (file: File) => {
    try {
      const data = await imageToDataUrl(file, 600, 'image/png');
      const cfg = await api.penaltyConfigSave(data, headerText);
      setBoot((b) => (b ? { ...b, config: cfg } : b));
      setHeaderText(cfg.header);
      setMessage({ tone: 'ok', text: '企业 Logo 已更新，下次导出即生效' });
    } catch (e) {
      setMessage({ tone: 'error', text: String(e) });
    } finally {
      if (logoRef.current) logoRef.current.value = '';
    }
  };

  /** 抬头改完离开输入框就存，留空 = 回到公司标准文案 */
  const saveHeader = async (value: string) => {
    const next = value.trim();
    if (next === (boot?.config.header ?? '')) {
      setHeaderText(boot?.config.header ?? '');
      return;
    }
    try {
      const cfg = await api.penaltyConfigSave(boot?.config.logo ?? '', next);
      setBoot((b) => (b ? { ...b, config: cfg } : b));
      setHeaderText(cfg.header);
      setMessage({ tone: 'ok', text: '表头已更新，下次导出即生效' });
    } catch (e) {
      setMessage({ tone: 'error', text: String(e) });
      setHeaderText(boot?.config.header ?? '');
    }
  };

  const resetLogo = async () => {
    try {
      const cfg = await api.penaltyConfigSave('', headerText);
      setBoot((b) => (b ? { ...b, config: cfg } : b));
      setHeaderText(cfg.header);
      setMessage({ tone: 'ok', text: '已恢复公司标准 Logo' });
    } catch (e) {
      setMessage({ tone: 'error', text: String(e) });
    }
  };

  /* ---------------- 收款账户 ---------------- */

  const accounts = boot?.accounts ?? [];
  const accountKey = `${draft.accountName}|${draft.accountNo}|${draft.accountBank}`;
  const matchedAccount = accounts.find(
    (a) => `${a.accountName}|${a.accountNo}|${a.bank}` === accountKey,
  );

  const refreshAccounts = async () => {
    const b = await api.penaltyBootstrap(today());
    setBoot(b);
  };

  const saveAccountRow = async (input: PenaltyAccountInput) => {
    const saved = await api.penaltyAccountSave({ ...input, projectId });
    await refreshAccounts();
    return saved;
  };

  const deleteAccountRow = async (id: string) => {
    await api.penaltyAccountDelete(id);
    await refreshAccounts();
    if (draft.accountName && !accounts.some((a) => a.id === id)) {
      // 删掉的是当前选的账户：清空，让用户重选
      const still = accounts.find((a) => a.id !== id);
      if (still) {
        setDraft((d) => ({
          ...d,
          accountName: still.accountName,
          accountNo: still.accountNo,
          accountBank: still.bank,
        }));
      }
    }
  };

  const unitOptions = useMemo(() => {
    const units = boot?.units ?? [];
    return draft.unit && !units.includes(draft.unit) ? [draft.unit, ...units] : units;
  }, [boot, draft.unit]);

  /** 责任单位明细（单位 + 班组），用来带出负责人 */
  const unitDetails = useMemo(() => boot?.unitDetails ?? [], [boot]);

  /** 没自定义 Logo 时就显示内置的那张，而不是留一块空白；
     自定义 Logo v12 起存成 photos/ 路径，要经 photoUrl 换成可加载地址 */
  const logoPreview = boot?.config.logo
    ? photoUrl(boot.config.logo)
    : boot?.defaultLogo
      ? photoUrl(boot.defaultLogo)
      : '';

  return (
    <div className="canvas-inner">
      {/* 工具条：编号 / 日期 / 时间 / 保存 / 导出 */}
      <div className="filters">
        <span style={{ fontSize: 'var(--text-footnote)', color: 'var(--label-secondary)' }}>
          编号
        </span>
        <input
          className="input mono"
          style={{ width: 190 }}
          value={draft.serial}
          onChange={(e) => patch('serial', e.target.value)}
          aria-label="表格编号"
        />
        <input
          className="input"
          type="date"
          style={{ width: 158 }}
          value={draft.occurDate}
          onChange={(e) => patch('occurDate', e.target.value || today())}
          aria-label="违约日期"
        />
        <input
          className="input"
          type="time"
          style={{ width: 116 }}
          value={draft.occurTime}
          onChange={(e) => patch('occurTime', e.target.value)}
          aria-label="违约时间"
        />
        <ExportsButton onClick={openExports} />
        <div style={{ flex: 1 }} />
        <span className="save-state" title="输入停顿 0.6 秒自动保存，也可以按 Ctrl+S">
          {saving
            ? '正在保存…'
            : dirty
              ? canSave
                ? '待保存…'
                : '填好责任单位和事由自动保存'
              : savedAt
                ? `已保存 ${savedAt}`
                : '自动保存已开启'}
        </span>
        <Button variant="primary" onClick={() => void save()} disabled={saving || !canSave}>
          {saving ? '保存中…' : '保存'}
        </Button>
        <Button
          variant="secondary"
          disabled={exporting !== null}
          onClick={() => void doExport('word')}
        >
          {exporting === 'word' ? '生成中…' : '导出 Word'}
        </Button>
        <Button
          variant="secondary"
          disabled={exporting !== null}
          onClick={() => void doExport('pdf')}
        >
          {exporting === 'pdf' ? '生成中…' : '导出 PDF'}
        </Button>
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
              <span className="card-title">一、单据基础信息</span>
            </div>
            <div className="section-block">
              <div className="form-grid">
                <Field label="责任单位（班组 / 分包）">
                  <ComboCell
                    inputClassName="input"
                    value={draft.unit}
                    options={unitOptions}
                    placeholder="例：砌筑班组"
                    ariaLabel="责任单位"
                    onChange={(name) => {
                      const hit = unitDetails.find((u) => u.name === name);
                      setDraft((d) => ({
                        ...d,
                        unit: name,
                        // 单位 / 班组带负责人时顺手补上项目经理，已有值不动
                        manager: d.manager || (hit?.leader ?? ''),
                      }));
                      setDirty(true);
                    }}
                  />
                </Field>
                <Field label="罚款金额（元）">
                  <input
                    className="input"
                    type="number"
                    min={0}
                    step={100}
                    value={draft.amount}
                    onChange={(e) => patch('amount', Number(e.target.value) || 0)}
                  />
                </Field>
                <Field
                  label="项目经理"
                  addon={
                    signedNames.has(draft.manager.trim()) ? (
                      <SigToggle
                        name={draft.manager.trim()}
                        on={sigOn(draft.sigOff, 'manager')}
                        onToggle={() => patch('sigOff', toggleSigOff(draft.sigOff, 'manager'))}
                      />
                    ) : undefined
                  }
                >
                  <input
                    className="input"
                    value={draft.manager}
                    onChange={(e) => patch('manager', e.target.value)}
                  />
                </Field>
                <Field
                  label="检查人员"
                  addon={
                    signedNames.has(draft.inspector.trim()) ? (
                      <SigToggle
                        name={draft.inspector.trim()}
                        on={sigOn(draft.sigOff, 'inspector')}
                        onToggle={() => patch('sigOff', toggleSigOff(draft.sigOff, 'inspector'))}
                      />
                    ) : undefined
                  }
                >
                  <input
                    className="input"
                    value={draft.inspector}
                    onChange={(e) => patch('inspector', e.target.value)}
                  />
                </Field>
                <Field label="项目名称（留空 = 用当前工程）" span2>
                  <input
                    className="input"
                    placeholder="默认取当前工程名称"
                    value={draft.projectName}
                    onChange={(e) => patch('projectName', e.target.value)}
                  />
                </Field>
              </div>
            </div>
          </div>

          <div className="card">
            <div className="card-head">
              <span className="card-title">二、罚款事由</span>
            </div>
            <div className="section-block">
              <div
                className="chip-field"
                onFocus={() => setPresetsOpen(true)}
                onBlur={(e) => {
                  if (!e.currentTarget.contains(e.relatedTarget as Node | null)) {
                    setPresetsOpen(false);
                  }
                }}
              >
                {presetsOpen ? (
                  <div className="chip-row">
                    {sortPresets(presets).map((p) => {
                      const on = reasonText.split('\n').some((l) => stripNo(l) === p.text);
                      return (
                        <button
                          key={p.text}
                          type="button"
                          className={`preset-chip${on ? ' is-on' : ''}`}
                          aria-pressed={on}
                          title={`用过 ${p.count} 次${p.last ? `，最近 ${p.last}` : ''}`}
                          onMouseDown={(e) => e.preventDefault()}
                          onClick={() => {
                            // 用真值算，不用闭包里的旧文本，避免自动保存回填时点错行
                            const lines = draftRef.current.reasons.map(stripNo).filter(Boolean);
                            const at = lines.indexOf(p.text);
                            if (at >= 0) lines.splice(at, 1);
                            else lines.push(p.text);
                            setReasonText(formatReasons(lines));
                          }}
                        >
                          {p.text}
                          {p.count > 0 ? <span className="preset-chip-count">{p.count}</span> : null}
                        </button>
                      );
                    })}
                  </div>
                ) : null}
                <textarea
                  ref={reasonRef}
                  className="textarea"
                  style={{ minHeight: 116 }}
                  placeholder="写清违章行为与违反的规定，一行一条；序号自动排"
                  value={reasonText}
                  onChange={(e) => {
                    setReasonText(e.target.value);
                    syncCaretLine(e.target.value, e.target.selectionStart ?? 0);
                  }}
                  onKeyUp={(e) => {
                    const el = e.currentTarget;
                    syncCaretLine(el.value, el.selectionStart ?? 0);
                  }}
                  onClick={(e) => {
                    const el = e.currentTarget;
                    syncCaretLine(el.value, el.selectionStart ?? 0);
                  }}
                  onBlur={() => {
                    // 离开时把序号重排一遍，手删的序号也补回来
                    const cur = reasonRef.current?.value ?? reasonText;
                    const tidy = formatReasons(parseReasons(cur));
                    if (tidy !== cur) setReasonText(tidy);
                    setCaretLine('');
                    // 这一行写完了才入词库：打字过程中（尤其拼音没上屏时）一律不记，
                    // 否则「作业 / 作业人员现场 / 作业人员现场流动」会被攒成一堆半截预设
                    const wasComposing = composingRef.current;
                    composingRef.current = false;
                    if (!wasComposing) rememberPresets(parseReasons(tidy));
                  }}
                  onCompositionStart={() => {
                    composingRef.current = true;
                  }}
                  onCompositionEnd={() => {
                    composingRef.current = false;
                  }}
                  aria-label="罚款事由"
                />
                {reasonHints.length ? (
                  <div className="chip-row" style={{ marginTop: 'var(--space-2)' }}>
                    <span className="preset-hint-label">匹配到</span>
                    {reasonHints.map((p) => (
                      <button
                        key={p.text}
                        type="button"
                        className="preset-chip"
                        onMouseDown={(e) => e.preventDefault()}
                        onClick={() => applyReasonHint(p.text)}
                      >
                        {p.text}
                      </button>
                    ))}
                  </div>
                ) : null}
                {filledReasons.length > REASON_PER_DOC ? (
                  <div
                    className="preset-hint-label"
                    style={{ marginTop: 'var(--space-1)' }}
                    role="status"
                  >
                    一张罚单最多 {REASON_PER_DOC} 条事由（一页放得下），多出的不会保存，请另开一张
                  </div>
                ) : null}
              </div>
            </div>
          </div>

          <div className="card">
            <div className="card-head">
              <span className="card-title">三、现场照片</span>
            </div>
            <div className="section-block">
              <div style={{ display: 'flex', gap: 'var(--space-2)', flexWrap: 'wrap' }}>
                {[0, 1, 2, 3]
                  .slice(0, Math.min(4, draft.photos.length + 1))
                  .map((i) => (
                    <PhotoBox
                      key={i}
                      value={draft.photos[i] ?? ''}
                      label={`现场照片 ${i + 1}`}
                      active={photoSlot === i}
                      width={150}
                      height={112}
                      onSelect={() => {
                        setPhotoSlot(i);
                        photoSlotRef.current = i;
                      }}
                      onPick={() => {
                        setPhotoSlot(i);
                        photoSlotRef.current = i;
                        photoRef.current?.click();
                      }}
                      onPaste={() => void pastePhotoAt(i)}
                      onClear={() => {
                        setDraft((d) => ({
                          ...d,
                          photos: d.photos.filter((_, k) => k !== i),
                        }));
                        setDirty(true);
                      }}
                      onDropFiles={(files) => void placePhotosAt(files, i)}
                    />
                  ))}
                <input
                  ref={photoRef}
                  type="file"
                  accept="image/*"
                  multiple
                  hidden
                  onChange={(e) => {
                    const files = Array.from(e.target.files ?? []);
                    if (files.length > 0) void placePhotosAt(files, photoSlotRef.current);
                  }}
                />
              </div>              <span className="field-hint">
                截图或手机照片可以直接按 Ctrl+V 粘进来（还能一次粘多张），会自动压到打印清晰的大小。
              </span>
            </div>
          </div>
        </div>

        {/* 右栏：单证设置 + 已开单据 */}
        <div className="log-side">
          <div className="card">
            <div className="card-head">
              <span className="card-title">单证设置</span>
            </div>
            <div className="section-block">
              <div className="field">
                <label>表头</label>
                <input
                  className="input"
                  maxLength={40}
                  placeholder="中国五冶  项目管理表格"
                  value={headerText}
                  onChange={(e) => setHeaderText(e.target.value)}
                  onBlur={(e) => void saveHeader(e.currentTarget.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') e.currentTarget.blur();
                  }}
                  aria-label="单证表头"
                />
              </div>

              <div style={{ display: 'flex', alignItems: 'center', gap: 'var(--space-3)' }}>
                <div
                  style={{
                    width: 96,
                    height: 72,
                    padding: 6,
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                    border: '1px solid var(--separator)',
                    borderRadius: 'var(--radius-md)',
                    background: 'var(--bg-secondary)',
                    overflow: 'hidden',
                    flex: '0 0 auto',
                  }}
                >
                  {logoPreview ? (
                    <img
                      src={logoPreview}
                      alt={boot?.config.logo ? '企业 Logo' : '公司标准 Logo'}
                      style={{
                        display: 'block',
                        width: 'auto',
                        height: 'auto',
                        maxWidth: '100%',
                        maxHeight: '100%',
                        objectFit: 'contain',
                      }}
                    />
                  ) : null}
                </div>
                <div className="stack" style={{ gap: 'var(--space-2)' }}>
                  <Button size="sm" onClick={() => setLogoOpen(true)}>
                    更换 Logo
                  </Button>
                  <span className="field-hint">
                    {boot?.config.logo ? '当前为自定义 Logo' : '当前为内置标准 Logo'}
                  </span>
                </div>
              </div>

              <div className="field">
                <label>收款账户</label>
                <select
                  className="select"
                  value={matchedAccount?.id ?? ''}
                  onChange={(e) => {
                    const a = accounts.find((x) => x.id === e.target.value);
                    if (!a) return;
                    setDraft((d) => ({
                      ...d,
                      accountName: a.accountName,
                      accountNo: a.accountNo,
                      accountBank: a.bank,
                    }));
                    setDirty(true);
                  }}
                  aria-label="选择收款账户"
                >
                  {accounts.length === 0 ? <option value="">（还没预设账户）</option> : null}
                  {accounts.length > 0 && !matchedAccount ? (
                    <option value="">（当前信息不在预设里）</option>
                  ) : null}
                  {accounts.map((a) => (
                    <option key={a.id} value={a.id}>
                      {a.accountName} · {a.bank}
                    </option>
                  ))}
                </select>
                {draft.accountName || draft.accountNo || draft.accountBank ? (
                  <span className="field-hint mono" style={{ lineHeight: 1.5 }}>
                    {draft.accountName || '（未填账户名称）'}
                    <br />
                    {draft.accountNo || '（未填账号）'} · {draft.accountBank || '（未填开户行）'}
                  </span>
                ) : (
                  <span className="field-hint">选好预设，表格底部三行会自动填上</span>
                )}
              </div>

              <div style={{ display: 'flex', gap: 'var(--space-2)', flexWrap: 'wrap' }}>
                <Button size="sm" onClick={() => setAccountsOpen(true)}>
                  管理账户（{accounts.length}）
                </Button>
                <Button size="sm" variant="quiet" onClick={() => void startNew()}>
                  新建一张
                </Button>
              </div>
            </div>
          </div>

          <div className="card">
            <div className="card-head">
              <span className="card-title">已开单据</span>
              <span className="card-hint">{list.length} 张</span>
            </div>
            {list.length === 0 ? (
              <Empty icon="⚖" title="还没开过单" hint="左边填好内容保存，就会出现在这里" />
            ) : (
              <div className="stack" style={{ gap: 'var(--space-2)' }}>
                {list.map((p) => (
                  <div
                    key={p.id}
                    style={{
                      display: 'flex',
                      alignItems: 'center',
                      gap: 'var(--space-2)',
                      padding: 'var(--space-2) 0',
                      borderTop: '1px solid var(--separator)',
                    }}
                  >
                    <div style={{ minWidth: 0, flex: 1 }}>
                      <div
                        className="mono"
                        style={{ fontSize: 'var(--text-caption)', color: 'var(--label-secondary)' }}
                      >
                        {p.serial}
                      </div>
                      <div style={{ fontWeight: 600 }}>{p.unit}</div>
                      <div style={{ fontSize: 'var(--text-caption)', color: 'var(--label-secondary)' }}>
                        {p.occurDate} · {p.amount} 元
                      </div>
                    </div>
                    <Button
                      size="sm"
                      variant="quiet"
                      onClick={() => {
                        setDraft(toInput(p));
                        setDirty(false);
                        setSavedAt('');
                        setMessage(null);
                      }}
                    >
                      打开
                    </Button>
                    <Button
                      size="sm"
                      variant="quiet"
                      aria-label={`删除 ${p.serial}`}
                      onClick={() => setConfirmDelete(p)}
                    >
                      ✕
                    </Button>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      </div>

      {accountsOpen ? (
        <AccountsSheet
          projectId={projectId}
          accounts={accounts}
          onClose={() => setAccountsOpen(false)}
          onSave={saveAccountRow}
          onDelete={deleteAccountRow}
        />
      ) : null}

      {logoOpen ? (
        <Sheet
          title="企业 Logo"
          onClose={() => setLogoOpen(false)}
          footer={
            <>
              <Button variant="secondary" onClick={() => void resetLogo()}>
                恢复公司标准 Logo
              </Button>
              <div style={{ flex: 1 }} />
              <Button variant="primary" onClick={() => setLogoOpen(false)}>
                完成
              </Button>
            </>
          }
        >
          <div className="section-block">
            <div
              style={{
                display: 'grid',
                placeItems: 'center',
                padding: 'var(--space-4)',
                border: '1px dashed var(--separator-opaque)',
                borderRadius: 'var(--radius-md)',
                background: 'var(--bg-secondary)',
                minHeight: 140,
              }}
            >
              {logoPreview ? (
                <img
                  src={logoPreview}
                  alt="当前 Logo"
                  style={{
                    display: 'block',
                    width: '100%',
                    maxWidth: 280,
                    height: 160,
                    objectFit: 'contain',
                  }}
                />
              ) : (
                <span style={{ color: 'var(--label-secondary)' }}>还没读到 Logo</span>
              )}
            </div>
            <span className="field-hint">
              {boot?.config.logo
                ? '当前用的是你上传的 Logo。点「恢复公司标准 Logo」可以换回下面这张内置图。'
                : '当前用的是内置的公司标准 Logo，点「选择 PNG 图片」可以换成自己的。'}
            </span>
            <div style={{ display: 'flex', gap: 'var(--space-2)' }}>
              <Button onClick={() => logoRef.current?.click()}>选择 PNG 图片</Button>
              <input
                ref={logoRef}
                type="file"
                accept="image/png,image/*"
                hidden
                onChange={(e) => {
                  const f = e.target.files?.[0];
                  if (f) void pickLogo(f);
                }}
              />
            </div>
            <span className="field-hint">
              建议用透明底 PNG，长宽比接近 4:3 最贴合表格左上角的位置；换 Logo 只影响之后的导出，
              已经导出的文件不会变。
            </span>
          </div>
        </Sheet>
      ) : null}

      {confirmDelete ? (
        <Sheet
          title="删除这张处罚单"
          onClose={() => setConfirmDelete(null)}
          footer={
            <>
              <Button variant="secondary" onClick={() => setConfirmDelete(null)}>
                取消
              </Button>
              <div style={{ flex: 1 }} />
              <Button variant="danger" onClick={() => void removePenalty()}>
                删除
              </Button>
            </>
          }
        >
          <p style={{ margin: 0 }}>
            要删除 <strong>{confirmDelete.serial}</strong>（{confirmDelete.unit} ·{' '}
            {confirmDelete.amount} 元）吗？删除后不能恢复，已经导出的 Word / PDF 文件不受影响。
          </p>
        </Sheet>
      ) : null}
    </div>
  );
}

/* ============================ 收款账户管理 ============================ */

function AccountRow({
  account,
  onSave,
  onDelete,
}: {
  account: PenaltyAccount;
  onSave: (input: PenaltyAccountInput) => Promise<PenaltyAccount>;
  onDelete: (id: string) => Promise<void>;
}) {
  const [name, setName] = useState(account.accountName);
  const [no, setNo] = useState(account.accountNo);
  const [bank, setBank] = useState(account.bank);
  const [busy, setBusy] = useState(false);
  const changed = name !== account.accountName || no !== account.accountNo || bank !== account.bank;

  const save = async (makeDefault = false) => {
    setBusy(true);
    try {
      await onSave({
        id: account.id,
        projectId: account.projectId,
        accountName: name,
        accountNo: no,
        bank,
        sort: account.sort,
        makeDefault,
      });
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="card" style={{ padding: 'var(--space-3)' }}>
      <div className="section-block" style={{ gap: 'var(--space-2)' }}>
        <input
          className="input"
          placeholder="账户名称（单位全称）"
          value={name}
          onChange={(e) => setName(e.target.value)}
        />
        <input
          className="input mono"
          placeholder="账号"
          value={no}
          onChange={(e) => setNo(e.target.value)}
        />
        <input
          className="input"
          placeholder="开户行"
          value={bank}
          onChange={(e) => setBank(e.target.value)}
        />
        <div style={{ display: 'flex', gap: 'var(--space-2)', flexWrap: 'wrap' }}>
          <Button size="sm" variant="primary" disabled={busy || !changed} onClick={() => void save()}>
            保存
          </Button>
          <Button size="sm" disabled={busy} onClick={() => void save(true)}>
            设为默认
          </Button>
          <div style={{ flex: 1 }} />
          <Button
            size="sm"
            variant="quiet"
            disabled={busy}
            style={{ color: 'var(--system-red)' }}
            onClick={() => void onDelete(account.id)}
          >
            删除
          </Button>
        </div>
      </div>
    </div>
  );
}

function AccountsSheet({
  projectId,
  accounts,
  onClose,
  onSave,
  onDelete,
}: {
  projectId: string;
  accounts: PenaltyAccount[];
  onClose: () => void;
  onSave: (input: PenaltyAccountInput) => Promise<PenaltyAccount>;
  onDelete: (id: string) => Promise<void>;
}) {
  return (
    <Sheet
      title="收款账户预设"
      onClose={onClose}
      footer={
        <>
          <span className="field-hint" style={{ flex: 1 }}>
            排在最前面的就是开单时默认带出的账户，点「设为默认」可以换。
          </span>
          <Button variant="primary" onClick={onClose}>
            完成
          </Button>
        </>
      }
    >
      <div className="section-block">
        {accounts.length === 0 ? (
          <Empty icon="▤" title="还没有预设账户" hint="在下面新增一个，以后开单直接选" />
        ) : (
          accounts.map((a) => (
            <AccountRow key={a.id} account={a} onSave={onSave} onDelete={onDelete} />
          ))
        )}
        <NewAccountForm projectId={projectId} onSave={onSave} />
      </div>
    </Sheet>
  );
}

function NewAccountForm({
  projectId,
  onSave,
}: {
  projectId: string;
  onSave: (input: PenaltyAccountInput) => Promise<PenaltyAccount>;
}) {
  const [name, setName] = useState('');
  const [no, setNo] = useState('');
  const [bank, setBank] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  const add = async () => {
    if (!name.trim() && !no.trim()) {
      setError('账户名称和账号至少填一项');
      return;
    }
    setBusy(true);
    setError('');
    try {
      await onSave({
        projectId,
        accountName: name,
        accountNo: no,
        bank,
        sort: 0,
        makeDefault: false,
      });
      setName('');
      setNo('');
      setBank('');
    } catch (e) {
      setError(String(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="card" style={{ padding: 'var(--space-3)', background: 'var(--bg-secondary)' }}>
      <div className="section-block" style={{ gap: 'var(--space-2)' }}>
        <span className="section-title">新增账户</span>
        <input
          className="input"
          placeholder="账户名称（单位全称）"
          value={name}
          onChange={(e) => setName(e.target.value)}
        />
        <input
          className="input mono"
          placeholder="账号"
          value={no}
          onChange={(e) => setNo(e.target.value)}
        />
        <input
          className="input"
          placeholder="开户行"
          value={bank}
          onChange={(e) => setBank(e.target.value)}
        />
        {error ? (
          <span style={{ color: 'var(--system-red)', fontSize: 'var(--text-caption)' }}>{error}</span>
        ) : null}
        <div>
          <Button size="sm" variant="primary" disabled={busy} onClick={() => void add()}>
            {busy ? '添加中…' : '添加到预设'}
          </Button>
        </div>
      </div>
    </div>
  );
}