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

/** 罚款事由常用写法：点一下作为新的一行带入，再点一下撤掉 */
const REASON_PRESETS = [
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

/** 常用事由点一下加一行、再点一下把这行撤掉，中间不动的行原样保留 */
function toggleReasonLine(value: string, line: string): string {
  const lines = value.split('\n');
  const at = lines.findIndex((l) => l.trim() === line);
  if (at >= 0) {
    return lines
      .filter((_, i) => i !== at)
      .join('\n')
      .replace(/\n+$/, '');
  }
  const base = value.replace(/\s+$/, '');
  return base ? `${base}\n${line}` : line;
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

  /** 罚款事由用一个多行输入框，一行一条；导出时仍按行编号 */
  const reasonText = draft.reasons.join('\n');
  const setReasonText = (v: string) => {
    setDraft((d) => ({ ...d, reasons: v.split('\n') }));
    setDirty(true);
  };

  const filledReasons = draft.reasons.filter((r) => r.trim());
  const canSave = draft.unit.trim() !== '' && filledReasons.length > 0;
  /** 关窗口/切页时判断「这条能不能存」，得读此刻的值 */
  const canSaveRef = useRef(false);
  canSaveRef.current = canSave;

  /* ---------------- 保存 ---------------- */

  const save = useCallback(
    async (silent = false): Promise<Penalty | null> => {
      const snap = draftRef.current;
      if (!snap.unit.trim() || !snap.reasons.some((r) => r.trim())) {
        if (!silent) {
          setMessage({ tone: 'error', text: '填好「责任单位」和「罚款事由」就能保存了' });
        }
        return null;
      }
      if (savingRef.current) return null;
      savingRef.current = true;
      setSaving(true);
      try {
        const saved = await api.penaltySave({ ...snap, projectId, serial: snap.serial.trim() });
        setDraft(toInput(saved));
        setDirty(false);
        setSavedAt(nowTime());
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
    [projectId],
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
                    {REASON_PRESETS.map((r) => {
                      const on = reasonText.split('\n').some((l) => l.trim() === r);
                      return (
                        <button
                          key={r}
                          type="button"
                          className={`preset-chip${on ? ' is-on' : ''}`}
                          aria-pressed={on}
                          onMouseDown={(e) => e.preventDefault()}
                          onClick={() => setReasonText(toggleReasonLine(reasonText, r))}
                        >
                          {r}
                        </button>
                      );
                    })}
                  </div>
                ) : null}
                <textarea
                  className="textarea"
                  style={{ minHeight: 116 }}
                  placeholder="写清违章行为与违反的规定，一行一条"
                  value={reasonText}
                  onChange={(e) => setReasonText(e.target.value)}
                  aria-label="罚款事由"
                />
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