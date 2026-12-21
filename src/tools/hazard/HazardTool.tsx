import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { api, isTauri } from '@/core/api';
import { AUTOSAVE_DELAY, useFlushOnLeave } from '@/core/useFlushOnLeave';
import type { HazardLedgerRow, HazardStatus } from '@/core/types';
import { Badge, Button, Empty, ExportsButton, MenuSelect } from '@/ui';
import { buildLedgerCsv, isOverdue, stampName, statusOf } from '@/tools/hazard/ledgerCsv';

/* 隐患台账：把检查记录里的隐患摊平成一张表，专门管整改闭环。
   - 状态三档：未整改 / 已整改 / 已复核；复核日期空着就自动补今天。
   - 逾期 = 过了整改期限（检查日期 + 整改天数）还没到「已复核」。
   - 数据和检查记录是同一份（inspection_hazard），这边改状态、那边改正文互不影响。
   导出走 CSV（台账类），落 data\exports\隐患台账\。 */

const STATUSES: HazardStatus[] = ['未整改', '已整改', '已复核'];

/* 状态怎么来的：
   - 库里已经有值（不管是谁填的）→ 以库里的为准，人工永远压得住自动；
   - 库里是空的 = 这一条没人表过态 → 有整改后照片就算「已整改」，没照片算「未整改」。
   这样删除照片会自动回到未整改，也不需要额外记"这条是自动置的"。 */
const isAutoDone = (row: HazardLedgerRow): boolean => !row.status && row.hasAfter;

/* 日期向下填充用的「+n 天」：只认 YYYY-MM-DD，跨月跨年由 Date 自己滚。
   一律用 UTC 构造，避免本地时区把 12-31 加一天算成 12-31 23:00。 */
const addDays = (iso: string, n: number): string => {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso);
  if (!m) return iso;
  const dt = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])));
  dt.setUTCDate(dt.getUTCDate() + n);
  return dt.toISOString().slice(0, 10);
};

const todayIso = (): string => {
  const d = new Date();
  const p = (v: number) => String(v).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
};

/** 把用户手敲的日期收成 YYYY-MM-DD。
 *  认这些写法：20261221 / 2026-12-21 / 2026/12/21 / 2026.12.21 / 2026年12月21日。
 *  返回 null = 看不懂或日期不存在（2 月 30 日这种）。空串返回 ''（表示清空）。 */
const normalizeDate = (raw: string): string | null => {
  const s = raw.trim();
  if (!s) return '';
  const digits = s.replace(/\D/g, '');
  let y = 0;
  let m = 0;
  let d = 0;
  const parts = /^(\d{4})\s*[-/.年]\s*(\d{1,2})\s*[-/.月]\s*(\d{1,2})/.exec(s);
  if (parts) {
    y = Number(parts[1]);
    m = Number(parts[2]);
    d = Number(parts[3]);
  } else if (digits.length === 8) {
    y = Number(digits.slice(0, 4));
    m = Number(digits.slice(4, 6));
    d = Number(digits.slice(6, 8));
  } else {
    return null;
  }
  if (y < 2000 || y > 2100 || m < 1 || m > 12 || d < 1 || d > 31) return null;
  const dt = new Date(Date.UTC(y, m - 1, d));
  if (dt.getUTCFullYear() !== y || dt.getUTCMonth() !== m - 1 || dt.getUTCDate() !== d) return null;
  const p = (v: number) => String(v).padStart(2, '0');
  return `${y}-${p(m)}-${p(d)}`;
};

type FillMenu = {
  x: number;
  y: number;
  kind: 'date' | 'note';
  index: number;
};

/** 复核列的输入格：本地草稿 + 停手 600ms 落库。
 *
 *  为什么不直接把 onChange 接到写库上（2026-12-21 用户报的两个毛病都出在这）：
 *  1) 写库是异步的，await 期间受控值还是旧的，React 回写 value 会把输入法正在拼的
 *     拼音串打断，于是「打一个汉字冒出好几个拼音」；
 *  2) `type=date` 在 WebView2 里是分段录入（年 / 月 / 日），中途会吐出半截值，
 *     每吐一次就被外部回写顶掉，最后根本敲不进去。
 *  所以这里：自己存 draft 当受控值，拼音合成期间不提交，失焦 / 停手 / 离开页面时才落库。 */
