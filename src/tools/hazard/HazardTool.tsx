import { useCallback, useEffect, useMemo, useState } from 'react';
import { api, isTauri } from '@/core/api';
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

  /** 筛选条件（前端筛，台账量级不大，省一次往返） */
  const [status, setStatus] = useState<string[]>([]);
  const [source, setSource] = useState<string[]>([]);
  const [penalty, setPenalty] = useState<string[]>([]);
  const [unit, setUnit] = useState<string[]>([]);
  const [location, setLocation] = useState<string[]>([]);
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  const [keyword, setKeyword] = useState('');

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

  const units = useMemo(
    () => [...new Set(rows.map((r) => r.unit).filter(Boolean))].sort(),
    [rows],
  );
  const locations = useMemo(
    () => [...new Set(rows.map((r) => r.location).filter(Boolean))].sort(),
    [rows],
  );

  const shown = useMemo(() => {
    const kw = keyword.trim();
    return rows.filter((r) => {
      if (status.length && !status.includes(statusOf(r))) return false;
      if (source.length && !source.includes(r.source === 'log' ? '安全日志' : '检查记录')) return false;
      if (penalty.length && !penalty.includes(r.penaltyId ? '已处罚' : '未处罚')) return false;
      if (unit.length && !unit.includes(r.unit)) return false;
      if (location.length && !location.includes(r.location)) return false;
      if (from && r.checkDate < from) return false;
      if (to && r.checkDate > to) return false;
      if (kw && !`${r.unit} ${r.location} ${r.detail} ${r.serial}`.includes(kw)) return false;
      return true;
    });
  }, [rows, status, source, penalty, unit, location, from, to, keyword]);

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
    const merged = { ...row, ...next };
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
    setSource([]);
    setPenalty([]);
    setUnit([]);
    setLocation([]);
    setFrom('');
    setTo('');
    setKeyword('');
  };

  const filtered =
    status.length || source.length || penalty.length || unit.length || location.length || from || to || keyword;

  return (
    <div className="canvas-inner">
      <div className="card">
        <div className="card-head">
          <span className="card-title">整改情况</span>
          <div style={{ flex: 1 }} />
          {note ? <span className="card-hint">{note}</span> : null}
          <Button onClick={() => void exportCsv()}>导出台账</Button>
          <ExportsButton onClick={() => void openDir()} />
        </div>

        <div className="ledger-summary">
          <div className="ledger-metric">
            <span className="ledger-metric-label">隐患总数</span>
            <span className="ledger-metric-value">{stats.total}</span>
          </div>
          <div className="ledger-metric">
            <span className="ledger-metric-label">未整改</span>
            <span className={`ledger-metric-value${stats.pending ? ' is-warn' : ''}`}>
              {stats.pending}
            </span>
          </div>
          <div className="ledger-metric">
            <span className="ledger-metric-label">逾期未复核</span>
            <span className={`ledger-metric-value${stats.overdue ? ' is-danger' : ''}`}>
              {stats.overdue}
            </span>
          </div>
          <div className="ledger-metric">
            <span className="ledger-metric-label">复核完成率</span>
            <span className={`ledger-metric-value${stats.rate === 100 ? ' is-ok' : ''}`}>
              {stats.rate}%
            </span>
          </div>
        </div>

        <div className="filters filters--wrap filters--inline ledger-filters">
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
            <span>来源</span>
            <MenuSelect
              value={source}
              options={['检查记录', '安全日志']}
              onChange={setSource}
              multiple
              placeholder="全部"
              ariaLabel="按隐患来源筛选"
            />
          </div>
          <div className="chip-field">
            <span>处罚</span>
            <MenuSelect
              value={penalty}
              options={['未处罚', '已处罚']}
              onChange={setPenalty}
              multiple
              placeholder="全部"
              ariaLabel="按处罚状态筛选"
            />
          </div>
          <div className="chip-field">
            <span>受检单位</span>
            <MenuSelect
              value={unit}
              options={units}
              onChange={setUnit}
              multiple
              placeholder="全部"
              ariaLabel="按受检单位筛选"
            />
          </div>
          <div className="chip-field">
            <span>部位</span>
            <MenuSelect
              value={location}
              options={locations}
              onChange={setLocation}
              multiple
              placeholder="全部"
              ariaLabel="按部位筛选"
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
          <input
            className="input"
            style={{ flex: '0 0 180px', width: 180 }}
            placeholder="搜部位 / 情况 / 编号"
            value={keyword}
            onChange={(e) => setKeyword(e.target.value)}
            aria-label="搜索隐患"
          />
          {filtered ? (
            <Button variant="quiet" size="sm" onClick={clearFilters}>
              清除筛选
            </Button>
          ) : null}
        </div>
      </div>

      <div className="card">
        <div className="card-head">
          <span className="card-title">隐患明细</span>
          <span className="card-hint">
            {shown.length} / {rows.length} 条
          </span>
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
                        <input
                          className="input"
                          type="date"
                          value={r.reviewDate}
                          disabled={st !== '已复核'}
                          aria-label="复核日期"
                          onChange={(e) => void patch(r, { reviewDate: e.target.value })}
                        />
                      </td>
                      <td>
                        <input
                          className="input"
                          value={r.reviewNote}
                          placeholder={st === '已复核' ? '复查情况' : ''}
                          aria-label="复核说明"
                          onChange={(e) => void patch(r, { reviewNote: e.target.value })}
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
    </div>
  );
}