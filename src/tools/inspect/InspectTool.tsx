import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { api } from '@/core/api';
import type {
  Inspection,
  InspectionBootstrap,
  InspectionHazardInput,
  InspectionInput,
  InspectionKind,
  Signature,
} from '@/core/types';
import { Button, ComboCell, Empty, ExportsButton, Field, MenuSelect, PhotoBox, Sheet, SigToggle } from '@/ui';
import { sigOn, toggleSigOff } from '@/core/signature';
import { AUTOSAVE_DELAY, useFlushOnLeave } from '@/core/useFlushOnLeave';
import { syncHazardText } from './recordText';

/* 检查记录：一次检查录一遍，出三张表
   - 检查记录表 / 整改通知书 / 整改回复都按上传的原件模板回填，版式由后端保证
   - 单位、人员、部位都从基础数据取，录的时候不用手打
   - 隐患逐条列，每条配整改前/后照片；通知书固定 8 行，所以最多 8 条
   - 照片支持选文件，也支持选中照片框后 Ctrl+V 直接粘 */

const isoDate = (d: Date): string =>
  `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
const today = (): string => isoDate(new Date());
const nowTime = (): string => {
  const d = new Date();
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
};

const CHECK_TYPES = ['日常', '定期', '经常性', '专项', '季节性', '阶段性'];
const CHECK_CONTENTS = [
  '安全管理',
  '文明施工',
  '脚手架',
  '基坑、基础工程',
  '模板支架',
  '高处作业',
  '施工用电',
  '起重机械',
  '施工机具',
  '起重吊装',
  '道桥施工',
  '地下暗挖',
  '其他',
];

/** 处理意见三条常用写法，点一下填进去 */
const OPINION_PRESETS = [
  '立即停止相关作业，整改完成并书面回复后方可复工。',
  '限期整改，整改完成后报项目安全监督部复查验收。',
  '立即整改，逾期未整改按公司安全奖惩规定处理。',
];

/** 部位候选来自基础数据的部位树（bootstrap.locations）；这里只留浏览器预览时的兜底 */
const FALLBACK_LOCATIONS = ['塔吊', '施工电梯', '脚手架', '临边洞口', '基坑'];

/** 检查日期往后 n 天，返回「12月13日」这种写法 */
function plusDays(iso: string, days: number): string {
  const d = new Date(`${iso}T00:00:00`);
  if (Number.isNaN(d.getTime())) return '';
  d.setDate(d.getDate() + days);
  return `${d.getMonth() + 1}月${d.getDate()}日`;
}

/** 隐患整改情况的默认写法：检查日 + 2 天 */
function autoRectify(iso: string): string {
  const md = plusDays(iso, 2);
  return md ? `已于${md}整改完成，经复查合格` : '';
}

/** 图片统一压成 data URL（照片走 JPEG） */
async function imageToDataUrl(file: File, maxWidth: number): Promise<string> {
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
    ctx.fillStyle = '#fff';
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
    let out = canvas.toDataURL('image/jpeg', 0.85);
    if (out.length > 900_000) out = canvas.toDataURL('image/jpeg', 0.7);
    return out;
  } finally {
    URL.revokeObjectURL(url);
  }
}

const emptyHazard = (): InspectionHazardInput => ({
  location: '',
  detail: '',
  beforePhoto: '',
  afterPhoto: '',
});

/* 参加检查人员一格一人。老记录里可能是「王建国、李伟」挤在同一格里，
   读进来按顿号/逗号拆开，多选面板才对得上候选。导出时后端仍按「、」拼回去，文书不变。 */
const splitPersons = (list: string[]): string[] =>
  list
    .flatMap((s) => s.split(/[、,，;；]/))
    .map((s) => s.trim())
    .filter(Boolean);

/** 最近一条检查记录：按日期 + 编号排序取最新。新建时的文书要素默认照它带出。 */
const latestOf = (rows: Inspection[]): Inspection | undefined =>
  [...rows].sort((a, b) =>
    `${b.checkDate}${b.serial}`.localeCompare(`${a.checkDate}${a.serial}`),
  )[0];

const toInput = (i: Inspection): InspectionInput => ({
  id: i.id,
  projectId: i.projectId,
  serial: i.serial,
  checkDate: i.checkDate,
  checkTime: '',
  checkTypes: i.checkTypes,
  contents: i.contents,
  contentOther: i.contentOther,
  orgName: i.orgName,
  projectName: i.projectName,
  persons: splitPersons(i.persons),
  recordText: i.recordText,
  opinion: i.opinion,
  rectify: i.rectify,
  photos: i.photos.filter((p) => p.length > 0),
  respUnit: i.respUnit,
  issueDept: i.issueDept,
  issuer: i.issuer,
  rectifyDays: i.rectifyDays,
  finePerItem: i.finePerItem,
  verifier: i.verifier,
  rectifier: i.rectifier,
  supervisor: i.supervisor,
  manager: i.manager,
  sigOff: i.sigOff ?? '',
  hazards: i.hazards.map((h) => ({
    id: h.id,
    location: h.location,
    detail: h.detail,
    beforePhoto: h.beforePhoto,
    afterPhoto: h.afterPhoto,
  })),
});

/** 照片槽位：检查过程照片走 record，隐患照片记到第几条的哪一侧 */
type Slot = 'record' | `h${number}.${'before' | 'after'}`;

const EXPORTS: { kind: InspectionKind; label: string }[] = [
  { kind: 'record', label: '检查记录表' },
  { kind: 'notice', label: '整改通知书' },
  { kind: 'reply', label: '整改回复' },
];

/**
 * 隐患表的「隐患情况」：单行时高度与「部位」输入一致（44），两边的字才对得上；
 * 写多了按内容长高，不让文字被截。
 */
function GrowingCellArea({
  value,
  onChange,
  placeholder,
  ariaLabel,
}: {
  value: string;
  onChange: (v: string) => void;
  placeholder: string;
  ariaLabel: string;
}) {
  const ref = useRef<HTMLTextAreaElement>(null);

  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = `${Math.max(44, el.scrollHeight)}px`;
  }, [value]);

  return (
    <textarea
      ref={ref}
      className="cell-area"
      rows={1}
      placeholder={placeholder}
      value={value}
      aria-label={ariaLabel}
      onChange={(e) => onChange(e.target.value)}
    />
  );
}

/** 「保存 / 导出」下拉：保存、格式、三份文书都收在一个菜单里 */
function OutputMenu({
  format,
  onFormat,
  onSave,
  onExport,
  onShare,
  saving,
  exporting,
  sharing,
  canSave,
}: {
  format: 'word' | 'pdf';
  onFormat: (f: 'word' | 'pdf') => void;
  onSave: () => void;
  onExport: (kind: InspectionKind) => void;
  onShare: () => void;
  saving: boolean;
  exporting: string | null;
  sharing: boolean;
  canSave: boolean;
}) {
  const [open, setOpen] = useState(false);
  const boxRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      if (!boxRef.current?.contains(e.target as Node)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpen(false);
    };
    window.addEventListener('mousedown', onDown);
    window.addEventListener('click', onDown);
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('mousedown', onDown);
      window.removeEventListener('click', onDown);
      window.removeEventListener('keydown', onKey);
    };
  }, [open]);

  return (
    <div className="menu-select" ref={boxRef}>
      <button
        type="button"
        className={`btn btn-primary output-trigger${open ? ' is-open' : ''}`}
        aria-haspopup="menu"
        aria-expanded={open}
        onClick={() => setOpen((v) => !v)}
      >
        保存 / 导出
        <span className="menu-caret" aria-hidden="true">
          ⌄
        </span>
      </button>
      {open ? (
        <div className="menu-panel output-panel" role="menu" aria-label="保存与导出">
          <div className="output-formats" role="group" aria-label="导出格式">
            {(['word', 'pdf'] as const).map((f) => (
              <button
                key={f}
                type="button"
                className={`preset-chip${format === f ? ' is-on' : ''}`}
                aria-pressed={format === f}
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => onFormat(f)}
              >
                {f === 'word' ? 'Word' : 'PDF'}
              </button>
            ))}
          </div>
          <div className="menu-sep" />
          <button
            type="button"
            role="menuitem"
            className="menu-option"
            disabled={saving || !canSave}
            onClick={() => {
              setOpen(false);
              onSave();
            }}
          >
            <span className="menu-option-text">保存记录</span>
            <span className="menu-option-meta">{saving ? '保存中…' : 'Ctrl+S'}</span>
          </button>
          <div className="menu-sep" />
          {EXPORTS.map((x) => (
            <button
              key={x.kind}
              type="button"
              role="menuitem"
              className="menu-option"
              disabled={exporting !== null}
              onClick={() => {
                setOpen(false);
                onExport(x.kind);
              }}
            >
              <span className="menu-option-text">{x.label}</span>
              <span className="menu-option-meta">
                {exporting === `${x.kind}-${format}`
                  ? '生成中…'
                  : format === 'word'
                    ? 'Word'
                    : 'PDF'}
              </span>
            </button>
          ))}
          <div className="menu-sep" />
          <button
            type="button"
            role="menuitem"
            className="menu-option"
            disabled={sharing || exporting !== null}
            onClick={() => {
              setOpen(false);
              onShare();
            }}
          >
            <span className="menu-option-text">导出记录文件</span>
            <span className="menu-option-meta">{sharing ? '打包中…' : '发同事'}</span>
          </button>
        </div>
      ) : null}
    </div>
  );
}

export default function InspectTool({ projectId }: { projectId: string }) {
  const [boot, setBoot] = useState<InspectionBootstrap | null>(null);
  const [sigs, setSigs] = useState<Signature[]>([]);
  // 谁存了电子签名：导出时这几位的签字位会直接贴图，这里给个提示
  const signedNames = useMemo(
    () => new Set(sigs.filter((s) => s.image.trim()).map((s) => s.name.trim())),
    [sigs],
  );
  const [list, setList] = useState<Inspection[]>([]);
  const [draft, setDraft] = useState<InspectionInput>({
    projectId,
    serial: '',
    checkDate: today(),
    checkTime: '',
    checkTypes: ['日常'],
    contents: [],
    contentOther: '',
    orgName: '',
    projectName: '',
    persons: [],
    recordText: '',
    opinion: '',
    rectify: autoRectify(today()),
    photos: [],
    respUnit: '',
    issueDept: '安全监督管理部',
    issuer: '',
    rectifyDays: 2,
    finePerItem: 500,
    verifier: '',
    rectifier: '',
    supervisor: '',
    manager: '',
    // 新记录：四个签字位默认只打名字，点 ✍ 才贴电子签名（验证人不参与）
    sigOff: 'issuer,rectifier,supervisor,manager',
    hazards: [emptyHazard()],
  });
  const [dirty, setDirty] = useState(false);
  const [saving, setSaving] = useState(false);
  const [savedAt, setSavedAt] = useState('');
  const [exporting, setExporting] = useState<string | null>(null);
  // 交换文件：导出打包中 / 导入读取中
  const [sharing, setSharing] = useState(false);
  const [importing, setImporting] = useState(false);
  const [format, setFormat] = useState<'word' | 'pdf'>('word');
  const [message, setMessage] = useState<{
    tone: 'ok' | 'error';
    text: string;
  } | null>(null);
  const [slot, setSlot] = useState<Slot>('record');
  /** 检查过程照片有两个槽位，记住当前选中的是哪一个（粘贴/上传落到它上面） */
  const [photoSlot, setPhotoSlot] = useState(0);
  const [opinionOpen, setOpinionOpen] = useState(false);
  // 右栏「文书要素」可以收起，腾出地方看「已录检查」；默认展开
  const [essOpen, setEssOpen] = useState(true);
  /** 已录检查按月折叠：记「这个月是开还是关」，没记过的默认按位置决定（只展开最新那个月） */
  const [monthOpen, setMonthOpen] = useState<Record<string, boolean>>({});
  const [confirmDelete, setConfirmDelete] = useState<Inspection | null>(null);
  const fileRef = useRef<HTMLInputElement | null>(null);
  /** 选「.urbsafe.json」交换文件用的隐藏 input */
  const importRef = useRef<HTMLInputElement | null>(null);
  /** 上一次自动填的整改情况，用来判断用户有没有自己改过 */
  const autoRectifyRef = useRef('');

  const draftRef = useRef(draft);
  draftRef.current = draft;
  /** 关窗口/切页时判断「这条能不能存」，得读此刻的值，不能靠闭包 */
  const canSaveRef = useRef(false);
  const savingRef = useRef(false);
  const slotRef = useRef(slot);
  slotRef.current = slot;
  const photoSlotRef = useRef(photoSlot);
  photoSlotRef.current = photoSlot;
  /** 系统选图框这次要落到哪一格（undefined = 追加到末尾） */
  const pickAtRef = useRef<number | undefined>(undefined);

  const applyBoot = useCallback(
    (b: InspectionBootstrap, keepDraft = false) => {
      setBoot(b);
      setList(b.inspections);
      if (keepDraft) return;
      setDraft((d) => {
        if (d.id) return d;
        const base: InspectionInput = {
          ...d,
          projectId,
          serial: b.nextSerial,
          orgName: b.orgName,
          projectName: b.projectName,
          persons: d.persons.length > 0 ? d.persons : b.inspector ? [b.inspector] : [],
          respUnit: b.orgOptions[0] ?? '',
          issueDept: b.issueDept,
          issuer: d.issuer || b.inspector,
          verifier: d.verifier || b.inspector,
          supervisor: d.supervisor || b.inspector,
          manager: d.manager || b.manager,
        };
        // 还没开过新记录时：文书要素默认照最近一条带出，日期/编号换新的，隐患与照片清空
        const last = latestOf(b.inspections);
        if (!last) return base;
        return {
          ...toInput(last),
          id: undefined,
          projectId,
          serial: b.nextSerial,
          checkDate: base.checkDate,
          checkTime: '',
          recordText: '',
          photos: [],
          rectify: autoRectify(base.checkDate),
          hazards: [emptyHazard()],
        };
      });
    },
    [projectId],
  );

  useEffect(() => {
    let alive = true;
    api
      .inspectBootstrap(today())
      .then((b) => {
        if (!alive) return;
        // 默认值统一由 applyBoot 定（含「照最近一条带出文书要素」）；
        // 这里不要再 setDraft 覆盖签发人 / 验证人 / 督办人，否则刚继承来的人会被换掉
        applyBoot(b);
      })
      .catch((e) => alive && setMessage({ tone: 'error', text: String(e) }));
    return () => {
      alive = false;
    };
  }, [applyBoot]);

  useEffect(() => {
    let alive = true;
    api
      .signatureList()
      .then((s) => alive && setSigs(s))
      .catch(() => {});
    return () => {
      alive = false;
    };
  }, [projectId]);

  const patch = <K extends keyof InspectionInput>(key: K, value: InspectionInput[K]) => {
    setDraft((d) => ({ ...d, [key]: value }));
    setDirty(true);
  };

  /** 已录检查按月分组（列表已按日期倒序，所以最新那个月排在最前） */
  const monthGroups = useMemo(() => {
    const groups: { key: string; label: string; items: Inspection[] }[] = [];
    const at = new Map<string, number>();
    list.forEach((p) => {
      const m = /^(\d{4})-(\d{2})/.exec(p.checkDate || '');
      const key = m ? `${m[1]}-${m[2]}` : 'none';
      const label = m ? `${Number(m[1])} 年 ${Number(m[2])} 月` : '日期未填';
      let i = at.get(key);
      if (i === undefined) {
        i = groups.length;
        at.set(key, i);
        groups.push({ key, label, items: [] });
      }
      groups[i].items.push(p);
    });
    return groups;
  }, [list]);

  /** 签字位：有签名图的人可点 ✍ 切换「贴签名 / 只打名字」；验证人不是签字贴图位，用普通字段 */
  const signField = (
    label: string,
    key: 'issuer' | 'rectifier' | 'verifier' | 'supervisor' | 'manager',
    span2 = false,
  ) => {
    const name = draft[key].trim();
    const toggle = key !== 'verifier' && signedNames.has(name);
    return (
      <Field
        label={label}
        span2={span2}
        addon={
          toggle ? (
            <SigToggle
              name={name}
              on={sigOn(draft.sigOff, key)}
              onToggle={() => patch('sigOff', toggleSigOff(draft.sigOff, key))}
            />
          ) : undefined
        }
      >
        <input
          className="input"
          value={draft[key]}
          onChange={(e) => patch(key, e.target.value)}
        />
      </Field>
    );
  };

  /** 部位候选：基础数据的部位树 + 本记录里已经手写过的部位，永远可以自己敲 */
  const locationOptions = useMemo(() => {
    const set = new Set<string>();
    (boot?.locations ?? []).forEach((l) => l.trim() && set.add(l.trim()));
    draft.hazards.forEach((h) => h.location.trim() && set.add(h.location.trim()));
    if (set.size === 0) FALLBACK_LOCATIONS.forEach((l) => set.add(l));
    return [...set];
  }, [boot, draft.hazards]);

  /* 编号跟着检查日期走：新记录改日期就按新日期重取一个号；
     已经存过的记录保持原编号，避免改日期把历史编号洗掉 */
  const serialDateRef = useRef('');
  useEffect(() => {
    if (draft.id || !draft.checkDate.trim()) return;
    if (serialDateRef.current === draft.checkDate) return;
    serialDateRef.current = draft.checkDate;
    let alive = true;
    api
      .inspectNextSerial(draft.checkDate)
      .then((serial) => {
        if (!alive || !serial) return;
        setDraft((d) => (d.id || serialDateRef.current !== draft.checkDate ? d : { ...d, serial }));
      })
      .catch(() => undefined);
    return () => {
      alive = false;
    };
  }, [draft.checkDate, draft.id]);

  /* 隐患整改情况：没自己改过就跟着检查日期走（检查日 + 2 天） */
  useEffect(() => {
    const next = autoRectify(draft.checkDate);
    if (!next) return;
    const cur = draft.rectify.trim();
    if (cur !== '' && cur !== autoRectifyRef.current.trim()) return;
    autoRectifyRef.current = next;
    if (cur === next) return;
    setDraft((d) => ({ ...d, rectify: next }));
    setDirty(true);
  }, [draft.checkDate, draft.rectify]);

  /** 处理意见：点预设填入；已有内容就接在后面，不覆盖手写的东西 */
  const applyOpinion = (text: string) => {
    setDraft((d) => {
      const cur = d.opinion.trim();
      if (cur === '') return { ...d, opinion: text };
      if (cur.includes(text)) return d;
      return { ...d, opinion: `${d.opinion.replace(/\s+$/, '')}\n${text}` };
    });
    setDirty(true);
  };

  const patchHazard = (index: number, patchValue: Partial<InspectionHazardInput>) => {
    setDraft((d) => {
      const hazards = d.hazards.slice();
      hazards[index] = { ...hazards[index], ...patchValue };
      const next = { ...d, hazards };
      // 部位或隐患情况改了，就把「检查记录」里对应的那几行一起换掉
      if (patchValue.detail !== undefined || patchValue.location !== undefined) {
        next.recordText = syncHazardText(d.recordText, d.hazards, hazards);
      }
      return next;
    });
    setDirty(true);
  };

  const addHazard = () => {
    setDraft((d) => {
      const hazards = d.hazards.slice();
      hazards.push(emptyHazard());
      return {
        ...d,
        hazards,
        recordText: syncHazardText(d.recordText, d.hazards, hazards),
      };
    });
    setDirty(true);
  };

  const removeHazard = (index: number) => {
    setDraft((d) => {
      const hazards = d.hazards.filter((_, i) => i !== index);
      const next = hazards.length > 0 ? hazards : [emptyHazard()];
      return {
        ...d,
        hazards: next,
        recordText: syncHazardText(d.recordText, d.hazards, next),
      };
    });
    setDirty(true);
  };

  const canSave = draft.checkDate.trim() !== '' && draft.checkTypes.length > 0;
  canSaveRef.current = canSave;

  /* ---------------- 保存 ---------------- */

  const save = useCallback(
    async (silent = false): Promise<Inspection | null> => {
      const snap = draftRef.current;
      if (!snap.checkDate.trim() || snap.checkTypes.length === 0) {
        if (!silent) setMessage({ tone: 'error', text: '填上检查日期、选一项检查类型就能保存' });
        return null;
      }
      if (savingRef.current) return null;
      savingRef.current = true;
      setSaving(true);
      try {
        const saved = await api.inspectSave({ ...snap, projectId, serial: snap.serial.trim() });
        const next = toInput(saved);
        // 后端会把全空的隐患条丢掉：把界面上还没填的空行还回去，
        // 否则刚点「加一条」的行会在 1 秒后自动保存时凭空消失
        const blanks = snap.hazards.filter(
          (h) => !h.location.trim() && !h.detail.trim() && !h.beforePhoto && !h.afterPhoto,
        ).length;
        for (let i = 0; i < blanks; i += 1) {
          next.hazards.push(emptyHazard());
        }
        if (next.hazards.length === 0) next.hazards = [emptyHazard()];
        setDraft(next);
        setDirty(false);
        setSavedAt(nowTime());
        setList((prev) => {
          const rest = prev.filter((p) => p.id !== saved.id);
          return [saved, ...rest].sort((a, b) =>
            `${b.checkDate}${b.serial}`.localeCompare(`${a.checkDate}${a.serial}`),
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

  const doExport = async (kind: InspectionKind) => {
    setMessage(null);
    const saved = await save(true);
    const id = saved?.id ?? draftRef.current.id;
    if (!id) {
      setMessage({ tone: 'error', text: '先填好内容并保存，才能导出' });
      return;
    }
    const key = `${kind}-${format}`;
    setExporting(key);
    try {
      const path = await api.inspectExport(id, kind, format);
      // 导出要有回执：成品落在「导出文件夹」里，光转圈不出声，用户会以为没导出来
      const name = path.split(/[\\/]/).pop() ?? path;
      setMessage({
        tone: 'ok',
        text: `已导出「${name}」到「导出文件夹」的「检查记录」里`,
      });
    } catch (e) {
      setMessage({ tone: 'error', text: String(e) });
    } finally {
      setExporting(null);
    }
  };

  /* ---------------- 交换文件：导出给同事 / 导入同事的记录 ---------------- */

  /** 把当前这条打包成一个 .urbsafe.json（照片一起装进去），落在「导出文件夹\共享」里 */
  const doShareOut = async () => {
    setMessage(null);
    const saved = await save(true);
    const id = saved?.id ?? draftRef.current.id;
    if (!id) {
      setMessage({ tone: 'error', text: '先填好内容并保存，才能导出记录文件' });
      return;
    }
    if (sharing) return;
    setSharing(true);
    try {
      const path = await api.inspectShareOut(id);
      const name = path.split(/[\\/]/).pop() ?? path;
      setMessage({
        tone: 'ok',
        text: `已导出「${name}」，在「导出文件夹」的「共享」里，发给同事即可`,
      });
    } catch (e) {
      setMessage({ tone: 'error', text: String(e) });
    } finally {
      setSharing(false);
    }
  };

  /** 导入同事发来的记录文件：存成当前工程的一条新记录并直接打开 */
  const doShareIn = async (file: File) => {
    setMessage(null);
    setImporting(true);
    try {
      const text = await file.text();
      const item = await api.inspectShareIn(text);
      const b = await api.inspectBootstrap(today());
      setBoot(b);
      setList(b.inspections);
      setDraft(toInput(item));
      setDirty(false);
      setSavedAt(nowTime());
      setSlot('record');
      setMessage({
        tone: 'ok',
        text: `已导入 ${item.serial}（${item.hazards.length} 条隐患），编号按本机日期重新给过；改完自动保存`,
      });
    } catch (e) {
      setMessage({ tone: 'error', text: String(e) });
    } finally {
      setImporting(false);
    }
  };

  /* ---------------- 新建 / 打开 / 删除 ---------------- */

  const startNew = async () => {
    try {
      const day = today();
      const b = await api.inspectBootstrap(day);
      setBoot(b);
      setList(b.inspections);
      const base: InspectionInput = {
        projectId,
        serial: b.nextSerial,
        checkDate: day,
        checkTime: '',
        checkTypes: ['日常'],
        contents: [],
        contentOther: '',
        orgName: b.orgName,
        projectName: b.projectName,
        persons: b.inspector ? [b.inspector] : [],
        recordText: '',
        opinion: '',
        rectify: autoRectify(day),
        photos: [],
        respUnit: b.orgOptions[0] ?? '',
        issueDept: b.issueDept,
        issuer: b.inspector,
        rectifyDays: 2,
        finePerItem: 500,
        verifier: b.inspector,
        rectifier: '',
        supervisor: b.inspector,
        manager: b.manager,
        sigOff: 'issuer,rectifier,supervisor,manager',
        hazards: [emptyHazard()],
      };
      // 文书要素默认照最近一条带出（例行检查内容基本一样），只换日期/编号并清空隐患、照片
      const last = latestOf(b.inspections);
      setDraft(
        last
          ? {
              ...toInput(last),
              id: undefined,
              projectId,
              serial: b.nextSerial,
              checkDate: day,
              checkTime: '',
              recordText: '',
              photos: [],
              rectify: autoRectify(day),
              hazards: [emptyHazard()],
            }
          : base,
      );
      setDirty(false);
      setSavedAt('');
      setMessage(
        last
          ? { tone: 'ok', text: `已照 ${last.serial} 带出文书要素，隐患请按本次检查重填` }
          : null,
      );
      setSlot('record');
    } catch (e) {
      setMessage({ tone: 'error', text: String(e) });
    }
  };

  /** 复制上一条：文书要素照搬（检查类型、内容、签发部门、人员、期限与罚款），
      日期换成今天、隐患清空重填——例行检查每周内容差不多，省掉重敲一遍。 */
  const copyLast = async () => {
    const last = latestOf(list);
    if (!last) {
      setMessage({ tone: 'error', text: '还没有可复制的记录，先完整保存一条' });
      return;
    }
    const src = toInput(last);
    const day = today();
    const serial = await api.inspectNextSerial(day).catch(() => boot?.nextSerial ?? '');
    serialDateRef.current = day;
    setDraft({
      ...src,
      id: undefined,
      serial,
      checkDate: day,
      checkTime: '',
      recordText: '',
      photos: [],
      rectify: autoRectify(day),
      hazards: [emptyHazard()],
    });
    setDirty(true);
    setSavedAt('');
    setMessage({ tone: 'ok', text: `已照 ${last.serial} 带出文书要素，隐患请按本次检查重填` });
  };

  const removeInspection = async () => {
    if (!confirmDelete) return;
    try {
      await api.inspectDelete(confirmDelete.id);
      setList((prev) => prev.filter((p) => p.id !== confirmDelete.id));
      if (draft.id === confirmDelete.id) void startNew();
      setMessage({ tone: 'ok', text: `已删除 ${confirmDelete.serial}` });
    } catch (e) {
      setMessage({ tone: 'error', text: String(e) });
    } finally {
      setConfirmDelete(null);
    }
  };

  /* ---------------- 照片 ---------------- */

  /** 把一张（或多张）图片放进指定照片框；不指定就用当前选中的那个 */
  const placePhotos = useCallback(async (files: File[], target: Slot = slotRef.current, at?: number) => {
    try {
      if (target === 'record') {
        if (files.length === 0) return;
        // 一次可以放多张，按选择顺序全部收下
        const urls: string[] = [];
        for (const f of files) urls.push(await imageToDataUrl(f, 1600));
        const cur = draftRef.current.photos;
        const wanted = at ?? cur.length;
        const next = [...cur];
        let landed = wanted;
        if (wanted < cur.length) {
          // 点的是已有的某一格：替换它，多出来的顺延到后面
          next[wanted] = urls[0];
          for (const u of urls.slice(1)) next.push(u);
        } else {
          for (const u of urls) next.push(u);
          // 加完停在末尾的「添加照片」格，下一次粘贴/上传继续往后加
          landed = next.length;
        }
        setDraft((d) => ({ ...d, photos: next }));
        setPhotoSlot(landed);
        photoSlotRef.current = landed;
        setDirty(true);
        return;
      }
      const [, idxText, side] = target.match(/^h(\d+)\.(before|after)$/) ?? [];
      const index = Number(idxText);
      const url = await imageToDataUrl(files[0], 1400);
      patchHazard(index, side === 'before' ? { beforePhoto: url } : { afterPhoto: url });
    } catch (e) {
      setMessage({ tone: 'error', text: String(e) });
    } finally {
      if (fileRef.current) fileRef.current.value = '';
    }
  }, []);

  /** Ctrl+V 直接粘：粘到当前选中的照片框 */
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
      // 选中的是已有照片就替换它；选中的是末尾「添加照片」就往后追加
      const at =
        slotRef.current === 'record' && photoSlotRef.current < draftRef.current.photos.length
          ? photoSlotRef.current
          : undefined;
      void placePhotos(files, slotRef.current, at);
    };
    window.addEventListener('paste', onPaste);
    return () => window.removeEventListener('paste', onPaste);
  }, [placePhotos]);

  /** 打开系统选图框；at 是这次要落到第几格（不给就往后追加） */
  const openPicker = (target: Slot, at?: number) => {
    pickAtRef.current = at;
    setSlot(target);
    slotRef.current = target;
    fileRef.current?.click();
  };

  /** 只选中照片框，不弹任何对话框——选中后按 Ctrl+V 就能贴 */
  const selectSlot = (target: Slot) => {
    setSlot(target);
    slotRef.current = target;
  };

  /** 「＋ 粘贴」：直接读剪贴板里的图片；读不到就让用户退回 Ctrl+V */
  const pasteFromClipboard = async (target: Slot, at?: number) => {
    if (at !== undefined) {
      setPhotoSlot(at);
      photoSlotRef.current = at;
    }
    selectSlot(target);
    try {
      const items = await navigator.clipboard.read();
      for (const item of items) {
        const type = item.types.find((t) => t.startsWith('image/'));
        if (!type) continue;
        const blob = await item.getType(type);
        const ext = type.split('/')[1] || 'png';
        const file = new File([blob], `clipboard.${ext}`, { type });
        await placePhotos([file], target, at);
        return;
      }
      setMessage({ tone: 'error', text: '剪贴板里没有图片，先截个图再点「＋ 粘贴」' });
    } catch {
      setMessage({ tone: 'error', text: '系统没允许直接读剪贴板，点一下图片框再按 Ctrl+V' });
    }
  };

  const personOptions = boot?.personOptions ?? [];
  const orgOptions = boot?.orgOptions ?? [];
  /** 工程名称下拉候选：当前工程 + 历史记录里出现过的工程 */
  const projectOptions = useMemo(() => {
    const set = new Set<string>();
    if (boot?.projectName) set.add(boot.projectName);
    for (const p of list) if (p.projectName) set.add(p.projectName);
    if (draft.projectName) set.add(draft.projectName);
    return Array.from(set);
  }, [boot?.projectName, list, draft.projectName]);
  const respUnitOptions = useMemo(() => {
    const set = new Set([...orgOptions, draft.orgName, draft.respUnit].filter(Boolean));
    return Array.from(set);
  }, [orgOptions, draft.orgName, draft.respUnit]);

  return (
    <div className="canvas-inner">
      <div className="filters">
        <span style={{ fontSize: 'var(--text-footnote)', color: 'var(--label-secondary)' }}>编号</span>
        <input
          className="input mono"
          style={{ width: 196 }}
          value={draft.serial}
          onChange={(e) => patch('serial', e.target.value)}
          aria-label="检查编号"
        />
        <input
          className="input"
          type="date"
          style={{ width: 146 }}
          value={draft.checkDate}
          onChange={(e) => patch('checkDate', e.target.value || today())}
          aria-label="检查日期"
        />
        <ExportsButton onClick={openExports} />
        <Button
          variant="quiet"
          size="sm"
          onClick={() => void copyLast()}
          title="照最近一条检查记录带出文书要素（日期与新编号换掉，隐患清空）"
        >
          复制上一条
        </Button>
        <Button
          variant="quiet"
          size="sm"
          disabled={importing}
          onClick={() => importRef.current?.click()}
          title="选择同事发来的「.urbsafe.json」记录文件，导入后可直接修改"
        >
          {importing ? '导入中…' : '导入记录'}
        </Button>
        <div style={{ flex: 1 }} />
        <span className="save-state" title="输入停顿 0.6 秒自动保存，也可以按 Ctrl+S">
          {saving
            ? '正在保存…'
            : dirty
              ? canSave
                ? '待保存…'
                : '选检查类型后自动保存'
              : savedAt
                ? `已保存 ${savedAt}`
                : '自动保存已开启'}
        </span>
        <OutputMenu
          format={format}
          onFormat={setFormat}
          onSave={() => void save()}
          onExport={(kind) => void doExport(kind)}
          onShare={() => void doShareOut()}
          saving={saving}
          exporting={exporting}
          sharing={sharing}
          canSave={canSave}
        />
      </div>

      <input
        ref={importRef}
        type="file"
        accept=".json,application/json"
        hidden
        onChange={(e) => {
          const f = e.target.files?.[0];
          if (f) void doShareIn(f);
          e.target.value = ''; // 同一个文件能再导一次
        }}
      />

      {message ? (
        <div className={`notice${message.tone === 'error' ? ' notice--error' : ''}`}>
          <span>{message.text}</span>
        </div>
      ) : null}

      <input
        ref={fileRef}
        type="file"
        accept="image/*"
        multiple
        hidden
        onChange={(e) => {
          const files = Array.from(e.target.files ?? []);
          const at = pickAtRef.current;
          pickAtRef.current = undefined;
          if (files.length > 0) void placePhotos(files, slot, at);
        }}
      />

      <div className="log-split log-split--inspect">
        <div className="stack">
          <div className="stack-top">
            <div className="card">
              <div className="card-head">
                <span className="card-title">一、检查记录与意见</span>
              </div>
              <div className="section-block">
                <Field label="检查记录">
                  {/* 隐患情况会自动落到这里，用户还能在后面接着写整改要求、复查情况 */}
                  <textarea
                    className="textarea"
                    style={{ minHeight: 92 }}
                    placeholder={'外架立杆缺失，未按方案搭设\n配电箱未上锁，缺少漏电保护'}
                    value={draft.recordText}
                    onChange={(e) => patch('recordText', e.target.value)}
                    aria-label="检查记录"
                  />
                </Field>
                <Field label="处理意见">
                  {/* 和安全日志同一个机制：平时只显示输入框，点进去才展开三条预设，离开自动收起 */}
                  <div
                    className="chip-field"
                    onFocus={() => setOpinionOpen(true)}
                    onBlur={(e) => {
                      if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setOpinionOpen(false);
                    }}
                  >
                    {opinionOpen ? (
                      <div className="opinion-presets">
                        {OPINION_PRESETS.map((t, i) => (
                          <button
                            key={t}
                            type="button"
                            className={`opinion-preset${draft.opinion.includes(t) ? ' is-on' : ''}`}
                            aria-pressed={draft.opinion.includes(t)}
                            title={t}
                            onMouseDown={(e) => e.preventDefault()}
                            onClick={() => applyOpinion(t)}
                          >
                            <span className="opinion-preset-no">{i + 1}</span>
                            <span className="opinion-preset-text">{t}</span>
                          </button>
                        ))}
                      </div>
                    ) : null}
                    <textarea
                      className="textarea textarea--slim"
                      style={{ minHeight: 48 }}
                      placeholder="例：立即停止作业，2 日内整改完成并回复"
                      value={draft.opinion}
                      onChange={(e) => patch('opinion', e.target.value)}
                      aria-label="处理意见"
                    />
                  </div>
                </Field>
                <Field label="隐患整改情况">
                  <textarea
                    className="textarea textarea--slim"
                    style={{ minHeight: 48 }}
                    placeholder="例：已于 12 月 13 日整改完成，经复查合格"
                    value={draft.rectify}
                    onChange={(e) => patch('rectify', e.target.value)}
                    aria-label="隐患整改情况"
                  />
                </Field>
              </div>
            </div>

            <div className="card card-photos">
              <div className="card-head">
                <span className="card-title">二、检查过程照片</span>
                <span className="card-hint">
                  {draft.photos.length > 0 ? `${draft.photos.length} 张` : '可多张'}
                </span>
              </div>
              <div className="section-block">
                <div className="photo-col">
                  {/* 照片竖向排列，张数不限；末尾常留一格「添加照片」 */}
                  {draft.photos.map((p, i) => (
                    <PhotoBox
                      key={i}
                      value={p}
                      active={slot === 'record' && photoSlot === i}
                      label={`检查照片 ${i + 1}`}
                      width={180}
                      height={120}
                      onSelect={() => {
                        setPhotoSlot(i);
                        photoSlotRef.current = i;
                        selectSlot('record');
                      }}
                      onPick={() => {
                        setPhotoSlot(i);
                        photoSlotRef.current = i;
                        openPicker('record', i);
                      }}
                      onPaste={() => {
                        setPhotoSlot(i);
                        photoSlotRef.current = i;
                        void pasteFromClipboard('record', i);
                      }}
                      onDropFiles={(files) => void placePhotos(files, 'record', i)}
                      onClear={() => {
                        setDraft((d) => ({ ...d, photos: d.photos.filter((_, k) => k !== i) }));
                        setPhotoSlot((s) => (s >= i && s > 0 ? s - 1 : s));
                        photoSlotRef.current = Math.max(0, photoSlotRef.current - 1);
                        setDirty(true);
                      }}
                    />
                  ))}
                  <PhotoBox
                    key="add"
                    value=""
                    active={slot === 'record' && photoSlot === draft.photos.length}
                    label="添加照片"
                    width={180}
                    height={120}
                    onSelect={() => {
                      setPhotoSlot(draft.photos.length);
                      photoSlotRef.current = draft.photos.length;
                      selectSlot('record');
                    }}
                    onPick={() => {
                      setPhotoSlot(draft.photos.length);
                      photoSlotRef.current = draft.photos.length;
                      openPicker('record');
                    }}
                    onPaste={() => {
                      setPhotoSlot(draft.photos.length);
                      photoSlotRef.current = draft.photos.length;
                      void pasteFromClipboard('record', draft.photos.length);
                    }}
                    onDropFiles={(files) => void placePhotos(files, 'record', draft.photos.length)}
                    onClear={() => undefined}
                  />
                </div>
              </div>
            </div>
          </div>

          <div className="card">
            <div className="card-head">
              <span className="card-title">三、隐患与整改照片</span>
              <span className="card-hint">
                {draft.hazards.length} 条
              </span>
            </div>
            <div className="section-block">
              <div className="hazard-table-wrap">
                <table className="hazard-table">
                  <colgroup>
                    <col style={{ width: '6%' }} />
                    <col style={{ width: '19%' }} />
                    <col style={{ width: '27%' }} />
                    <col style={{ width: '21%' }} />
                    <col style={{ width: '21%' }} />
                    <col style={{ width: '6%' }} />
                  </colgroup>
                  <thead>
                    <tr>
                      <th scope="col" className="is-center">
                        序号
                      </th>
                      <th scope="col">部位</th>
                      <th scope="col">隐患情况</th>
                      <th scope="col">整改前照片</th>
                      <th scope="col">整改后照片</th>
                      <th scope="col" aria-label="操作" />
                    </tr>
                  </thead>
                  <tbody>
                    {draft.hazards.map((h, i) => {
                      const beforeOn = slot === `h${i}.before`;
                      const afterOn = slot === `h${i}.after`;
                      return (
                        <tr key={i}>
                          <td className="cell-no">{i + 1}</td>
                          <td>
                            <ComboCell
                              value={h.location}
                              options={locationOptions}
                              onChange={(v) => patchHazard(i, { location: v })}
                              ariaLabel={`第 ${i + 1} 条隐患的部位`}
                            />
                          </td>
                          <td>
                            <GrowingCellArea
                              value={h.detail}
                              onChange={(v) => patchHazard(i, { detail: v })}
                              placeholder="点击填写隐患情况"
                              ariaLabel={`第 ${i + 1} 条隐患的情况`}
                            />
                          </td>
                          <td className="cell-photo">
                            <PhotoBox
                              value={h.beforePhoto}
                              active={beforeOn}
                              label={`第 ${i + 1} 条整改前照片`}
                              width={160}
                              height={120}
                              fluid
                              plain
                              onSelect={() => selectSlot(`h${i}.before`)}
                              onPick={() => openPicker(`h${i}.before`)}
                              onPaste={() => void pasteFromClipboard(`h${i}.before`)}
                              onDropFiles={(files) => void placePhotos(files, `h${i}.before`)}
                              onClear={() => patchHazard(i, { beforePhoto: '' })}
                            />
                          </td>
                          <td className="cell-photo">
                            <PhotoBox
                              value={h.afterPhoto}
                              active={afterOn}
                              label={`第 ${i + 1} 条整改后照片`}
                              width={160}
                              height={120}
                              fluid
                              plain
                              onSelect={() => selectSlot(`h${i}.after`)}
                              onPick={() => openPicker(`h${i}.after`)}
                              onPaste={() => void pasteFromClipboard(`h${i}.after`)}
                              onDropFiles={(files) => void placePhotos(files, `h${i}.after`)}
                              onClear={() => patchHazard(i, { afterPhoto: '' })}
                            />
                          </td>
                          <td className="cell-op">
                            <button
                              type="button"
                              className="cell-del"
                              aria-label={`删除第 ${i + 1} 条隐患`}
                              title="删除这一条"
                              onClick={() => removeHazard(i)}
                            >
                              ✕
                            </button>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>

              <div className="hazard-actions">
                <Button size="sm" variant="secondary" onClick={() => addHazard()}>
                  ＋ 加一条隐患
                </Button>
                {slot.startsWith('h') ? (
                  <span className="hazard-paste">
                    粘贴目标：{slot.endsWith('before') ? '整改前' : '整改后'}
                  </span>
                ) : null}
              </div>
            </div>
          </div>
        </div>

        {/* 右栏：文书要素 + 已录检查 */}
        <div className="log-side">
          <div className="card">
            <div className="card-head">
              <span className="card-title">文书要素</span>
              {essOpen ? null : <span className="card-hint">已收起</span>}
              <div style={{ flex: 1 }} />
              <button
                type="button"
                className="card-fold"
                aria-expanded={essOpen}
                aria-label={essOpen ? '收起文书要素' : '展开文书要素'}
                title={essOpen ? '收起文书要素' : '展开文书要素'}
                onClick={() => setEssOpen((v) => !v)}
              >
                <svg width="13" height="13" viewBox="0 0 24 24" aria-hidden="true">
                  <path
                    d="M6 9l6 6 6-6"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="2.2"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                  />
                </svg>
              </button>
            </div>
            {essOpen ? (
            <div className="section-block">
              <div className="form-grid">
                <Field label="受检单位" span2>
                  <MenuSelect
                    ariaLabel="受检单位"
                    placeholder="选择参建单位"
                    options={respUnitOptions}
                    value={draft.respUnit ? [draft.respUnit] : []}
                    onChange={(v) => patch('respUnit', v[0] ?? '')}
                  />
                </Field>
                <Field label="工程名称" span2>
                  <MenuSelect
                    ariaLabel="工程名称"
                    placeholder="选择工程名称"
                    options={projectOptions}
                    value={draft.projectName ? [draft.projectName] : []}
                    onChange={(v) => patch('projectName', v[0] ?? '')}
                  />
                </Field>
                <Field label="检查类型">
                  <MenuSelect
                    multiple
                    ariaLabel="检查类型"
                    placeholder="选择类型"
                    options={CHECK_TYPES}
                    value={draft.checkTypes}
                    onChange={(v) => patch('checkTypes', v)}
                  />
                </Field>
                <Field label="检查内容">
                  <MenuSelect
                    multiple
                    ariaLabel="检查内容"
                    placeholder="选择内容"
                    options={CHECK_CONTENTS}
                    value={draft.contents}
                    onChange={(v) => patch('contents', v)}
                  />
                </Field>
                {draft.contents.includes('其他') ? (
                  <Field label="其他检查内容" span2>
                    <input
                      className="input"
                      placeholder="例：临时用电、消防"
                      value={draft.contentOther}
                      onChange={(e) => patch('contentOther', e.target.value)}
                      aria-label="其他检查内容"
                    />
                  </Field>
                ) : null}
                <Field label="签发部门" span2>
                  <input
                    className="input"
                    value={draft.issueDept}
                    onChange={(e) => patch('issueDept', e.target.value)}
                  />
                </Field>
                {signField('签发人', 'issuer')}
                {signField('整改责任人', 'rectifier')}
                {signField('验证人', 'verifier')}
                {signField('督办人', 'supervisor')}
                {signField('项目经理', 'manager', true)}
                <Field label="参加检查人员" span2>
                  <MenuSelect
                    multiple
                    ariaLabel="参加检查人员"
                    placeholder="选择参加人员"
                    options={personOptions}
                    value={draft.persons}
                    onChange={(v) => patch('persons', v)}
                  />
                </Field>
                <Field label="整改期限（天）">
                  <input
                    className="input"
                    type="number"
                    min={0}
                    value={draft.rectifyDays}
                    onChange={(e) => patch('rectifyDays', Number(e.target.value) || 0)}
                  />
                </Field>
                <Field label="每条罚款（元）">
                  <input
                    className="input"
                    type="number"
                    min={0}
                    step={100}
                    value={draft.finePerItem}
                    onChange={(e) => patch('finePerItem', Number(e.target.value) || 0)}
                  />
                </Field>
              </div>
            </div>
            ) : null}
          </div>

          <div className="card">
            <div className="card-head">
              <span className="card-title">已录检查</span>
              <span className="card-hint">{list.length} 次</span>
            </div>
            {list.length === 0 ? (
              <Empty icon="☑" title="还没录过检查" hint="左边填好内容保存，就会出现在这里" />
            ) : (
              <div className="stack" style={{ gap: 'var(--space-3)' }}>
                {monthGroups.map((g, gi) => {
                  /* 没手动点过的月按位置定：只展开最新那个月，其余收起，右栏不至于一年下来拖得老长 */
                  const open = monthOpen[g.key] ?? gi === 0;
                  return (
                    <div key={g.key}>
                      <button
                        type="button"
                        className="rec-month"
                        aria-expanded={open}
                        aria-label={`${g.label}，${g.items.length} 次检查，${open ? '点一下收起' : '点一下展开'}`}
                        title={open ? '收起这个月' : '展开这个月'}
                        onClick={() => setMonthOpen((m) => ({ ...m, [g.key]: !open }))}
                      >
                        <svg width="13" height="13" viewBox="0 0 24 24" aria-hidden="true">
                          <path
                            d="M6 9l6 6 6-6"
                            fill="none"
                            stroke="currentColor"
                            strokeWidth="2.2"
                            strokeLinecap="round"
                            strokeLinejoin="round"
                          />
                        </svg>
                        <span className="rec-month-name">{g.label}</span>
                        <span className="rec-month-count">{g.items.length} 次</span>
                      </button>
                      {open
                        ? g.items.map((p) => (
                            <div
                              key={p.id}
                              style={{
                                display: 'flex',
                                alignItems: 'flex-start',
                                gap: 'var(--space-2)',
                                padding: 'var(--space-2) 0',
                                borderTop: '1px solid var(--separator)',
                              }}
                            >
                              <div style={{ minWidth: 0, flex: 1 }}>
                                <div
                                  className="mono"
                                  style={{
                                    fontSize: 'var(--text-caption)',
                                    color: 'var(--label-secondary)',
                                  }}
                                >
                                  {p.serial}
                                </div>
                                <div style={{ fontWeight: 600 }}>
                                  {p.checkDate} · {p.checkTypes.join('/')}
                                </div>
                                <div
                                  style={{
                                    fontSize: 'var(--text-caption)',
                                    color: 'var(--label-secondary)',
                                    overflow: 'hidden',
                                    textOverflow: 'ellipsis',
                                    whiteSpace: 'nowrap',
                                  }}
                                >
                                  {p.hazards.length} 条隐患 · {p.respUnit || '未填受检单位'}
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
                                  setSlot('record');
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
                          ))
                        : null}
                    </div>
                  );
                })}
              </div>
            )}
            <div className="section-block">
              <Button size="sm" variant="quiet" onClick={() => void startNew()}>
                新建一次检查
              </Button>
            </div>
          </div>
        </div>
      </div>

      {confirmDelete ? (
        <Sheet
          title="删除这条检查记录"
          onClose={() => setConfirmDelete(null)}
          footer={
            <>
              <Button variant="secondary" onClick={() => setConfirmDelete(null)}>
                取消
              </Button>
              <div style={{ flex: 1 }} />
              <Button variant="danger" onClick={() => void removeInspection()}>
                删除
              </Button>
            </>
          }
        >
          <p style={{ margin: 0 }}>
            要删除 <strong>{confirmDelete.serial}</strong>（{confirmDelete.checkDate} ·{' '}
            {confirmDelete.hazards.length} 条隐患）吗？删除后不能恢复，已经导出的三份文书不受影响。
          </p>
        </Sheet>
      ) : null}
    </div>
  );
}