function ReviewCell({
  row,
  kind,
  onCommit,
  onOpenFill,
  onInvalid,
}: {
  row: HazardLedgerRow;
  kind: 'date' | 'note';
  onCommit: (value: string) => void;
  onOpenFill: (e: React.MouseEvent<HTMLElement>) => void;
  onInvalid?: (msg: string) => void;
}) {
  const value = kind === 'date' ? row.reviewDate : row.reviewNote;
  const [draft, setDraft] = useState(value);
  const [focused, setFocused] = useState(false);
  const draftRef = useRef(draft);
  draftRef.current = draft;
  const savedRef = useRef(value);
  savedRef.current = value;
  /** 已经交给写库、还没等到库返回的那个值；等它出现时再和 value 对齐 */
  const pendingRef = useRef<string | null>(null);
  const timerRef = useRef<number | null>(null);
  const composingRef = useRef(false);
  /** 只用来弹原生日历的隐藏 date 框（真正的输入框是 text，敲字才顺手） */
  const pickerRef = useRef<HTMLInputElement | null>(null);

  // 不聚焦时跟随外部值（下拉填充、切筛选、保存回写）
  useEffect(() => {
    if (pendingRef.current !== null) {
      if (value === pendingRef.current) pendingRef.current = null;
      else return; // 库还没回来，别把用户刚打的字顶掉
    }
    if (!focused) setDraft(value);
  }, [value, focused]);

  const clearTimer = () => {
    if (timerRef.current !== null) {
      window.clearTimeout(timerRef.current);
      timerRef.current = null;
    }
  };

  const flush = () => {
    clearTimer();
    let v = draftRef.current;
    if (kind === 'date') {
      const n = normalizeDate(v);
      if (n === null) {
        // 看不懂就别写脏库：退回上一次的值，并告诉用户该写成什么样
        setDraft(savedRef.current);
        draftRef.current = savedRef.current;
        onInvalid?.('日期没看懂，写成 2026-12-21 或 20261221 都行');
        return;
      }
      if (n !== v) {
        setDraft(n);
        draftRef.current = n;
      }
      v = n;
    }
    if (v === savedRef.current) return;
    pendingRef.current = v;
    onCommit(v);
  };

  /** 说明是中文长文本：停手 600ms 落库；日期只在失焦 / 回车 / 离开页面时落库，
   *  免得敲到一半（"2026-12"）就被当成非法日期打回来。 */
  const schedule = () => {
    clearTimer();
    timerRef.current = window.setTimeout(() => {
      timerRef.current = null;
      flush();
    }, AUTOSAVE_DELAY);
  };

  useFlushOnLeave(flush);
  useEffect(() => clearTimer, []);

  const pickDate = () => {
    const el = pickerRef.current;
    if (!el) return;
    // Chromium 支持 showPicker()，直接弹原生日历；不支持就退回 click()
    const anyEl = el as HTMLInputElement & { showPicker?: () => void };
    try {
      if (typeof anyEl.showPicker === 'function') anyEl.showPicker();
      else el.click();
    } catch {
      el.click();
    }
  };

  if (kind === 'date') {
    return (
      <div className="date-cell">
        <input
          className="input"
          type="text"
          inputMode="numeric"
          value={draft}
          placeholder="2026-12-21"
          aria-label="复核日期"
          title="可以直接敲 20261221，也可以点右边的日历选；填了日期会自动记为「已复核」，右键可向下批量填充"
          onFocus={() => setFocused(true)}
          onBlur={() => {
            setFocused(false);
            flush();
          }}
          onChange={(e) => setDraft(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter') {
              e.preventDefault();
              flush();
              (e.currentTarget as HTMLInputElement).blur();
            } else if (e.key === 'Escape') {
              setDraft(savedRef.current);
              draftRef.current = savedRef.current;
              (e.currentTarget as HTMLInputElement).blur();
            }
          }}
          onContextMenu={onOpenFill}
        />
        <button
          type="button"
          className="date-pick"
          aria-label="打开日历选日期"
          title="打开日历"
          onClick={pickDate}
        >
          📅
        </button>
        <input
          ref={pickerRef}
          className="date-native"
          type="date"
          tabIndex={-1}
          aria-hidden="true"
          value={/^\d{4}-\d{2}-\d{2}$/.test(draft) ? draft : ''}
          onChange={(e) => {
            const v = e.target.value;
            if (!v) return;
            setDraft(v);
            draftRef.current = v;
            pendingRef.current = v;
            onCommit(v);
          }}
        />
      </div>
    );
  }

  return (
    <input
      className="input"
      type="text"
      value={draft}
      placeholder={statusOf(row) === '已复核' ? '复查情况' : ''}
      aria-label="复核说明"
      title="右键可向下批量填充"
      onFocus={() => setFocused(true)}
      onBlur={() => {
        setFocused(false);
        flush();
      }}
      onChange={(e) => {
        setDraft(e.target.value);
        // 拼音还在拼（composing）时先不排期，等合上再落库
        if (composingRef.current) return;
        schedule();
      }}
      onCompositionStart={() => {
        composingRef.current = true;
      }}
      onCompositionEnd={() => {
        composingRef.current = false;
        schedule();
      }}
      onContextMenu={onOpenFill}
    />
  );
}

