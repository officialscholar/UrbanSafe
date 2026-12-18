import { useEffect, useMemo, useState } from 'react';
import { api } from '@/core/api';
import type { BasicData, DashboardStats, Project, ToolManifest } from '@/core/types';
import { Badge, Button, Empty, ExportsButton } from '@/ui';
import { collectExpiring, type ExpiryItem } from '@/tools/basic/expiry';
import { buildLedgerCsv, stampName } from '@/tools/hazard/ledgerCsv';

/** 到期提醒在总览上只露前几条，剩下的去基础数据看 */
const EXPIRY_PREVIEW = 5;

const pad2 = (n: number) => String(n).padStart(2, '0');

/** 本机日期：月报 key 用 YYYY-MM，单据按 YYYY-MM-DD 归属月份 */
const localMonth = (): { month: string; day: string } => {
  const d = new Date();
  const month = `${d.getFullYear()}-${pad2(d.getMonth() + 1)}`;
  return { month, day: `${month}-${pad2(d.getDate())}` };
};

export default function OverviewTool({
  project,
  tools,
  onOpenTool,
}: {
  project: Project;
  tools: ToolManifest[];
  onOpenTool: (id: string) => void;
}) {
  const [stats, setStats] = useState<DashboardStats | null>(null);
  const [basic, setBasic] = useState<BasicData | null>(null);
  const [error, setError] = useState<string | null>(null);
  /** 本月全套：正在导的那一步（null = 空闲）；packed 是导完后旁边那行计数 */
  const [packing, setPacking] = useState<string | null>(null);
  const [packed, setPacked] = useState('');

  useEffect(() => {
    let alive = true;
    api
      .dashboardStats()
      .then((s) => alive && setStats(s))
      .catch((e) => alive && setError(String(e)));
    api
      .basicData()
      .then((d) => alive && setBasic(d))
      .catch((e) => alive && setError(String(e)));
    return () => {
      alive = false;
    };
  }, [project.id]);

  const readyTools = tools.filter((t) => t.status === 'ready' && t.id !== 'overview');

  const monthLogs = stats?.monthLogs ?? 0;
  const monthDays = Math.max(stats?.monthDays ?? 0, 1);
  const pct = Math.min(100, Math.round((monthLogs / monthDays) * 100));
  const missing = Math.max((stats?.monthDays ?? 0) - monthLogs, 0);

  /** 证照到期：与基础数据页同一口径（人员证书 + 单位安许证，60 天内） */
  const expiring = useMemo<ExpiryItem[]>(
    () => collectExpiring(basic?.persons ?? [], basic?.orgs ?? []),
    [basic],
  );
  const expired = expiring.filter((e) => e.tone === 'red').length;
  const soon = expiring.length - expired;

  /** 数据底座计数：原来挤在基础数据工具条上的那串数字，搬到这里来 */
  const base = [
    { label: '参建单位', value: basic?.orgs.length ?? 0, unit: '家' },
    { label: '作业班组', value: basic?.crews.length ?? 0, unit: '个' },
    { label: '人员台账', value: basic?.persons.length ?? 0, unit: '人' },
    { label: '部位节点', value: basic?.locations.length ?? 0, unit: '个' },
  ];

  const openExports = async () => {
    try {
      await api.openExportsDir();
    } catch (e) {
      setError(String(e));
    }
  };

  /** 导出本月全套：日志月报 + 本月检查记录三件套 + 本月罚单 + 隐患台账 CSV。
      一件失败不影响其余，最后把没导成的列出来；都成功就不弹提示，只更新旁边的计数。 */
  const exportMonthPack = async () => {
    if (packing) return;
    const { month, day } = localMonth();
    let done = 0;
    const failed: string[] = [];
    const step = async (label: string, run: () => Promise<unknown>) => {
      setPacking(label);
      try {
        await run();
        done += 1;
      } catch (e) {
        failed.push(`${label}（${String(e).replace(/^Error:\s*/, '')}）`);
      }
    };

    setError(null);
    setPacked('');
    await step(`${month} 安全日志月报`, () => api.safetyLogExport('month', month));

    try {
      const ib = await api.inspectBootstrap(day);
      for (const ins of ib.inspections.filter((i) => i.checkDate.startsWith(month))) {
        for (const [kind, name] of [
          ['record', '记录表'],
          ['notice', '通知书'],
          ['reply', '回复单'],
        ] as const) {
          await step(`${ins.serial} ${name}`, () => api.inspectExport(ins.id, kind, 'pdf'));
        }
      }
    } catch (e) {
      failed.push(`检查记录清单（${String(e).replace(/^Error:\s*/, '')}）`);
    }

    try {
      const pb = await api.penaltyBootstrap(day);
      for (const p of (pb.penalties ?? []).filter((x) => x.occurDate.startsWith(month))) {
        await step(`罚单 ${p.serial}`, () => api.penaltyExport(p.id, 'pdf'));
      }
    } catch (e) {
      failed.push(`处罚单清单（${String(e).replace(/^Error:\s*/, '')}）`);
    }

    await step('隐患台账 CSV', async () => {
      const rows = await api.hazardLedger();
      return api.saveTextExport('隐患台账', `隐患台账_${stampName()}.csv`, buildLedgerCsv(rows));
    });

    setPacking(null);
    if (failed.length > 0) {
      setError(`本月全套未导齐（已出 ${done} 个）：${failed.join('；')}`);
    } else {
      setPacked(`本月全套已导出 ${done} 个文件`);
    }
  };

  return (
    <div className="canvas-inner">
      <div className="card">
        <div className="card-head">
          <span className="card-title">{project.name}</span>
          <Badge tone="blue">{project.status}</Badge>
          <span className="card-hint">
            {project.code} · {project.category}
          </span>
          <div style={{ marginLeft: 'auto', display: 'flex', alignItems: 'center', gap: 'var(--space-3)' }}>
            {packing ? <span className="card-hint">正在导出 {packing}…</span> : null}
            {!packing && packed ? <span className="card-hint">{packed}</span> : null}
            <Button
              variant="secondary"
              size="sm"
              disabled={!!packing}
              onClick={() => void exportMonthPack()}
              title="日志月报 + 本月检查记录三件套 + 本月罚单 + 隐患台账 CSV，一次导出到各自的类别文件夹"
            >
              {packing ? '导出中…' : '导出本月全套'}
            </Button>
          </div>
        </div>
        <div
          style={{
            display: 'flex',
            flexWrap: 'wrap',
            gap: 'var(--space-6)',
            fontSize: 'var(--text-footnote)',
            color: 'var(--label-secondary)',
          }}
        >
          <span>建设单位：{project.ownerOrg}</span>
          <span>施工单位：{project.contractorOrg}</span>
          <span>监理单位：{project.supervisorOrg}</span>
          <span>
            工期：{project.startDate} — {project.endDate}
          </span>
        </div>
      </div>

      {error ? (
        <div className="notice">
          <strong>数据加载失败：</strong>
          {error}
        </div>
      ) : null}

      <div
        className="stat-grid"
        style={{ gridTemplateColumns: 'repeat(auto-fit, minmax(140px, 1fr))' }}
      >
        <div className="stat">
          <span className="stat-label">本月已填日志</span>
          <span className="stat-value">
            {stats ? `${stats.monthLogs}/${stats.monthDays}` : '—'}
            <span style={{ fontSize: 'var(--text-footnote)', color: 'var(--label-secondary)' }}> 天</span>
          </span>
        </div>
        <div className="stat">
          <span className="stat-label">隐患总数</span>
          <span className="stat-value">{stats?.hazardsTotal ?? '—'}</span>
        </div>
        <div className="stat">
          <span className="stat-label">未闭环</span>
          <span
            className={`stat-value${(stats?.hazardsPending ?? 0) > 0 ? ' is-warn' : ' is-ok'}`}
          >
            {stats?.hazardsPending ?? '—'}
          </span>
        </div>
        <div className="stat">
          <span className="stat-label">逾期未闭环</span>
          <span
            className={`stat-value${(stats?.hazardsOverdue ?? 0) > 0 ? ' is-danger' : ''}`}
          >
            {stats?.hazardsOverdue ?? '—'}
          </span>
        </div>
        <div className="stat">
          <span className="stat-label">已核对闭环</span>
          <span className={`stat-value${(stats?.hazardsDone ?? 0) > 0 ? ' is-ok' : ''}`}>
            {stats?.hazardsDone ?? '—'}
          </span>
        </div>
        <div className="stat">
          <span className="stat-label">本月罚款（元）</span>
          <span className="stat-value">{stats?.monthFine ?? '—'}</span>
        </div>
        <div className="stat">
          <span className="stat-label">累计日志</span>
          <span className="stat-value">{stats?.totalLogs ?? '—'}</span>
        </div>
      </div>

      <div className="overview-split">
        {/* 证照到期提醒：原来贴在基础数据顶部的那条蓝底提示，改成一张能点进去的清单 */}
        <div className="card">
          <div className="card-head">
            <span className="card-title">
              证照到期提醒
              {expiring.length > 0 ? <Badge tone="orange">{expiring.length}</Badge> : null}
            </span>
            <span className="card-hint">
              {expiring.length > 0
                ? `已过期 ${expired} · 60 天内 ${soon}`
                : '人员证书与单位安许证，60 天内到期才提醒'}
            </span>
          </div>

          {expiring.length === 0 ? (
            <div className="empty-line">
              <Badge tone="green">都在有效期内</Badge>
              <span>没有 60 天内到期的证件。</span>
            </div>
          ) : (
            <>
              <div className="expiry-list">
                {expiring.slice(0, EXPIRY_PREVIEW).map((item) => (
                  <button
                    key={`${item.kind}-${item.id}`}
                    type="button"
                    className="expiry-row"
                    onClick={() => onOpenTool('basic')}
                    title={`${item.who} · ${item.cert} · ${item.date}`}
                  >
                    <span className={`expiry-dot ${item.tone}`} aria-hidden="true" />
                    <span className="expiry-main">
                      <span className="expiry-who">{item.who}</span>
                      <span className="expiry-cert">{item.cert}</span>
                    </span>
                    <span className="expiry-when mono">{item.date}</span>
                    <Badge tone={item.tone}>{item.short}</Badge>
                  </button>
                ))}
              </div>
              <div className="card-foot">
                <span className="card-hint">
                  {expiring.length > EXPIRY_PREVIEW
                    ? `另有 ${expiring.length - EXPIRY_PREVIEW} 条未列出`
                    : '提醒范围：人员证书、单位安全生产许可证'}
                </span>
                <Button size="sm" variant="quiet" onClick={() => onOpenTool('basic')}>
                  去基础数据核对 →
                </Button>
              </div>
            </>
          )}
        </div>

        {/* 数据底座：原来挤在基础数据工具条右侧的「N 家单位 · N 个班组 …」 */}
        <div className="card overview-fill">
          <div className="card-head">
            <span className="card-title">数据底座</span>
            <span className="card-hint">单位 / 班组 / 人员 / 部位的完整台账在基础数据里</span>
          </div>
          <div className="base-grid">
            {base.map((b) => (
              <div className="base-stat" key={b.label}>
                <span className="base-stat-label">{b.label}</span>
                <span className="base-stat-value">
                  {basic ? b.value : '—'}
                  <span className="base-stat-unit">{b.unit}</span>
                </span>
              </div>
            ))}
          </div>
          <div className="card-foot">
            <Button size="sm" variant="secondary" onClick={() => onOpenTool('basic')}>
              打开基础数据
            </Button>
            <ExportsButton onClick={() => void openExports()} />
          </div>
        </div>
      </div>

      <div
        style={{
          display: 'grid',
          gridTemplateColumns: 'minmax(0, 1.35fr) minmax(0, 1fr)',
          gap: 'var(--space-5)',
        }}
      >
        <div className="card">
          <div className="card-head">
            <span className="card-title">最近日志</span>
            <span className="card-hint">按日期倒序，点行进入编辑</span>
          </div>
          {stats && stats.recent.length > 0 ? (
            <div className="table-wrap" style={{ border: 'none' }}>
              <table className="data">
                <thead>
                  <tr>
                    <th style={{ width: 108 }}>日期</th>
                    <th style={{ width: 72 }}>天气</th>
                    <th style={{ width: 76 }}>隐患</th>
                    <th style={{ width: 96 }}>填写完整度</th>
                    <th>签名</th>
                  </tr>
                </thead>
                <tbody>
                  {stats.recent.map((l) => (
                    <tr
                      key={l.id}
                      style={{ cursor: 'pointer' }}
                      onClick={() => onOpenTool('safety-log')}
                    >
                      <td className="mono">{l.logDate}</td>
                      <td>{l.weather || '—'}</td>
                      <td>{l.itemCount > 0 ? `${l.itemCount} 条` : '无'}</td>
                      <td>
                        <Badge tone={l.filledSections >= 6 ? 'green' : l.filledSections >= 3 ? 'orange' : 'default'}>
                          {l.filledSections}/8 段
                        </Badge>
                      </td>
                      <td>{l.signer || '—'}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : (
            <Empty title="还没有安全日志" hint="进入「安全日志」记录今天的工作内容与检查情况。" />
          )}
        </div>

        <div className="card">
          <div className="card-head">
            <span className="card-title">本月填写进度</span>
            <span className="card-hint">{pct}%</span>
          </div>
          <div className="log-progress" aria-hidden="true" style={{ marginBottom: 'var(--space-3)' }}>
            <span style={{ width: `${pct}%` }} />
          </div>
          <div
            style={{
              display: 'flex',
              flexDirection: 'column',
              gap: 'var(--space-2)',
              fontSize: 'var(--text-footnote)',
              color: 'var(--label-secondary)',
              lineHeight: 'var(--line-height-relaxed)',
            }}
          >
            <span>
              已填 <strong style={{ color: 'var(--label-primary)' }}>{monthLogs}</strong> 天，本月应填{' '}
              {stats?.monthDays ?? '—'} 天
              {missing > 0 ? `，还差 ${missing} 天` : '，已补齐'}。
            </span>
            <span>
              {(stats?.hazardsPending ?? 0) > 0
                ? `台账上还有 ${stats?.hazardsPending} 条隐患没闭环${(stats?.hazardsOverdue ?? 0) > 0 ? `，其中 ${stats?.hazardsOverdue} 条已逾期` : ''}。`
                : '台账上的隐患都已闭环。'}
            </span>
            <span>导出按原表 A4 版式：一天一页；整月导出是封面加当月每日日志。</span>
          </div>
        </div>
      </div>

      <div className="card">
        <div className="card-head">
          <span className="card-title">可用工具</span>
          <span className="card-hint">同一数据底座，各自独立界面</span>
        </div>
        <div className="tool-grid">
          {readyTools.map((t) => (
            <button key={t.id} className="tool-card" onClick={() => onOpenTool(t.id)}>
              <span className="tool-card-name">
                <span aria-hidden="true" style={{ marginRight: 6 }}>
                  {t.icon}
                </span>
                {t.name}
              </span>
              <span className="tool-card-desc">{t.description}</span>
            </button>
          ))}
        </div>
      </div>
    </div>
  );
}