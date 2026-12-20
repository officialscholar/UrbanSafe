/**
 * 基础数据 · 危大工程台账
 *
 * 判据（8 类 32 条）是国标写死的，随软件版本走，不在库里：`hw_bootstrap` 下发，
 * 这里只按参数求值；用户自建的分部分项（国标里没有的）存在 hw_def，等级人工判。
 * 台账行保存「等级 + 命中说明」快照，导出时不再重算——参数改了要重新保存才更新。
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { api } from '@/core/api';
import { blankValues, formatParams, judgeStd, LEVEL_LABEL, LEVEL_SHORT, levelTone } from '@/core/hazard';
import type {
  HazardParamSpec,
  HazardStandard,
  HazardVerdict,
  HazardWorkBootstrap,
  HazardWorkDef,
  HazardWorkEntry,
  HazardWorkLevel,
  Location,
} from '@/core/types';
import { Badge, Button, ComboCell, Empty, Field, MenuSelect, Sheet } from '@/ui';
import { csvText, todayStamp } from './csv';

type Draft = {
  id: string | null;
  cat: string;
  /** 内置判据编号；自建分部分项为空串 */
  code: string;
  defId: string;
  name: string;
  part: string;
  params: Record<string, number>;
  /** 国标参数之外的自定义量：独立一行一个 id，改名字不会让输入框重新挂载 */
  custom: CustomRow[];
  manualLevel: HazardWorkLevel | '';
  note: string;
};

/** 自定义参数草稿行：名字与数值都留字符串，边敲边存，保存时才换算 */
type CustomRow = { id: string; name: string; unit: string; value: string };

let customSeq = 0;
const newCustomRow = (): CustomRow => {
  customSeq += 1;
  return { id: `c${customSeq}`, name: '', unit: '', value: '' };
};

type DefDraft = {
  id: string | null;
  cat: string;
  name: string;
  note: string;
  params: HazardParamSpec[];
};

const LEVEL_FILTER: { id: string; label: string }[] = [
  { id: 'all', label: '全部等级' },
  { id: 'over', label: '超危大' },
  { id: 'danger', label: '危大' },
  { id: 'none', label: '非危大' },
];

const emptyDefDraft = (cat: string): DefDraft => ({
  id: null,
  cat,
  name: '',
  note: '',
  params: [{ key: 'p1', label: '', unit: '', kind: 'num', hint: '' }],
});