export default function HazardTool({
  projectId,
  onOpenTool,
}: {
  projectId: string;
  onOpenTool?: (id: string) => void;
}) {
  const [rows, setRows] = useState<HazardLedgerRow[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);

  /** 筛选条件（前端筛，台账量级不大，省一次往返）
   *  2026-12-20 用户定调：只留「整改状态」与「检查日期」两项，其余（来源 / 处罚 /
   *  受检单位 / 部位 / 关键词）全部撤掉——要查某单位某部位的，去检查记录里查。 */
  const [status, setStatus] = useState<string[]>([]);
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  /** 右键填充菜单：位置 + 哪一列 + 从第几行起往下填 */
  const [fill, setFill] = useState<FillMenu | null>(null);

  /** 最新一份行数据。patch / commitReview 一律以它为准，不用渲染闭包里的 row——
   *  闭包里的 row 可能是几十秒前的快照，把状态或复核日期「写回旧值」。
   *  2026-12-21 实测：清空某格说明，结果整行状态被还原成几分钟前的一版。 */
  const rowsRef = useRef<HazardLedgerRow[]>([]);
  rowsRef.current = rows;
  const latest = (row: HazardLedgerRow) => rowsRef.current.find((r) => r.id === row.id) ?? row;

  const refresh = useCallback(async () => {
    try {
      setRows(await api.hazardLedger());
      setError(null);
    } catch (e) {
      setError(String(e));
    }
  }, []);

  useEffect(() => {
    void refresh();
  }, [refresh, projectId]);

  const shown = useMemo(() => {
    return rows.filter((r) => {
      if (status.length && !status.includes(statusOf(r))) return false;
      if (from && r.checkDate < from) return false;
      if (to && r.checkDate > to) return false;
      return true;
    });
  }, [rows, status, from, to]);

  const stats = useMemo(() => {
    const total = shown.length;
    const pending = shown.filter((r) => statusOf(r) === '未整改').length;
    const overdue = shown.filter(isOverdue).length;
    const done = shown.filter((r) => statusOf(r) === '已复核').length;
    return {
      total,
      pending,
      overdue,
      rate: total ? Math.round((done / total) * 100) : 0,
    };
  }, [shown]);

  /** 改状态：已复核没填复核日期就补今天；退回未整改时把复核日期清掉 */
  const patch = async (row: HazardLedgerRow, next: Partial<HazardLedgerRow>) => {
    const merged = { ...latest(row), ...next };
    try {
      const saved = await api.hazardReview({
        id: row.id,
        status: statusOf(merged) === '未整改' ? '未整改' : statusOf(merged),
        reviewDate: statusOf(merged) === '未整改' ? '' : merged.reviewDate,
        reviewNote: merged.reviewNote,
      });
      setRows((list) => list.map((r) => (r.id === saved.id ? saved : r)));
      setError(null);
    } catch (e) {
      setError(String(e));
    }
  };

  /** 右键填充菜单（复核日期 / 复核说明）。用自绘菜单，不接管浏览器原生右键。 */

  useEffect(() => {
    if (!fill) return;
    const close = () => setFill(null);
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setFill(null);
    };
    window.addEventListener('mousedown', close);
    window.addEventListener('scroll', close, true);
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('mousedown', close);
      window.removeEventListener('scroll', close, true);
      window.removeEventListener('keydown', onKey);
    };
  }, [fill]);

  /** 从本行往下填：日期按天递增（或都用同一天），说明复制本行文字。
   *  填日期 = 这条已复核（与手动填日期同一口径），所以目标行的状态会一并升到「已复核」。 */
  const doFill = async (menu: FillMenu, mode: 'seq' | 'same') => {
    setFill(null);
    const baseRow = shown[menu.index];
    if (!baseRow) return;
    const targets = shown.slice(menu.index + 1);
    if (!targets.length) {
      setNote('本行已在最后一条，下面没有可填充的行');
      return;
    }

    if (menu.kind === 'note') {
      const text = baseRow.reviewNote;
      if (!text) {
        setNote('本行复核说明是空的，先写一条再向下填充');
        return;
      }
      let filled = 0;
      for (const r of targets) {
        if (r.reviewNote === text) continue;
        await patch(r, { reviewNote: text });
        filled += 1;
      }
      setNote(filled ? `已向下填充复核说明 ${filled} 条` : '下面的复核说明已经是这个内容');
      return;
    }

    const start = baseRow.reviewDate || todayIso();
    let n = 0;
    let filled = 0;
    for (const r of targets) {
      n += 1;
      const next = mode === 'seq' ? addDays(start, n) : start;
      if (r.reviewDate === next && statusOf(r) === '已复核') continue;
      await patch(r, { reviewDate: next, status: '已复核' });
      filled += 1;
    }
    setNote(filled ? `已向下填充复核日期 ${filled} 条（一并记为已复核）` : '下面的复核日期已经是这个值');
  };

  /** 直接改复核列：填了日期就认为这条复核完了，状态一并升到「已复核」；
   *  清空日期不降级（免得手滑把闭环状态冲掉），要退回请在状态下拉里改。 */
  const commitReview = (row: HazardLedgerRow, kind: 'date' | 'note', v: string) => {
    if (kind === 'note') {
      void patch(row, { reviewNote: v });
      return;
    }
    const next: Partial<HazardLedgerRow> = { reviewDate: v };
    if (v && statusOf(latest(row)) !== '已复核') next.status = '已复核';
    void patch(row, next);
  };

  const exportCsv = async () => {
    if (!shown.length) {
      setError('当前筛选下没有隐患可导出');
      return;
    }
    try {
      const path = await api.saveTextExport(
        '隐患台账',
        `隐患台账_${stampName()}.csv`,
        buildLedgerCsv(shown),
      );
      setNote(`已导出 ${path.split(/[\\/]/).pop()}`);
      setError(null);
    } catch (e) {
      setError(String(e));
    }
  };

  /** 直接开罚单：把这一条隐患塞进 sessionStorage，切到处罚单工具自动带出来 */
  const openPenalty = (r: HazardLedgerRow) => {
    const reason = [r.location, r.detail].filter(Boolean).join('：');
    const payload = {
      unit: r.unit,
      reason,
      amount: r.finePerItem,
      hazardIds: [r.id],
    };
    sessionStorage.setItem('urbsafe.pendingPenalty', JSON.stringify(payload));
    // 工具页常驻挂载，靠事件把草稿递过去，再切页
    window.dispatchEvent(new CustomEvent('urbsafe:open-penalty', { detail: payload }));
    onOpenTool?.('penalty');
  };

  const openDir = async () => {
    try {
      await api.openExportsDir();
    } catch (e) {
      setError(String(e));
    }
  };

  const clearFilters = () => {
    setStatus([]);
    setFrom('');
    setTo('');
  };

  const filtered = status.length > 0 || from !== '' || to !== '';

  return (
    <div className="canvas-inner">
      {/* 顶部一行：筛选在左，导出在右，全部 32px 共中线。
          2026-12-21 用户定调：去掉「整改情况」卡片，筛选条与导出台账并到一行，
          三个统计（未整改 / 逾期未复核 / 复核完成率）压到「隐患明细」卡头右上角。 */}
      <div className="filters filters--wrap filters--inline hazard-topbar">
        <div className="chip-field">
          <span>状态</span>
          <MenuSelect
            value={status}
            options={STATUSES as string[]}
            onChange={setStatus}
            multiple
            placeholder="全部"
            ariaLabel="按整改状态筛选"
          />
        </div>
        <div className="chip-field">
          <span>检查日期</span>
          <div className="chip-row">
            <input
              className="input"
              type="date"
              value={from}
              onChange={(e) => setFrom(e.target.value)}
              aria-label="起始检查日期"
            />
            <span>—</span>
            <input
              className="input"
              type="date"
              value={to}
              onChange={(e) => setTo(e.target.value)}
              aria-label="截止检查日期"
            />
          </div>
        </div>
        {filtered ? (
          <Button variant="quiet" size="sm" onClick={clearFilters}>
            清除筛选
          </Button>
        ) : null}
        <div className="toolbar-right">
          {note ? <span className="card-hint">{note}</span> : null}
          <ExportsButton onClick={() => void openDir()} />
          <Button size="sm" variant="primary" onClick={() => void exportCsv()}>
            导出台账
          </Button>
        </div>
      </div>

      <div className="card">
        <div className="card-head">
          <span className="card-title">隐患明细</span>
          <span className="card-hint">
            {shown.length} / {rows.length} 条
          </span>
          <div style={{ flex: 1 }} />
          <div className="hazard-stats" aria-label="整改统计">
            <span className="hazard-stat">
              <span className={`hazard-stat-num${stats.pending ? ' is-warn' : ''}`}>
                {stats.pending}
              </span>
              <span className="hazard-stat-label">未整改</span>
            </span>
            <span className="hazard-stat">
              <span className={`hazard-stat-num${stats.overdue ? ' is-danger' : ''}`}>
                {stats.overdue}
              </span>
              <span className="hazard-stat-label">逾期未复核</span>
            </span>
            <span className="hazard-stat">
              <span className={`hazard-stat-num${stats.rate === 100 ? ' is-ok' : ''}`}>
                {stats.rate}%
              </span>
              <span className="hazard-stat-label">复核完成率</span>
            </span>
          </div>
        </div>

        {rows.length === 0 ? (
          <Empty
            icon="⚑"
            title="还没有隐患"
            hint="在「检查记录」里登记一次检查、逐条录隐患，这里会自动汇总"
          />
        ) : (
          <div className="table-wrap">
            <table className="data hazard-ledger">
              <thead>
                <tr>
                  <th className="is-center" style={{ width: 46 }}>
                    序
                  </th>
                  <th style={{ width: 142 }}>检查日期 / 编号</th>
                  <th style={{ width: 128 }}>受检单位</th>
                  <th style={{ width: 88 }}>部位</th>
                  <th style={{ minWidth: 180 }}>隐患情况</th>
                  <th style={{ width: 104 }}>整改期限</th>
                  <th style={{ width: 48 }} className="is-center">
                    罚款
                  </th>
                  <th style={{ width: 96 }}>状态</th>
                  <th style={{ width: 128 }}>复核日期</th>
                  <th style={{ width: 112 }}>复核说明</th>
                  <th style={{ width: 84 }} className="is-center">
                    处罚
                  </th>
                </tr>
              </thead>
              <tbody>
                {shown.map((r, i) => {
                  const st = statusOf(r);
                  const late = isOverdue(r);
                  return (
                    <tr key={r.id}>
                      <td className="is-center">{i + 1}</td>
                      <td>
                        <div className="mono">{r.checkDate}</div>
                        <div className="hazard-serial mono" title={r.serial}>
                          {r.source === 'log' ? (
                            <Badge tone="blue">日志</Badge>
                          ) : (
                            r.serial
                          )}
                        </div>
                      </td>
                      <td title={r.unit}>{r.unit || '—'}</td>
                      <td title={r.location}>{r.location || '—'}</td>
                      <td title={r.detail}>{r.detail}</td>
                      <td>
                        <div
                          className="mono"
                          style={late ? { color: 'var(--system-red)' } : undefined}
                        >
                          {r.deadline}
                        </div>
                        {late ? (
                          <div className="hazard-serial">
                            <Badge tone="red">逾期</Badge>
                          </div>
                        ) : null}
                      </td>
                      <td className="is-center mono">{r.finePerItem || '—'}</td>
                      <td>
                        <select
                          className="select"
                          value={st}
                          aria-label="整改状态"
                          title={
                            isAutoDone(r) ? '这条有整改后照片，自动记为已整改；要改请直接选' : undefined
                          }
                          onChange={(e) =>
                            void patch(r, { status: e.target.value as HazardStatus })
                          }
                        >
                          {STATUSES.map((s) => (
                            <option key={s} value={s}>
                              {s}
                            </option>
                          ))}
                        </select>
                      </td>
                      <td>
                        <ReviewCell
                          row={r}
                          kind="date"
                          onCommit={(v) => commitReview(r, 'date', v)}
                          onInvalid={setNote}
                          onOpenFill={(e) => {
                            e.preventDefault();
                            setFill({ x: e.clientX, y: e.clientY, kind: 'date', index: i });
                          }}
                        />
                      </td>
                      <td>
                        <ReviewCell
                          row={r}
                          kind="note"
                          onCommit={(v) => commitReview(r, 'note', v)}
                          onOpenFill={(e) => {
                            e.preventDefault();
                            setFill({ x: e.clientX, y: e.clientY, kind: 'note', index: i });
                          }}
                        />
                      </td>
                      <td className="is-center">
                        {r.penaltyId ? (
                          <Badge tone="orange">已处罚</Badge>
                        ) : (
                          <Button
                            variant="quiet"
                            size="sm"
                            onClick={() => openPenalty(r)}
                            title="按这条隐患开一张违约处罚单"
                          >
                            开单
                          </Button>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {!isTauri() ? (
        <div className="notice">
          <span>浏览器预览里改状态只存在本地，导出请用桌面端。</span>
        </div>
      ) : null}

      {error ? (
        <div className="notice notice--error">
          <span>{error}</span>
        </div>
      ) : null}

      {fill
        ? createPortal(
            <div
              className="fill-menu"
              role="menu"
              aria-label="向下填充"
              style={{
                left: Math.max(8, Math.min(fill.x, window.innerWidth - 236)),
                top: Math.max(8, Math.min(fill.y, window.innerHeight - 150)),
              }}
              onMouseDown={(e) => e.stopPropagation()}
            >
              {fill.kind === 'date' ? (
                <>
                  <button type="button" role="menuitem" onClick={() => void doFill(fill, 'seq')}>
                    向下填充 · 日期每天 +1
                  </button>
                  <button type="button" role="menuitem" onClick={() => void doFill(fill, 'same')}>
                    向下填充 · 都用这一天
                  </button>
                </>
              ) : (
                <button type="button" role="menuitem" onClick={() => void doFill(fill, 'same')}>
                  向下填充 · 复制本行说明
                </button>
              )}
            </div>,
            document.body,
          )
        : null}
    </div>
  );
}