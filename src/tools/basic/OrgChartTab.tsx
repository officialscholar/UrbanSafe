/** 基础数据 · 机构图：三张组织图按人员台账自动生成，A4 横向，可出 PDF / Word / PNG。
 *
 *  图上就是台账的录入口：姓名 / 岗位 / 电话 / 归口部门改完即时落 person 表，
 *  人员台账切过去就是新值；岗位框、部门框都能直接「＋ 人员」建一行。
 *  图面设置（图号、编制审核、日期、开关）落 tool_state，不动库结构。
 */

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { Crew, Org, OrgDept, OrgStructure, Person } from '@/core/types';
import { api } from '@/core/api';
import { Button, Field } from '@/ui';
import {
  A4_LANDSCAPE,
  CHART_TITLE,
  allPosts,
  buildLeadingChart,
  buildProjectChart,
  buildSafetyChart,
  chartPreviewHtml,
  chartPrintDocument,
  defaultConfig,
  layoutChart,
  roleOptionsFrom,
  SKIN_LIST,
  skinOf,
  type Box,
  type ChartConfig,
  type ChartKind,
  type ChartSkin,
  type SkinId,
} from './orgchart';
import { OrgStructureSheet } from './OrgStructureSheet';
import { canvasBase64, renderChartCanvas } from './orgchartImage';
import { buildChartDocx, bytesToBase64 } from './orgchartDocx';

const KINDS: { id: ChartKind; label: string }[] = [
  { id: 'project', label: '项目组织机构' },
  { id: 'safety', label: '安全生产组织' },
  { id: 'leading', label: '安全领导小组' },
];

/** 领导小组副组长默认顺序（图上可左右换位） */
const DEPUTY_ROLE_ORDER = ['安全总监', '技术负责人', '施工经理', '现场经理', '执行经理'];

const localToday = (): string => {
  const d = new Date();
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
};

const stamp = (): string => localToday().replace(/-/g, '');

