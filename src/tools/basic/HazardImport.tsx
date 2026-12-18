import { useState } from 'react';
import { api } from '@/core/api';
import type { HazardImportReport } from '@/core/types';
import { Badge, Button } from '@/ui';

/** 危大工程台账的 Excel 批量导入：挂在基础数据「导入 / 导出」弹层里，
 *  与人员 / 班组 / 参建单位那条 Excel 路并排，不占台账页的工具条。 */
export function HazardImportField({
  onDone,
  onError,
}: {
  /** 正式导入成功：让台账页重读一次 */
  onDone: () => void;
  onError: (msg: string) => void;
}) {
  const [picked, setPicked] = useState<{ name: string; bytes: number[] } | null>(null);
  const [report, setReport] = useState<HazardImportReport | null>(null);
  const [busy, setBusy] = useState(false);

  const run = async (dry: boolean) => {
    if (!picked || busy) return;
    setBusy(true);
    try {
      const r = await api.hwImportXlsx(picked.bytes, dry);
      setReport(r);
      if (!dry) onDone();
    } catch (e) {
      onError(String(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="stack" style={{ gap: 'var(--space-2)' }}>
      <div style={{ color: 'var(--label-secondary)', fontSize: 'var(--text-footnote)', lineHeight: 1.7 }}>
        模板里 32 条内置判据的「工程类型 / 编号 / 名称」已经填好，只补<strong> 施工部位</strong> 和
        <strong> 关键参数</strong>（写法：“开挖深度=5.2；跨度=9”，自定义参数可带单位：“提升重量=800t”）；
        国标里没有的项目把编号留空、填名称和判定等级。导入是<strong>追加</strong>，不会动已有台账。
      </div>
      <div className="filters filters--wrap">
        <label className="btn btn-secondary">
          <span>选择危大台账 .xlsx</span>
          <input
            type="file"
            accept=".xlsx"
            style={{ display: 'none' }}
            aria-label="选择危大工程台账 Excel"
            onChange={(e) => {
              const f = e.target.files?.[0];
              e.target.value = '';
              if (!f) return;
              void (async () => {
                const buf = new Uint8Array(await f.arrayBuffer());
                setPicked({ name: f.name, bytes: Array.from(buf) });
                setReport(null);
              })();
            }}
          />
        </label>
        <Button
          variant="quiet"
          onClick={() => {
            void (async () => {
              try {
                const p = await api.hwImportTemplate();
                await api.revealFile(p);
              } catch (e) {
                onError(String(e));
              }
            })();
          }}
        >
          下载危大台账模板
        </Button>
        {picked ? (
          <span className="toolbar-meta" title={picked.name}>
            {picked.name}
          </span>
        ) : (
          <span className="toolbar-meta">还没有选择文件</span>
        )}
        <div style={{ flex: 1 }} />
        <Button variant="secondary" disabled={!picked || busy} onClick={() => void run(true)}>
          {busy ? '处理中…' : '试运行'}
        </Button>
        <Button variant="primary" disabled={!picked || busy} onClick={() => void run(false)}>
          执行导入
        </Button>
      </div>
      {report ? (
        <div className="card" style={{ background: 'var(--bg-secondary)' }}>
          <div className="card-head">
            <span className="card-title">{report.dry_run ? '危大台账 · 试运行结果' : '危大台账 · 导入完成'}</span>
            <Badge tone={report.skipped ? 'orange' : 'green'}>{report.dry_run ? '未写入' : '已写入'}</Badge>
          </div>
          <div style={{ color: 'var(--label-primary)' }}>
            可导入 <strong>{report.added}</strong> 条，跳过 <strong>{report.skipped}</strong> 条
          </div>
          {report.issues.length ? (
            <ul style={{ margin: 'var(--space-2) 0 0', paddingLeft: 20, color: 'var(--label-secondary)' }}>
              {report.issues.map((it) => (
                <li key={`${it.row}-${it.why}`} style={{ fontSize: 'var(--text-footnote)', lineHeight: 1.6 }}>
                  第 {it.row} 行：{it.why}
                </li>
              ))}
            </ul>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}