export function HazardWorkTab({
  projectId,
  projectName,
  locations,
  onError,
  reloadToken = 0,
}: {
  projectId: string;
  projectName?: string;
  /** 部位树：施工部位既能选它，也能自己写 */
  locations: Location[];
  onError: (msg: string) => void;
  /** 在「导入 / 导出」里导完 Excel 后 +1，让台账重读 */
  reloadToken?: number;
}) {
  const [boot, setBoot] = useState<HazardWorkBootstrap | null>(null);
  const [cat, setCat] = useState('all');
  const [level, setLevel] = useState('all');
  const [draft, setDraft] = useState<Draft | null>(null);
  /** 打开录入弹窗那一刻的草稿快照：关窗口前拿它比一下，有改动就先问一句 */
  const draftOrigin = useRef('');
  useEffect(() => {
    if (draft && !draftOrigin.current) draftOrigin.current = JSON.stringify(draft);
    if (!draft) draftOrigin.current = '';
  }, [draft]);
  const draftHasEdits = () => !!draft && JSON.stringify(draft) !== draftOrigin.current;
  const [defDraft, setDefDraft] = useState<DefDraft | null>(null);
  const [exportOpen, setExportOpen] = useState(false);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    try {
      setBoot(await api.hwBootstrap());
    } catch (e) {
      onError(String(e));
    }
  }, [onError]);

  useEffect(() => {
    void load();
  }, [load, projectId]);

  // 导入 / 导出里刚导过 Excel：重读一次，表格与统计块跟着变
  useEffect(() => {
    if (reloadToken > 0) void load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [reloadToken]);

  const cats = boot?.categories ?? [];
  const catLabel = (id: string) => cats.find((c) => c.id === id)?.label ?? id;
  const stdOf = useCallback(
    (code: string): HazardStandard | undefined => boot?.standards.find((s) => s.code === code),
    [boot],
  );
  const defOf = (id: string): HazardWorkDef | undefined => boot?.defs.find((d) => d.id === id);

  const rows = useMemo(() => {
    const list = boot?.entries ?? [];
    return list.filter((e) => {
      if (cat !== 'all' && e.cat !== cat) return false;
      if (level !== 'all' && (e.level || 'none') !== level) return false;
      return true;
    });
  }, [boot, cat, level]);

  const stats = boot?.stats;

  /** 施工部位候选：把部位树按层级拼成「单体 / 楼层 / 部位」，选了就是全路径 */
  const locOptions = useMemo(() => {
    const byParent = new Map<string | null, Location[]>();
    locations.forEach((l) => {
      const key = l.parentId ?? null;
      const list = byParent.get(key) ?? [];
      list.push(l);
      byParent.set(key, list);
    });
    const out: string[] = [];
    const walk = (parentId: string | null, prefix: string) => {
      (byParent.get(parentId) ?? []).forEach((node) => {
        const path = prefix ? `${prefix} / ${node.name}` : node.name;
        if (!out.includes(path)) out.push(path);
        walk(node.id, path);
      });
    };
    walk(null, '');
    return out;
  }, [locations]);

  /* ---------- 录入 ---------- */

  const openNew = (presetCat?: string) => {
    const c = presetCat ?? (cat !== 'all' ? cat : cats[0]?.id ?? '基坑');
    const stds = (boot?.standards ?? []).filter((s) => s.cat === c);
    const first = stds[0];
    setDraft({
      id: null,
      cat: c,
      code: first?.code ?? '',
      defId: '',
      name: first?.name ?? '',
      part: '',
      params: first ? blankValues(first.params) : {},
      custom: [],
      manualLevel: first ? '' : 'danger',
      note: '',
    });
  };

  const openEdit = (e: HazardWorkEntry) => {
    const params: Record<string, number> = {};
    Object.entries(e.params ?? {}).forEach(([k, v]) => {
      if (!k.startsWith('x_')) params[k] = v;
    });
    const custom: CustomRow[] = Object.entries(e.params ?? {})
      .filter(([k]) => k.startsWith('x_'))
      .map(([k, v]) => ({
        ...newCustomRow(),
        name: k.slice(2),
        unit: (e.units ?? {})[k] ?? '',
        value: Number.isFinite(v) ? String(v) : '',
      }));
    setDraft({
      id: e.id,
      cat: e.cat,
      code: e.code,
      defId: e.defId,
      name: e.name,
      part: e.part,
      params,
      custom,
      manualLevel: e.manual ? (e.level as HazardWorkLevel) : '',
      note: e.note,
    });
  };

  const pickStd = (code: string) => {
    if (!draft) return;
    const std = stdOf(code);
    setDraft({
      ...draft,
      code,
      defId: '',
      name: std?.name ?? '',
      params: std ? blankValues(std.params) : {},
      custom: [],
      manualLevel: '',
    });
  };

  const pickDef = (id: string) => {
    if (!draft) return;
    const def = defOf(id);
    setDraft({
      ...draft,
      code: '',
      defId: id,
      name: def?.name ?? '',
      params: def ? blankValues(def.params) : {},
      custom: [],
      manualLevel: draft.manualLevel || 'danger',
    });
  };

  /** 录入框里即时判定：内置判据走规则树，自建分部分项按人工等级 */
  const liveVerdict: HazardVerdict | null = useMemo(() => {
    if (!draft) return null;
    if (draft.code) {
      const std = stdOf(draft.code);
      return std ? judgeStd(std, draft.params) : null;
    }
    const lv = (draft.manualLevel || 'none') as HazardWorkLevel;
    return {
      level: lv,
      reasons: ['项目自建分部分项，国标无量化门槛，等级由本项目判定'],
    };
  }, [draft, stdOf]);

  const draftSpecs: HazardParamSpec[] = useMemo(() => {
    if (!draft) return [];
    if (draft.code) return stdOf(draft.code)?.params ?? [];
    return defOf(draft.defId)?.params ?? [];
  }, [draft, stdOf, boot]);

  /* 自定义参数：保存时并进 params，键加 `x_` 前缀把「名称」也带进库，
     内置判据只认自己的 key，多出来的不会被误当成门槛；导出照常列出来。
     界面里用带 id 的草稿行，改名不换 key，输入框不重挂载。 */
  const addCustom = () => {
    if (!draft) return;
    setDraft({ ...draft, custom: [...draft.custom, newCustomRow()] });
  };

  const patchCustom = (id: string, patch: Partial<CustomRow>) => {
    if (!draft) return;
    setDraft({
      ...draft,
      custom: draft.custom.map((c) => (c.id === id ? { ...c, ...patch } : c)),
    });
  };

  const dropCustom = (id: string) => {
    if (!draft) return;
    setDraft({ ...draft, custom: draft.custom.filter((c) => c.id !== id) });
  };

  /** 保存时把自定义行并进 params / units：名字里的分隔符会破坏导出串，先剔掉 */
  const collectCustom = (rows: CustomRow[]) => {
    const params: Record<string, number> = {};
    const units: Record<string, string> = {};
    rows.forEach((c) => {
      const clean = c.name.replace(/[；;，,\n=：:]/g, '').trim() || '自定义参数';
      let key = `x_${clean}`;
      let n = 2;
      while (params[key] !== undefined) {
        key = `x_${clean}${n}`;
        n += 1;
      }
      const num = Number(c.value);
      params[key] = Number.isFinite(num) ? num : 0;
      const u = c.unit.replace(/[；;，,\n=：:]/g, '').trim();
      if (u) units[key] = u;
    });
    return { params, units };
  };

  const save = async () => {
    if (!draft || busy) return;
    if (!draft.name.trim()) {
      onError('分部分项工程名称不能为空');
      return;
    }
    setBusy(true);
    const extra = collectCustom(draft.custom);
    try {
      await api.hwSave({
        id: draft.id,
        projectId,
        cat: draft.cat,
        code: draft.code,
        defId: draft.defId,
        name: draft.name.trim(),
        part: draft.part.trim(),
        params: { ...draft.params, ...extra.params },
        units: extra.units,
        manualLevel: draft.manualLevel,
        note: draft.note.trim(),
      });
      setDraft(null);
      await load();
    } catch (e) {
      onError(String(e));
    } finally {
      setBusy(false);
    }
  };

  const remove = async (e: HazardWorkEntry) => {
    if (!window.confirm(`删除「${e.name}」这一条台账？`)) return;
    try {
      await api.hwDelete(e.id);
      await load();
    } catch (err) {
      onError(String(err));
    }
  };

  /* ---------- 自建分部分项 ---------- */

  const saveDef = async () => {
    if (!defDraft || busy) return;
    const name = defDraft.name.trim();
    if (!name) {
      onError('分部分项名称不能为空');
      return;
    }
    const params = defDraft.params.filter((p) => p.label.trim());
    if (!params.length) {
      onError('至少填一项参数（写参数名，比如「搭设高度」）');
      return;
    }
    setBusy(true);
    try {
      const saved = await api.hwDefSave({
        id: defDraft.id,
        projectId,
        cat: defDraft.cat,
        name,
        params,
        note: defDraft.note.trim(),
      });
      setDefDraft(null);
      await load();
      // 存完直接带回录入框，少点一次
      if (draft) {
        setDraft({
          ...draft,
          cat: saved.cat,
          code: '',
          defId: saved.id,
          name: saved.name,
          params: blankValues(saved.params),
          manualLevel: draft.manualLevel || 'danger',
        });
      }
    } catch (e) {
      onError(String(e));
    } finally {
      setBusy(false);
    }
  };

  const removeDef = async (d: HazardWorkDef) => {
    if (!window.confirm(`删除自建分部分项「${d.name}」？`)) return;
    try {
      await api.hwDefDelete(d.id);
      await load();
    } catch (e) {
      onError(String(e));
    }
  };

  /* ---------- 导出 ---------- */

  const HEAD = ['序号', '工程类型', '分部分项工程', '施工部位', '判定等级', '关键参数', '备注'];
  const exportRows = () =>
    rows.map((e, i) => {
      const specs = e.code ? (stdOf(e.code)?.params ?? []) : (defOf(e.defId)?.params ?? []);
      return [
        String(i + 1),
        catLabel(e.cat),
        e.name,
        e.part,
        LEVEL_LABEL[(e.level || 'none') as HazardWorkLevel] ?? '未判定',
        formatParams(specs, e.params, e.units) || '—',
        e.note,
      ];
    });

  const exportCsv = async () => {
    setExportOpen(false);
    try {
      const path = await api.saveTextExport(
        '危大工程台账',
        `危大工程台账-${todayStamp()}.csv`,
        csvText([HEAD, ...exportRows()]),
      );
      await api.revealFile(path);
    } catch (e) {
      onError(String(e));
    }
  };

  const exportPdf = async () => {
    setExportOpen(false);
    try {
      const body = exportRows()
        .map(
          (r) =>
            `<tr>${r
              .map((c, i) => `<td class="${i === 0 ? 'num' : ''}">${esc(c || '—')}</td>`)
              .join('')}</tr>`,
        )
        .join('');
      const html = `<!DOCTYPE html><html lang="zh-CN"><head><meta charset="utf-8">
<title>危大工程台账</title>
<style>
@page { size: A4 landscape; margin: 14mm 12mm; }
* { box-sizing: border-box; }
body { font-family: "Microsoft YaHei", "PingFang SC", sans-serif; color: #111; margin: 0; }
h1 { font-size: 18pt; text-align: center; margin: 0 0 2mm; letter-spacing: 2px; }
.sub { text-align: center; font-size: 9pt; color: #444; margin-bottom: 5mm; }
table { width: 100%; border-collapse: collapse; table-layout: fixed; }
th, td { border: 0.6pt solid #333; padding: 1.6mm 2mm; font-size: 8.5pt; line-height: 1.35;
  vertical-align: top; word-break: break-all; }
th { background: #eee; font-weight: 600; text-align: center; }
td.num { text-align: center; }
col.c1 { width: 5%; } col.c2 { width: 14%; } col.c3 { width: 26%; } col.c4 { width: 15%; }
col.c5 { width: 11%; } col.c6 { width: 20%; } col.c7 { width: 9%; }
.foot { margin-top: 4mm; font-size: 8pt; color: #444; display: flex; justify-content: space-between; }
</style></head><body>
<h1>危大工程台账</h1>
<div class="sub">${esc(projectName || '')}${
        projectName ? ' · ' : ''
      }统计：共 ${rows.length} 项，危大 ${rows.filter((r) => r.level === 'danger').length} 项，超危大 ${
        rows.filter((r) => r.level === 'over').length
      } 项</div>
<table><colgroup><col class="c1"><col class="c2"><col class="c3"><col class="c4"><col class="c5"><col class="c6"><col class="c7"></colgroup>
<thead><tr>${HEAD.map((h) => `<th>${esc(h)}</th>`).join('')}</tr></thead>
<tbody>${body || `<tr><td colspan="7" style="text-align:center">暂无记录</td></tr>`}</tbody></table>
<div class="foot"><span>判定依据：住建部令第 37 号、建办质〔2018〕31 号、川建行规〔2026〕6 号</span><span>${
        todayStamp().slice(0, 4)
      }-${todayStamp().slice(4, 6)}-${todayStamp().slice(6, 8)}</span></div>
</body></html>`;
      const path = await api.savePdfExport(
        '危大工程台账',
        `危大工程台账-${todayStamp()}.pdf`,
        html,
      );
      await api.revealFile(path);
    } catch (e) {
      onError(String(e));
    }
  };

  /* ---------- 渲染 ---------- */

  if (!boot) {
    return <div className="card" style={{ color: 'var(--label-secondary)' }}>正在读取危大工程判据…</div>;
  }

  const stdOptions = boot.standards.filter((s) => s.cat === (draft?.cat ?? '')).map((s) => s.code);
  const defOptions = boot.defs.filter((d) => d.cat === (draft?.cat ?? ''));
  const catDefs = boot.defs.filter((d) => d.cat === cat);

  return (
    <div className="stack">
      <div className="stat-grid">
        <div className="stat">
          <span className="stat-label">台账总项数</span>
          <span className="stat-value">{stats?.total ?? 0}</span>
        </div>
        <div className="stat">
          <span className="stat-label">危大工程</span>
          <span className="stat-value is-warn">{stats?.danger ?? 0}</span>
        </div>
        <div className="stat">
          <span className="stat-label">超危大工程</span>
          <span className="stat-value is-danger">{stats?.over ?? 0}</span>
        </div>
        <div className="stat">
          <span className="stat-label">需专家论证</span>
          <span className="stat-value">{stats?.expert ?? 0}</span>
        </div>
        <div className="stat">
          <span className="stat-label">自建分部分项</span>
          <span className="stat-value">{stats?.defs ?? 0}</span>
        </div>
      </div>

      {/* 一行工具条：类型切换在左，等级 / 导出 / 录入靠右，控件同高（32）不折行 */}
      <div className="filters hazard-bar">
        <div className="segmented" role="tablist" aria-label="危大工程类型">
          <button
            role="tab"
            aria-selected={cat === 'all'}
            className={cat === 'all' ? 'is-active' : ''}
            onClick={() => setCat('all')}
          >
            全部
          </button>
          {cats.map((c) => (
            <button
              key={c.id}
              role="tab"
              aria-selected={cat === c.id}
              className={cat === c.id ? 'is-active' : ''}
              title={c.hint}
              onClick={() => setCat(c.id)}
            >
              {c.label.replace('工程', '').replace('及支撑体系', '').replace('及安装拆卸', '')}
            </button>
          ))}
        </div>
        <span className="toolbar-meta hazard-bar-meta">
          共 {rows.length} 项{cat === 'all' ? '' : ` · ${catLabel(cat)}`}
        </span>
        <div className="toolbar-right">
          <select
            className="select select--xs"
            style={{ width: 116 }}
            value={level}
            onChange={(e) => setLevel(e.target.value)}
            aria-label="按判定等级筛选"
          >
            {LEVEL_FILTER.map((l) => (
              <option key={l.id} value={l.id}>
                {l.label}
              </option>
            ))}
          </select>
          <div className="menu-select" style={{ width: 92 }}>
            <button
              type="button"
              className={`menu-trigger menu-trigger--xs${exportOpen ? ' is-open' : ''}`}
              aria-haspopup="menu"
              aria-expanded={exportOpen}
              onClick={() => setExportOpen((v) => !v)}
            >
              <span className="menu-value">导出</span>
              <span className="menu-caret" aria-hidden="true">
                ⌄
              </span>
            </button>
            {exportOpen ? (
              <div className="menu-panel" role="menu" style={{ right: 0, left: 'auto', width: 190 }}>
                <button type="button" className="menu-option" role="menuitem" onClick={() => void exportCsv()}>
                  <span className="menu-option-text">导出 CSV（Excel）</span>
                </button>
                <button type="button" className="menu-option" role="menuitem" onClick={() => void exportPdf()}>
                  <span className="menu-option-text">导出 PDF</span>
                </button>
              </div>
            ) : null}
          </div>
          <Button size="sm" variant="primary" onClick={() => openNew()}>
            ＋ 录入
          </Button>
        </div>
      </div>

      <div className="table-wrap">
        {rows.length === 0 ? (
          <Empty
            title="还没有危大工程"
            hint="点「＋ 录入」选类型、填参数，软件按 37 号令与 31 号文自动判定等级。"
          />
        ) : (
          <table className="data">
            <thead>
              <tr>
                <th style={{ width: 56 }}>序</th>
                <th style={{ width: '11%' }}>工程类型</th>
                <th>分部分项工程</th>
                <th style={{ width: '21%' }}>施工部位</th>
                <th style={{ width: '7%' }}>判定</th>
                <th style={{ width: '23%' }}>关键参数</th>
                <th style={{ width: '9.5%' }}>操作</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((e, i) => {
                const std = e.code ? stdOf(e.code) : undefined;
                const specs = std ? std.params : (defOf(e.defId)?.params ?? []);
                const params = formatParams(specs, e.params, e.units) || '—';
                return (
                  <tr key={e.id}>
                    <td className="mono">{i + 1}</td>
                    <td>{catLabel(e.cat)}</td>
                    <td>
                      <div style={{ fontWeight: 600 }}>{e.name}</div>
                      <div style={{ color: 'var(--label-tertiary)', fontSize: 'var(--text-caption1)' }}>
                        {e.code || '项目自建'}
                        {e.reasons[0] ? ` · ${e.reasons[0]}` : ''}
                      </div>
                    </td>
                    <td title={e.part}>{e.part || '—'}</td>
                    <td>
                      <Badge tone={levelTone(e.level)}>
                        {LEVEL_SHORT[(e.level || 'none') as HazardWorkLevel] ?? '未判定'}
                      </Badge>
                    </td>
                    <td className="mono" title={params}>
                      {params}
                    </td>
                    <td className="actions">
                      <div>
                        <Button size="sm" variant="quiet" onClick={() => openEdit(e)}>
                          编辑
                        </Button>
                        <Button
                          size="sm"
                          variant="quiet"
                          style={{ color: 'var(--system-red)' }}
                          onClick={() => void remove(e)}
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
        )}
      </div>

      {cat !== 'all' && catDefs.length > 0 ? (
        <div className="card">
          <div className="card-head">
            <span className="card-title">{catLabel(cat)} · 自建分部分项</span>
            <span className="card-hint">国标里没有的，自己建；等级按项目判定</span>
          </div>
          <div className="table-wrap">
            <table className="data">
              <thead>
                <tr>
                  <th style={{ width: 220 }}>分部分项</th>
                  <th>参数项</th>
                  <th style={{ width: 96 }}>引用</th>
                  <th style={{ width: 108 }}>操作</th>
                </tr>
              </thead>
              <tbody>
                {catDefs.map((d) => (
                  <tr key={d.id}>
                    <td>{d.name}</td>
                    <td className="mono">
                      {d.params.map((p) => `${p.label}${p.unit ? `(${p.unit})` : ''}`).join('、') || '—'}
                    </td>
                    <td>{d.used > 0 ? `${d.used} 项` : '—'}</td>
                    <td className="actions">
                      <div>
                        <Button
                          size="sm"
                          variant="quiet"
                          onClick={() =>
                            setDefDraft({
                              id: d.id,
                              cat: d.cat,
                              name: d.name,
                              note: d.note,
                              params: d.params,
                            })
                          }
                        >
                          编辑
                        </Button>
                        <Button
                          size="sm"
                          variant="quiet"
                          style={{ color: 'var(--system-red)' }}
                          title={d.used > 0 ? '已被台账引用，先删台账' : '删除'}
                          onClick={() => void removeDef(d)}
                        >
                          删除
                        </Button>
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      ) : null}

      {/* 录入 / 编辑台账（打开自建弹窗时先收起，避免两层 Sheet 叠在一起） */}
      {draft && !defDraft ? (
        <Sheet
          title={draft.id ? '编辑危大工程' : '录入危大工程'}
          onClose={() => setDraft(null)}
          onBeforeClose={() => !draftHasEdits() || window.confirm('这条录入还没保存，确定关闭？')}
          footer={
            <>
              <Button variant="quiet" onClick={() => setDraft(null)}>
                取消
              </Button>
              <Button variant="primary" disabled={busy} onClick={() => void save()}>
                {busy ? '保存中…' : '保存'}
              </Button>
            </>
          }
        >
          <div className="form-grid">
            <Field label="工程类型">
              <MenuSelect
                ariaLabel="工程类型"
                value={draft.cat ? [catLabel(draft.cat)] : []}
                options={cats.map((c) => c.label)}
                onChange={(next) => {
                  const c = cats.find((x) => x.label === next[0]);
                  if (!c) return;
                  const stds = boot.standards.filter((s) => s.cat === c.id);
                  const first = stds[0];
                  setDraft({
                    ...draft,
                    cat: c.id,
                    code: first?.code ?? '',
                    defId: '',
                    name: first?.name ?? '',
                    params: first ? blankValues(first.params) : {},
                    manualLevel: first ? '' : 'danger',
                  });
                }}
              />
            </Field>
            <Field label="分部分项工程">
              <select
                className="select"
                value={draft.code || `def:${draft.defId}`}
                onChange={(e) => {
                  const v = e.target.value;
                  if (v.startsWith('def:')) pickDef(v.slice(4));
                  else pickStd(v);
                }}
                aria-label="分部分项工程"
              >
                {stdOptions.map((code) => {
                  const s = stdOf(code);
                  return (
                    <option key={code} value={code}>
                      {code}　{s?.name ?? ''}
                    </option>
                  );
                })}
                {defOptions.map((d) => (
                  <option key={d.id} value={`def:${d.id}`}>
                    自建　{d.name}
                  </option>
                ))}
              </select>
            </Field>
            <Field label="施工部位" span2>
              <ComboCell
                value={draft.part}
                options={locOptions}
                onChange={(v) => setDraft({ ...draft, part: v })}
                placeholder={locOptions.length ? '选部位树，或直接写，如：3# 楼西侧基坑' : '如：3# 楼西侧基坑、地下室顶板'}
                ariaLabel="施工部位"
                inputClassName="input"
                style={{ width: '100%' }}
              />
            </Field>
          </div>

          <div className="card" style={{ marginTop: 'var(--space-4)', background: 'var(--bg-secondary)' }}>
            <div className="card-head">
              <span className="card-title">规模参数</span>
              <span className="card-hint">
                {draft.code
                  ? '按 37 号令 / 31 号文门槛填，达到门槛即判定'
                  : '自建项没有国标门槛，填完由项目定等级'}
              </span>
            </div>
            {draftSpecs.length === 0 ? (
              <div style={{ color: 'var(--label-secondary)', fontSize: 'var(--text-footnote)' }}>
                这一条没有可填参数（采用即属危大），可直接保存。
              </div>
            ) : (
              <div className="form-grid">
                {draftSpecs.map((sp) => (
                  <Field key={sp.key} label={`${sp.label}${sp.unit ? `（${sp.unit}）` : ''}`}>
                    {sp.kind === 'bool' ? (
                      <label className="cell-inline" style={{ minHeight: 44, gap: 8 }}>
                        <input
                          type="checkbox"
                          checked={(draft.params[sp.key] ?? 0) > 0.5}
                          onChange={(e) =>
                            setDraft({
                              ...draft,
                              params: { ...draft.params, [sp.key]: e.target.checked ? 1 : 0 },
                            })
                          }
                        />
                        <span>{sp.hint || '勾选表示符合'}</span>
                      </label>
                    ) : (
                      <input
                        className="input"
                        type="number"
                        min={0}
                        step="any"
                        placeholder={sp.hint}
                        value={Number.isFinite(draft.params[sp.key]) ? draft.params[sp.key] : 0}
                        onChange={(e) =>
                          setDraft({
                            ...draft,
                            params: { ...draft.params, [sp.key]: Number(e.target.value) || 0 },
                          })
                        }
                      />
                    )}
                  </Field>
                ))}
              </div>
            )}

            {/* 规格外的临时指标：现场常要补「塔吊型号覆盖面积」这类没进国标的量 */}
            {draft.custom.length > 0 ? (
              <div className="stack" style={{ gap: 'var(--space-2)', marginTop: 'var(--space-3)' }}>
                {draft.custom.map((c) => (
                  <div className="filters custom-row" key={c.id}>
                    <input
                      className="input"
                      style={{ flex: 2, minWidth: 160 }}
                      aria-label="自定义参数名称"
                      placeholder="参数名称，如：提升重量"
                      value={c.name}
                      onChange={(e) => patchCustom(c.id, { name: e.target.value })}
                    />
                    <input
                      className="input"
                      style={{ width: 88 }}
                      aria-label="自定义参数单位"
                      placeholder="单位"
                      value={c.unit}
                      onChange={(e) => patchCustom(c.id, { unit: e.target.value })}
                    />
                    <input
                      className="input"
                      style={{ width: 120 }}
                      type="number"
                      step="any"
                      aria-label="自定义参数数值"
                      placeholder="数值"
                      value={c.value}
                      onChange={(e) => patchCustom(c.id, { value: e.target.value })}
                    />
                    <button
                      className="btn btn-ghost btn-sm"
                      style={{ color: 'var(--system-red)' }}
                      onClick={() => dropCustom(c.id)}
                    >
                      移除
                    </button>
                  </div>
                ))}
              </div>
            ) : null}

            <div className="filters" style={{ marginTop: 'var(--space-3)' }}>
              <span className="toolbar-meta">国标参数之外的量，可以自己加，会和关键参数一起导出</span>
              <div style={{ flex: 1 }} />
              <Button variant="secondary" onClick={addCustom}>
                ＋ 自定义参数
              </Button>
            </div>
          </div>

          {liveVerdict ? (
            <div className="card" style={{ marginTop: 'var(--space-3)' }}>
              <div className="card-head">
                <span className="card-title">判定结果</span>
                <Badge tone={levelTone(liveVerdict.level)}>{LEVEL_LABEL[liveVerdict.level]}</Badge>
              </div>
              <ul style={{ margin: 0, paddingLeft: 20, color: 'var(--label-secondary)' }}>
                {liveVerdict.reasons.map((r) => (
                  <li key={r} style={{ fontSize: 'var(--text-footnote)', lineHeight: 1.6 }}>
                    {r}
                  </li>
                ))}
              </ul>
              {liveVerdict.level === 'over' ? (
                <div className="notice" style={{ marginTop: 'var(--space-3)' }}>
                  <strong>超危大：</strong>专项施工方案须经施工单位组织专家论证，论证后按意见修改并重新审批。
                </div>
              ) : null}
            </div>
          ) : null}

          {!draft.code ? (
            <div className="form-grid" style={{ marginTop: 'var(--space-3)' }}>
              <Field label="人工判定等级">
                <select
                  className="select"
                  value={draft.manualLevel || 'danger'}
                  onChange={(e) =>
                    setDraft({ ...draft, manualLevel: e.target.value as HazardWorkLevel })
                  }
                  aria-label="人工判定等级"
                >
                  <option value="danger">危大工程</option>
                  <option value="over">超危大工程</option>
                  <option value="none">非危大</option>
                </select>
              </Field>
            </div>
          ) : null}

          <div className="form-grid" style={{ marginTop: 'var(--space-3)' }}>
            <Field label="备注" span2>
              <input
                className="input"
                placeholder="如：专项方案编号、专家论证时间"
                value={draft.note}
                onChange={(e) => setDraft({ ...draft, note: e.target.value })}
              />
            </Field>
          </div>

          <div className="filters" style={{ marginTop: 'var(--space-3)' }}>
            <span className="toolbar-meta">国标里没有的分部分项，先建成项目自建项，再回这里选</span>
            <div style={{ flex: 1 }} />
            <Button variant="secondary" onClick={() => setDefDraft(emptyDefDraft(draft.cat))}>
              ＋ 新建自建分部分项
            </Button>
          </div>
        </Sheet>
      ) : null}

      {/* 自建分部分项 */}
      {defDraft ? (
        <Sheet
          title={defDraft.id ? '编辑自建分部分项' : '新建自建分部分项'}
          onClose={() => setDefDraft(null)}
          onBeforeClose={() =>
            !(defDraft.name.trim() || defDraft.note.trim() || defDraft.params.length) ||
            window.confirm('这条自建分部分项还没保存，确定关闭？')
          }
          footer={
            <>
              <Button variant="quiet" onClick={() => setDefDraft(null)}>
                取消
              </Button>
              <Button variant="primary" disabled={busy} onClick={() => void saveDef()}>
                {busy ? '保存中…' : '保存'}
              </Button>
            </>
          }
        >
          <div className="form-grid">
            <Field label="工程类型">
              <MenuSelect
                ariaLabel="工程类型"
                value={[catLabel(defDraft.cat)]}
                options={cats.map((c) => c.label)}
                onChange={(next) => {
                  const c = cats.find((x) => x.label === next[0]);
                  if (c) setDefDraft({ ...defDraft, cat: c.id });
                }}
              />
            </Field>
            <Field label="分部分项名称">
              <input
                className="input"
                placeholder="如：大型钢结构整体提升"
                value={defDraft.name}
                onChange={(e) => setDefDraft({ ...defDraft, name: e.target.value })}
              />
            </Field>
            <Field label="备注" span2>
              <input
                className="input"
                value={defDraft.note}
                onChange={(e) => setDefDraft({ ...defDraft, note: e.target.value })}
              />
            </Field>
          </div>

          <div className="card-head" style={{ marginTop: 'var(--space-4)' }}>
            <span className="card-title">参数项</span>
            <span className="card-hint">参数名会出现在录入表单和台账里，至少一项</span>
          </div>
          <div className="stack" style={{ gap: 'var(--space-2)' }}>
            {defDraft.params.map((p, idx) => (
              <div key={p.key} className="filters" style={{ gap: 'var(--space-2)' }}>
                <input
                  className="input"
                  style={{ flex: 2 }}
                  placeholder="参数名，如：提升重量"
                  aria-label="参数名"
                  value={p.label}
                  onChange={(e) => {
                    const params = defDraft.params.slice();
                    params[idx] = { ...p, label: e.target.value };
                    setDefDraft({ ...defDraft, params });
                  }}
                />
                <input
                  className="input"
                  style={{ flex: 1 }}
                  placeholder="单位"
                  aria-label="单位"
                  value={p.unit}
                  onChange={(e) => {
                    const params = defDraft.params.slice();
                    params[idx] = { ...p, unit: e.target.value };
                    setDefDraft({ ...defDraft, params });
                  }}
                />
                <select
                  className="select"
                  style={{ width: 108 }}
                  aria-label="参数类型"
                  value={p.kind}
                  onChange={(e) => {
                    const params = defDraft.params.slice();
                    params[idx] = { ...p, kind: e.target.value };
                    setDefDraft({ ...defDraft, params });
                  }}
                >
                  <option value="num">数字</option>
                  <option value="bool">勾选</option>
                </select>
                <Button
                  size="sm"
                  variant="quiet"
                  style={{ color: 'var(--system-red)' }}
                  disabled={defDraft.params.length <= 1}
                  onClick={() =>
                    setDefDraft({
                      ...defDraft,
                      params: defDraft.params.filter((x) => x.key !== p.key),
                    })
                  }
                >
                  删除
                </Button>
              </div>
            ))}
          </div>
          <div className="filters" style={{ marginTop: 'var(--space-2)' }}>
            <Button
              variant="secondary"
              onClick={() => {
                const n = defDraft.params.length + 1;
                setDefDraft({
                  ...defDraft,
                  params: [
                    ...defDraft.params,
                    { key: `p${Date.now() % 100000}${n}`, label: '', unit: '', kind: 'num', hint: '' },
                  ],
                });
              }}
            >
              ＋ 加一项参数
            </Button>
          </div>
        </Sheet>
      ) : null}

    </div>
  );
}

/** PDF 里的文本转义：名称里带 & < > 不能把表格撑坏 */
function esc(s: string): string {
  return s
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}