export function OrgChartTab({
  projectId,
  projectName,
  contractor,
  persons,
  orgs,
  crews,
  onError,
  onChanged,
}: {
  projectId: string;
  projectName: string;
  contractor: string;
  persons: Person[];
  orgs: Org[];
  crews: Crew[];
  onError: (msg: string) => void;
  /** 图上改了人员（姓名 / 岗位 / 归口部门）后回刷人员台账 */
  onChanged: () => void;
}) {
  const [kind, setKind] = useState<ChartKind>('project');
  const [cfg, setCfg] = useState<ChartConfig>(() => defaultConfig(localToday()));
  const [loaded, setLoaded] = useState(false);
  const [exportOpen, setExportOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [tip, setTip] = useState<{ text: string; bad?: boolean } | null>(null);
  const [sel, setSel] = useState<string | null>(null);
  const stageRef = useRef<HTMLDivElement | null>(null);
  const [scale, setScale] = useState(1);
  const [orgStruct, setOrgStruct] = useState<OrgStructure | null>(null);
  const [structOpen, setStructOpen] = useState(false);
  const [openMore, setOpenMore] = useState(false);
  /** 图上直接改人员：本地草稿（改一个字就存，落库后父级回刷即撤掉草稿） */
  const [edits, setEdits] = useState<Record<string, Partial<Person>>>({});
  const editTimers = useRef<Record<string, number>>({});
  /** 新建人员后把光标送到姓名框 */
  const [focusId, setFocusId] = useState<string | null>(null);
  const roleOptions = useMemo(() => roleOptionsFrom(orgStruct), [orgStruct]);
  const roleNames = useMemo(() => roleOptions.flatMap((g) => g.roles), [roleOptions]);

  /* ---------- 设置：读一次、改完防抖存 ---------- */
  const settingKey = `orgchart:${projectId}`;
  useEffect(() => {
    let alive = true;
    setLoaded(false);
    api
      .uiStateGet('basic', settingKey)
      .then((raw) => {
        if (!alive || !raw) return;
        try {
          const saved = JSON.parse(raw) as Partial<ChartConfig>;
          setCfg((prev) => ({
            ...prev,
            ...saved,
            sheetNo: { ...prev.sheetNo, ...(saved.sheetNo ?? {}) },
            departments:
              Array.isArray(saved.departments) && saved.departments.length
                ? saved.departments
                : prev.departments,
          }));
        } catch {
          /* 存的东西坏了就当没存过 */
        }
      })
      .finally(() => alive && setLoaded(true));
    return () => {
      alive = false;
    };
  }, [settingKey]);

  useEffect(() => {
    if (!loaded) return;
    const t = window.setTimeout(() => {
      void api.uiStateSet('basic', settingKey, JSON.stringify(cfg)).catch(() => undefined);
    }, 400);
    return () => window.clearTimeout(t);
  }, [cfg, loaded, settingKey]);

  /* ---------- 部门 / 岗位表：机构图与人员台账共用 ---------- */
  const loadOrg = useCallback(async () => {
    try {
      setOrgStruct(await api.orgStructure(projectId));
    } catch {
      setOrgStruct(null);
    }
  }, [projectId]);

  useEffect(() => {
    void loadOrg();
  }, [loadOrg]);

  /** 部门 / 岗位改完：图与人员台账一起刷 */
  const refreshAll = useCallback(async () => {
    await loadOrg();
    onChanged();
  }, [loadOrg, onChanged]);

  /* ---------- 模型与排版 ---------- */
  const model = useMemo(() => {
    if (kind === 'project')
      return buildProjectChart(persons, crews, orgs, cfg, projectName, contractor, orgStruct);
    if (kind === 'safety')
      return buildSafetyChart(persons, crews, orgs, cfg, projectName, contractor, orgStruct);
    return buildLeadingChart(persons, orgs, cfg, projectName, contractor, orgStruct);
  }, [kind, persons, crews, orgs, cfg, projectName, contractor, orgStruct]);

  const layout = useMemo(() => {
    // 「不画空缺岗位」：先把没有人的框筛掉，剩下的重新排版，不留空洞
    const filtered =
      cfg.showVacant || kind === 'leading'
        ? model
        : {
            ...model,
            levels: model.levels.map((lv) => {
              const kept = lv.boxes.filter((b) => !b.vacant);
              return { ...lv, boxes: kept.length ? kept : lv.boxes.slice(0, 1) };
            }),
          };
    return layoutChart(filtered, A4_LANDSCAPE);
  }, [model, cfg.showVacant, kind]);

  const meta = useMemo(
    () => ({
      title: CHART_TITLE[kind],
      preparedBy: cfg.preparedBy,
      reviewedBy: cfg.reviewedBy,
      date: cfg.date,
      sheetNo: cfg.sheetNo[kind],
    }),
    [cfg, kind],
  );

  const skin = useMemo(() => skinOf(cfg.skin), [cfg.skin]);
  const html = useMemo(() => chartPreviewHtml(layout, meta, skin), [layout, meta, skin]);

  /* 缺岗与人数提示 */
  const stats = useMemo(() => {
    const boxes = layout.boxes;
    const vacant = boxes.filter((b) => b.vacant);
    const people = new Set<string>();
    boxes.forEach((b) => b.members.forEach((m) => m.name && people.add(m.name)));
    return { vacant: vacant.map((b) => b.title), people: people.size };
  }, [layout]);

  /* ---------- 预览缩放：跟着容器宽度走，最大 1:1 ---------- */
  useEffect(() => {
    const el = stageRef.current;
    if (!el) return;
    /* 卡片高度跟着图纸走，所以纵向可用高度按「窗口底边 - 卡片顶边」算 */
    const fit = () => {
      const box = el.getBoundingClientRect();
      const w = el.clientWidth - 24;
      const h = window.innerHeight - box.top - 32;
      const kx = w / (A4_LANDSCAPE.w * 3.7795);
      const ky = h / (A4_LANDSCAPE.h * 3.7795);
      setScale(Math.max(0.35, Math.min(1, kx, ky)));
    };
    fit();
    const ro = new ResizeObserver(fit);
    ro.observe(el);
    window.addEventListener('resize', fit);
    return () => {
      ro.disconnect();
      window.removeEventListener('resize', fit);
    };
  }, []);

  const say = useCallback((text: string, bad = false) => {
    setTip({ text, bad });
    window.setTimeout(() => setTip(null), 3000);
  }, []);

  /* ---------- 导出 ---------- */
  const fileBase = `${CHART_TITLE[kind]}_${(projectName || '项目').replace(/[\\/:*?"<>|]/g, '')}_${stamp()}`;

  const exportPdf = async () => {
    setExportOpen(false);
    if (busy) return;
    setBusy(true);
    try {
      const path = await api.savePdfExport('机构图', `${fileBase}.pdf`, chartPrintDocument(layout, meta, skin));
      say(`已导出 PDF：${path}`);
    } catch (e) {
      onError(String(e));
    } finally {
      setBusy(false);
    }
  };

  const exportPng = async () => {
    setExportOpen(false);
    if (busy) return;
    setBusy(true);
    try {
      const { canvas } = renderChartCanvas(layout, meta, 'page', 10, skin);
      const path = await api.saveBinaryExport('机构图', `${fileBase}.png`, canvasBase64(canvas));
      say(`已导出 PNG：${path}`);
    } catch (e) {
      onError(String(e));
    } finally {
      setBusy(false);
    }
  };

  const exportWord = async () => {
    setExportOpen(false);
    if (busy) return;
    setBusy(true);
    try {
      const { canvas, widthMm, heightMm } = renderChartCanvas(layout, meta, 'chart', 10, skin);
      const b64 = canvas.toDataURL('image/png').split(',')[1] ?? '';
      const bin = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
      const docx = buildChartDocx({
        title: meta.title,
        subtitle: model.subtitle,
        png: bin,
        ratio: heightMm / widthMm,
        preparedBy: cfg.preparedBy,
        reviewedBy: cfg.reviewedBy,
        date: cfg.date,
        sheetNo: meta.sheetNo,
      });
      const path = await api.saveBinaryExport('机构图', `${fileBase}.docx`, bytesToBase64(docx));
      say(`已导出 Word：${path}`);
    } catch (e) {
      onError(String(e));
    } finally {
      setBusy(false);
    }
  };

  /* ---------- 设置面板 ---------- */
  const patch = (p: Partial<ChartConfig>) => setCfg((c) => ({ ...c, ...p }));
  const depts: OrgDept[] = orgStruct?.departments ?? [];

  const removeDeptPerson = async (personId: string) => {
    const p = persons.find((x) => x.id === personId);
    if (!p) return;
    try {
      await api.personSave({ ...p, id: p.id, projectId, deptId: '', dept: '' });
      await refreshAll();
    } catch (e) {
      onError(String(e));
    }
  };

  /* ---------- 图上改人：改完即时落库，人员台账跟着走 ---------- */

  /** 本地草稿盖在库值上，父级回刷到同值就自动撤掉（见下面的 useEffect） */
  const viewOf = (p: Person): Person => ({ ...p, ...(edits[p.id] ?? {}) });

  const flushPerson = useCallback(
    async (p: Person, patch: Partial<Person>) => {
      window.clearTimeout(editTimers.current[p.id]);
      const next = { ...p, ...(edits[p.id] ?? {}), ...patch };
      if (!next.name.trim()) next.name = '待填写';
      try {
        await api.personSave({ ...next, id: p.id, projectId });
        onChanged();
      } catch (e) {
        onError(String(e));
      }
    },
    [edits, onChanged, onError, projectId],
  );

  const patchPerson = (p: Person, patch: Partial<Person>, immediate = false) => {
    setEdits((prev) => ({ ...prev, [p.id]: { ...(prev[p.id] ?? {}), ...patch } }));
    const merged = { ...(edits[p.id] ?? {}), ...patch };
    window.clearTimeout(editTimers.current[p.id]);
    if (immediate) void flushPerson(p, merged);
    else editTimers.current[p.id] = window.setTimeout(() => void flushPerson(p, merged), 700);
  };

  /** 父级回刷后，草稿与库里一致就撤掉，别盖住别处改出来的新值 */
  useEffect(() => {
    setEdits((prev) => {
      let changed = false;
      const next = { ...prev };
      Object.keys(next).forEach((id) => {
        const p = persons.find((x) => x.id === id);
        if (!p) {
          delete next[id];
          changed = true;
          return;
        }
        const same = Object.entries(next[id]).every(
          ([k, v]) => (p as unknown as Record<string, unknown>)[k] === v,
        );
        if (same) {
          delete next[id];
          changed = true;
        }
      });
      return changed ? next : prev;
    });
  }, [persons]);

  /** 在框里新建人员：岗位框带岗位与部门，部门框带部门负责人岗位 */
  const addPersonToBox = async (box: Box) => {
    let role = '施工员';
    let deptId = '';
    let dept = '';
    if (box.id.startsWith('post:')) {
      if (!orgStruct) return;
      const post = allPosts(orgStruct).find((x) => `post:${x.id}` === box.id);
      if (!post) return;
      role = post.name;
      deptId = post.deptId ?? '';
      dept = orgStruct.departments.find((d) => d.id === deptId)?.name ?? '';
    } else if (box.id.startsWith('dept:')) {
      const dep = depts.find((d) => `dept:${d.id}` === box.id);
      if (!dep) return;
      role = (dep.posts.find((x) => x.leader) ?? dep.posts[0])?.name ?? '施工员';
      deptId = dep.id;
      dept = dep.name;
    } else if (box.id === 'ownerRep') {
      role = '建设单位代表';
      deptId = depts.find((d) => d.name.trim() === '建设单位')?.id ?? '';
      dept = depts.find((d) => d.id === deptId)?.name ?? '建设单位';
    } else if (box.id === 'supervisorChief') {
      role = '总监理工程师';
      deptId = depts.find((d) => d.name.trim() === '项目监理部')?.id ?? '';
      dept = '项目监理部';
    } else {
      return;
    }
    const orgForBox =
      box.id === 'ownerRep'
        ? (orgs.find((o) => (o.kind ?? '').includes('建设'))?.id ?? null)
        : box.id === 'supervisorChief'
          ? (orgs.find((o) => (o.kind ?? '').includes('监理'))?.id ?? null)
          : (orgs.find((o) => o.kind === '施工')?.id ?? null);
    try {
      const created = await api.personSave({
        projectId,
        orgId: orgForBox,
        name: '待填写',
        role,
        phone: '',
        idCardNo: '',
        idAddress: '',
        age: 0,
        ethnicity: '汉族',
        certType: '',
        certNo: '',
        certExpire: '',
        trade: '',
        entryDate: localToday(),
        status: '在场',
        dept,
        deptId,
      });
      await refreshAll();
      if (created?.id) setFocusId(created.id);
      say('已在人员台账里新建一行，直接改姓名就行');
    } catch (e) {
      onError(String(e));
    }
  };

  /* ---------- 同一层节点换位置：只动顺序，不动人 ---------- */
  const ROLE_BOX_IDS = ['prod', 'site', 'exec', 'tech', 'quality', 'biz', 'safety'];

  /** 顺序落成 0..n-1，只写真变了的 */
  const renumberPosts = async (
    list: { id: string; name: string; level: number; deptId: string | null; sortNo: number; leader: boolean }[],
  ) => {
    for (let i = 0; i < list.length; i += 1) {
      const post = list[i];
      if (post.sortNo === i) continue;
      await api.orgPostSave({
        id: post.id,
        projectId,
        name: post.name,
        level: post.level,
        deptId: post.deptId,
        sortNo: i,
        leader: post.leader,
      });
    }
  };

  /** 部门层换位：只把这两个部门的 sort_no 对调，不整体重排。
 *  整体重排（renumberDepts）会把「项目经理部 / 项目监理部 / 建设单位」这些容器部门一起拉动，
 *  图上部门顺序会莫名漂移（实测点一次前移，商务部被挤到最后）。 */
  const swapDepts = async (a: OrgDept, b: OrgDept) => {
    await api.orgDeptSave({ id: a.id, projectId, name: a.name, sortNo: b.sortNo });
    await api.orgDeptSave({ id: b.id, projectId, name: b.name, sortNo: a.sortNo });
  };

  const renumberDepts = async (list: OrgDept[]) => {
    for (let i = 0; i < list.length; i += 1) {
      if (list[i].sortNo === i) continue;
      await api.orgDeptSave({ id: list[i].id, projectId, name: list[i].name, sortNo: i });
    }
  };

  const swap = <T,>(arr: T[], i: number, dir: -1 | 1): T[] | null => {
    const j = i + dir;
    if (i < 0 || j < 0 || j >= arr.length) return null;
    const next = [...arr];
    [next[i], next[j]] = [next[j], next[i]];
    return next;
  };

  const moveSelected = (dir: -1 | 1) => {
    if (!sel) return;
    const box = layout.boxes.find((b) => b.id === sel);
    if (!box) return;
    /* 图二的部门框 id 是 safety-dept-<部门id>（图一那条「安全生产管理机构」是 safety-dept），
       两者都按部门表的口径换位置 */
    const id = box.id.startsWith('safety-dept-')
      ? `dept:${box.id.slice('safety-dept-'.length)}`
      : box.id;

    // 部门表口径：部门层换部门顺序，班子各层换岗位顺序
    if (orgStruct) {
      if (id.startsWith('dept:')) {
        const depId = id.slice('dept:'.length);
        const list = [...orgStruct.departments].sort((a, b) => a.sortNo - b.sortNo);
        const at = list.findIndex((d) => d.id === depId);
        const peer = list[at + dir];
        if (at < 0 || !peer) return;
        const me = list[at];
        // 序号相同时没法对调，退回整组重排
        const job =
          me.sortNo === peer.sortNo
            ? renumberDepts(swap(list, at, dir) ?? list)
            : swapDepts(me, peer);
        void job
          .then(() => loadOrg())
          .catch((e) => onError(String(e)));
        return;
      }
      if (id.startsWith('post:')) {
        const postId = id.slice('post:'.length);
        const all = allPosts(orgStruct);
        const hit = all.find((p) => p.id === postId);
        if (!hit) return;
        // 只在同一层、同一归口里换，不跨部门乱串
        const siblings = all
          .filter((p) => p.level === hit.level && (p.deptId ?? null) === (hit.deptId ?? null))
          .sort((a, b) => a.sortNo - b.sortNo);
        const next = swap(siblings, siblings.findIndex((p) => p.id === postId), dir);
        if (!next) return;
        void renumberPosts(next)
          .then(() => loadOrg())
          .catch((e) => onError(String(e)));
        return;
      }
    }

    // 兜底（没读到部门表）：老的顺序配置
    if (id.startsWith('dept:')) {
      const depId = id.slice('dept:'.length);
      setCfg((c) => {
        const i = c.departments.findIndex((d) => d.id === depId);
        const next = swap(c.departments, i, dir);
        return next ? { ...c, departments: next } : c;
      });
      return;
    }
    if (id.startsWith('deputy-')) {
      const role = id.split('-')[1] ?? '';
      setCfg((c) => {
        const order = [...(c.deputyOrder?.length ? c.deputyOrder : DEPUTY_ROLE_ORDER)];
        const next = swap(order, order.indexOf(role), dir);
        return next ? { ...c, deputyOrder: next } : c;
      });
      return;
    }
    if (ROLE_BOX_IDS.includes(id)) {
      setCfg((c) => {
        const order = [...(c.roleOrder?.length ? c.roleOrder : ROLE_BOX_IDS)];
        // 只在这一张图里真出现的框之间换，避免和缺岗条件框打架
        const live = order.filter((x) => layout.boxes.some((b) => b.id === x));
        const next = swap(live, live.indexOf(id), dir);
        if (!next) return c;
        const rest = order.filter((x) => !live.includes(x));
        return { ...c, roleOrder: [...next, ...rest] };
      });
    }
  };

  /* ---------- 设置面板 ---------- */

  /** 节点显隐：部门框 / 岗位框可收起来，图面设置里留一个恢复入口。
   *  岗位 / 部门被删掉以后这里解析不出名字（返回空串），列表就不会留一条点不动的「岗位」。 */
  const nodeName = (id: string) => {
    if (id === 'owner') return '建设单位';
    if (id === 'supervisor') return '监理单位';
    if (id === 'crews') return '作业班组';
    if (id === 'ownerRep') return '建设单位代表';
    if (id === 'supervisorChief') return '总监理工程师';
    if (id === 'pm') return '项目经理';
    if (id.startsWith('dept:')) return depts.find((d) => `dept:${d.id}` === id)?.name ?? '';
    if (id.startsWith('post:')) return allPosts(orgStruct ?? { departments: [], posts: [] }).find((p) => `post:${p.id}` === id)?.name ?? '';
    return id;
  };
  const canHide = (id: string) =>
    id.startsWith('dept:') ||
    id.startsWith('post:') ||
    id === 'pm' ||
    id === 'crews' ||
    id === 'ownerRep' ||
    id === 'supervisorChief';
  const hideNode = (id: string) => {
    setCfg((c) => ({ ...c, hiddenNodes: [...(c.hiddenNodes ?? []), id] }));
    setSel(null);
    say(`「${nodeName(id)}」已从图上收起，在图面设置里可以恢复`);
  };
  const showNode = (id: string) =>
    setCfg((c) => ({ ...c, hiddenNodes: (c.hiddenNodes ?? []).filter((x) => x !== id) }));

  /* 岗位 / 部门删掉后，图面配置里的「收起」记录顺手清掉——
     否则设置面板会一直挂着一条点「恢复」也没反应的死记录 */
  useEffect(() => {
    if (!orgStruct) return;
    const valid = new Set<string>([
      'owner',
      'supervisor',
      'crews',
      'pm',
      'ownerRep',
      'supervisorChief',
      ...orgStruct.departments.map((d) => `dept:${d.id}`),
      ...allPosts(orgStruct).map((p) => `post:${p.id}`),
    ]);
    const list = cfg.hiddenNodes ?? [];
    const kept = list.filter((id) => valid.has(id));
    if (kept.length !== list.length) setCfg((c) => ({ ...c, hiddenNodes: kept }));
  }, [orgStruct, cfg.hiddenNodes]);

  const selected = sel ? layout.boxes.find((b) => b.id === sel) : undefined;

  return (
    <div className="stack orgchart">
      <div className="filters hazard-bar">
        <div className="segmented" role="tablist" aria-label="机构图类型">
          {KINDS.map((k) => (
            <button
              key={k.id}
              role="tab"
              aria-selected={kind === k.id}
              className={kind === k.id ? 'is-active' : ''}
              onClick={() => {
                setKind(k.id);
                setSel(null);
              }}
            >
              {k.label}
            </button>
          ))}
        </div>
        <span className="toolbar-meta hazard-bar-meta">
          {stats.people} 人{kind === 'project' ? '' : stats.vacant.length ? ` · 缺岗 ${stats.vacant.length} 处` : ' · 岗位齐备'}
        </span>
        <div className="toolbar-right">
          <Button size="sm" variant="secondary" onClick={() => setStructOpen(true)} disabled={!orgStruct}>
            部门与岗位
          </Button>
          <div className="menu-select" style={{ width: 96 }}>
            <button
              type="button"
              className={`menu-trigger menu-trigger--xs${exportOpen ? ' is-open' : ''}`}
              aria-haspopup="menu"
              aria-expanded={exportOpen}
              onClick={() => setExportOpen((v) => !v)}
            >
              <span className="menu-value">{busy ? '导出中…' : '导出'}</span>
              <span className="menu-caret" aria-hidden="true">
                ⌄
              </span>
            </button>
            {exportOpen ? (
              <div className="menu-panel" role="menu" style={{ right: 0, left: 'auto', width: 200 }}>
                <button type="button" className="menu-option" role="menuitem" onClick={() => void exportPdf()}>
                  <span className="menu-option-text">导出 PDF（A4 横）</span>
                </button>
                <button type="button" className="menu-option" role="menuitem" onClick={() => void exportWord()}>
                  <span className="menu-option-text">导出 Word（.docx）</span>
                </button>
                <button type="button" className="menu-option" role="menuitem" onClick={() => void exportPng()}>
                  <span className="menu-option-text">导出 PNG（整页）</span>
                </button>
              </div>
            ) : null}
          </div>
        </div>
      </div>

      {tip ? (
        <div className="notice" style={{ borderColor: tip.bad ? 'var(--system-red)' : undefined }}>
          {tip.text}
        </div>
      ) : null}

      {structOpen && orgStruct ? (
        <OrgStructureSheet
          projectId={projectId}
          structure={orgStruct}
          onChanged={loadOrg}
          onError={onError}
          onClose={() => {
            setStructOpen(false);
            // 岗位改名会动人员台账的岗位文本，关窗时统一回刷一次
            onChanged();
          }}
        />
      ) : null}

      <div className="orgchart-body">
        <div className="orgchart-main">
          <div className="orgchart-stage" ref={stageRef}>
            <div
              className="orgchart-frame"
              style={{ width: `${A4_LANDSCAPE.w * scale}mm`, height: `${A4_LANDSCAPE.h * scale}mm` }}
            >
              <div
                className="orgchart-paper"
                style={{
                  width: `${A4_LANDSCAPE.w}mm`,
                  height: `${A4_LANDSCAPE.h}mm`,
                  transform: `scale(${scale})`,
                }}
                onClick={(e) => {
                  const el = (e.target as HTMLElement).closest('[data-box]');
                  setSel(el ? el.getAttribute('data-box') : null);
                }}
                // 内容全部由本文件生成并做过转义，不含外部 HTML
                dangerouslySetInnerHTML={{ __html: html }}
              />
            </div>
          </div>

          {selected ? (
            <div className="card orgchart-detail">
              <div className="card-head">
                <span className="card-title">{selected.title}</span>
                <div style={{ flex: 1 }} />
                {(() => {
                  const id = selected.id;
                  const movable =
                    id.startsWith('dept:') ||
                    id.startsWith('safety-dept-') ||
                    id.startsWith('post:') ||
                    id.startsWith('deputy-') ||
                    ROLE_BOX_IDS.includes(id);
                  if (!movable) return null;
                  return (
                    <div className="cell-inline" style={{ gap: 4 }}>
                      <Button size="sm" variant="quiet" title="与左边同类节点换位" onClick={() => moveSelected(-1)}>
                        ← 前移
                      </Button>
                      <Button size="sm" variant="quiet" title="与右边同类节点换位" onClick={() => moveSelected(1)}>
                        后移 →
                      </Button>
                    </div>
                  );
                })()}
                {selected.id.startsWith('dept:') ||
                selected.id.startsWith('post:') ||
                selected.id === 'ownerRep' ||
                selected.id === 'supervisorChief' ? (
                  <Button size="sm" variant="secondary" onClick={() => void addPersonToBox(selected)}>
                    ＋ 人员
                  </Button>
                ) : null}
                {canHide(selected.id) ? (
                  <Button size="sm" variant="quiet" title="从图上收起来，可在图面设置里恢复" onClick={() => hideNode(selected.id)}>
                    隐藏节点
                  </Button>
                ) : null}
                <Button size="sm" variant="quiet" onClick={() => setSel(null)}>
                  收起
                </Button>
              </div>
              {selected.members.length ? (
                <ul className="orgchart-people">
                  {selected.members.map((m) => {
                    const p = m.id ? persons.find((x) => x.id === m.id) : undefined;
                    if (!p) {
                      return (
                        <li key={`${m.name}-${m.role}`} className="org-row is-static">
                          <strong>{m.name}</strong>
                          <span className="toolbar-meta">{m.role}</span>
                          {cfg.showPhone && m.phone ? <span className="mono">{m.phone}</span> : null}
                        </li>
                      );
                    }
                    const v = viewOf(p);
                    return (
                      <li key={p.id} className="org-row">
                        <input
                          className="input org-row-name"
                          value={v.name}
                          aria-label="姓名"
                          autoFocus={focusId === p.id}
                          onFocus={() => {
                            if (focusId === p.id) setFocusId(null);
                          }}
                          onChange={(e) => patchPerson(p, { name: e.target.value })}
                          onBlur={(e) => void flushPerson(p, { name: e.target.value })}
                        />
                        <select
                          className="select org-row-role"
                          value={v.role}
                          aria-label="岗位"
                          onChange={(e) => patchPerson(p, { role: e.target.value }, true)}
                        >
                          {v.role && !roleNames.includes(v.role) ? (
                            <option value={v.role}>{v.role}（原值）</option>
                          ) : null}
                          {roleOptions.map((g) => (
                            <optgroup key={g.group} label={g.group}>
                              {g.roles.map((r) => (
                                <option key={r} value={r}>
                                  {r}
                                </option>
                              ))}
                            </optgroup>
                          ))}
                        </select>
                        <input
                          className="input org-row-phone"
                          value={v.phone ?? ''}
                          placeholder="电话"
                          aria-label="电话"
                          onChange={(e) => patchPerson(p, { phone: e.target.value })}
                          onBlur={(e) => void flushPerson(p, { phone: e.target.value })}
                        />
                        <select
                          className="select org-row-dept"
                          value={v.deptId ?? ''}
                          aria-label="归口部门"
                          onChange={(e) => {
                            const dep = depts.find((d) => d.id === e.target.value);
                            patchPerson(p, { deptId: e.target.value, dept: dep?.name ?? '' }, true);
                          }}
                        >
                          <option value="">按岗位归口</option>
                          {depts.map((d) => (
                            <option key={d.id} value={d.id}>
                              {d.name}
                            </option>
                          ))}
                        </select>
                        {selected.id.startsWith('dept:') ? (
                          <Button
                            size="sm"
                            variant="quiet"
                            style={{ color: 'var(--system-red)' }}
                            title="清掉归口部门，回到按岗位归口"
                            onClick={() => void removeDeptPerson(p.id)}
                          >
                            ×
                          </Button>
                        ) : null}
                      </li>
                    );
                  })}
                </ul>
              ) : (
                <p className="toolbar-meta">这一格还没有人，点右上角「＋ 人员」直接建一行。</p>
              )}
            </div>
          ) : null}
        </div>

        <aside className="card orgchart-panel" aria-label="图面设置">
          <div className="card-head">
            <span className="card-title">图面设置</span>
            <div style={{ flex: 1 }} />
            <span className="toolbar-meta">改完即时生效</span>
          </div>

          <Field label="图名">
            <input className="input" value={CHART_TITLE[kind]} readOnly />
          </Field>

          <Field label="主题">
            <div className="orgchart-skins" role="radiogroup" aria-label="机构图主题">
              {SKIN_LIST.map((sk: ChartSkin) => (
                <button
                  key={sk.id}
                  type="button"
                  role="radio"
                  aria-checked={(cfg.skin ?? 'steel') === sk.id}
                  aria-label={`${sk.name}（${sk.desc}）`}
                  className={`orgchart-skin${(cfg.skin ?? 'steel') === sk.id ? ' is-on' : ''}`}
                  title={`${sk.name} · ${sk.desc}`}
                  onClick={() => patch({ skin: sk.id as SkinId })}
                >
                  <span className="orgchart-skin-dots" style={{ background: sk.page, borderColor: sk.border }}>
                    <i style={{ background: sk.bar.blue }} />
                    <i style={{ background: sk.bar.orange }} />
                    <i style={{ background: sk.bar.gray }} />
                  </span>
                  <span className="orgchart-skin-name">{sk.name}</span>
                </button>
              ))}
            </div>
          </Field>

          {kind === 'project' ? (
            <section className="orgchart-sec">
              <div className="orgchart-sec-head" style={{ cursor: 'default' }}>
                <span>节点显隐</span>
              </div>
              <div className="orgchart-chips">
                <button
                  type="button"
                  className={`orgchart-chip${cfg.showUnits !== false ? ' is-on' : ''}`}
                  aria-pressed={cfg.showUnits !== false}
                  title="图上画最上面那层单位框：建设单位 / 施工总承包单位 / 监理单位一起显隐，只写单位名"
                  onClick={() => setCfg((c) => ({ ...c, showUnits: c.showUnits === false }))}
                >
                  单位框
                </button>
                {(
                  [
                    ['ownerRep', '建设单位代表'],
                    ['supervisorChief', '总监理工程师'],
                    ['crews', '作业班组'],
                  ] as [string, string][]
                ).map(([id, label]) => {
                  const off = (cfg.hiddenNodes ?? []).includes(id);
                  return (
                    <button
                      key={id}
                      type="button"
                      className={`orgchart-chip${off ? '' : ' is-on'}`}
                      aria-pressed={!off}
                      title={off ? `「${label}」已收起，点一下放回图上` : `点一下把「${label}」从图上收起`}
                      onClick={() =>
                        setCfg((c) => {
                          const list = c.hiddenNodes ?? [];
                          return {
                            ...c,
                            hiddenNodes: list.includes(id) ? list.filter((k) => k !== id) : [...list, id],
                          };
                        })
                      }
                    >
                      {label}
                    </button>
                  );
                })}
                <button
                  type="button"
                  className={`orgchart-chip${cfg.showDeptMembers !== false ? ' is-on' : ''}`}
                  aria-pressed={cfg.showDeptMembers !== false}
                  title="部门框里列成员姓名；关掉只留「负责人 + N 人」，图会矮一截"
                  onClick={() => setCfg((c) => ({ ...c, showDeptMembers: c.showDeptMembers === false }))}
                >
                  部门成员
                </button>
              </div>
              <div className="orgchart-sec-head" style={{ cursor: 'default', marginTop: '2px' }}>
                <span>节点电话</span>
              </div>
              <div className="orgchart-chips">
                {(
                  [
                    ['chief', '项目负责人'],
                    ['ownerRep', '建设单位代表'],
                    ['supervisor', '总监理工程师'],
                    ['deputy', '副职'],
                    ['staff', '班子成员'],
                  ] as [string, string][]
                ).map(([key, label]) => {
                  const on = (cfg.phoneOn ?? []).includes(key);
                  return (
                    <button
                      key={key}
                      type="button"
                      className={`orgchart-chip${on ? ' is-on' : ''}`}
                      aria-pressed={on}
                      title={`在「${label}」节点上显示电话（号码取自人员台账）`}
                      onClick={() =>
                        setCfg((c) => {
                          const list = c.phoneOn ?? [];
                          return {
                            ...c,
                            phoneOn: list.includes(key) ? list.filter((k) => k !== key) : [...list, key],
                          };
                        })
                      }
                    >
                      {label}
                    </button>
                  );
                })}
              </div>
              {(cfg.hiddenNodes ?? []).filter((id) => nodeName(id)).length ? (
                <ul className="orgchart-hidden">
                  {(cfg.hiddenNodes ?? [])
                    .filter((id) => nodeName(id))
                    .map((id) => (
                      <li key={id}>
                        <span>{nodeName(id)}</span>
                        <Button size="sm" variant="quiet" onClick={() => showNode(id)}>
                          恢复
                        </Button>
                      </li>
                    ))}
                </ul>
              ) : (
                <p className="toolbar-meta">点图上的部门框或岗位框，选「隐藏节点」即可收起。</p>
              )}
            </section>
          ) : null}

          <section className="orgchart-sec">
            <button
              type="button"
              className="orgchart-sec-head"
              aria-expanded={openMore}
              onClick={() => setOpenMore((v) => !v)}
            >
              <span>其他设置</span>
              <span className={`orgchart-sec-caret${openMore ? ' is-open' : ''}`} aria-hidden="true">
                ⌄
              </span>
            </button>
            {openMore ? (
              <div className="form-grid orgchart-form">
                <Field label="编制人">
                  <input className="input" value={cfg.preparedBy} onChange={(e) => patch({ preparedBy: e.target.value })} />
                </Field>
                <Field label="审核人">
                  <input className="input" value={cfg.reviewedBy} onChange={(e) => patch({ reviewedBy: e.target.value })} />
                </Field>
                <Field label="编制日期">
                  <input className="input" type="date" value={cfg.date} onChange={(e) => patch({ date: e.target.value })} />
                </Field>
                <Field label="班组所属单位">
                  <select
                    className="select"
                    value={cfg.showCrewOrg ? 'show' : 'hide'}
                    onChange={(e) => patch({ showCrewOrg: e.target.value === 'show' })}
                  >
                    <option value="hide">不显示</option>
                    <option value="show">班组名后注分包单位</option>
                  </select>
                </Field>
              </div>
            ) : null}
          </section>
        </aside>
      </div>
    </div>
  );
}