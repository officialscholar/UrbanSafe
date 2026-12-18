import type { Dispatch, Ref, SetStateAction } from 'react';
import type { ImportReport } from '@/core/types';
import { Button, Field, Sheet } from '@/ui';
import { HazardImportField } from './HazardImport';

/** 基础数据「导入 / 导出」弹层：把 JSON 与 Excel 两条路放在同一张 sheet 里。
 *  状态留在 BasicDataTool，本组件只负责呈现，避免把 2000 行的页面再撑大。 */
export function IoSheet({
  open,
  onClose,
  ioExport,
  ioInput,
  setIoInput,
  ioMsg,
  setIoMsg,
  ioReport,
  ioReportRef,
  xlsxName,
  xlsxBytes,
  onExportFile,
  onImportJson,
  onPickXlsx,
  onRunXlsx,
  onSaveTemplate,
  onHazardImported,
  onError,
}: {
  open: boolean;
  onClose: () => void;
  ioExport: string;
  ioInput: string;
  setIoInput: Dispatch<SetStateAction<string>>;
  ioMsg: string | null;
  setIoMsg: Dispatch<SetStateAction<string | null>>;
  ioReport: ImportReport | null;
  ioReportRef: Ref<HTMLDivElement>;
  xlsxName: string;
  xlsxBytes: Uint8Array | null;
  onExportFile: () => Promise<void>;
  onImportJson: (dryRun: boolean) => Promise<void>;
  onPickXlsx: (file: File | null) => Promise<void>;
  onRunXlsx: (dryRun: boolean) => Promise<void>;
  onSaveTemplate: () => Promise<void>;
  /** 危大工程台账 Excel 导入完成：让台账页重读 */
  onHazardImported: () => void;
  onError: (msg: string) => void;
}) {
  if (!open) return null;

  return (
    <Sheet
      title="基础数据导入 / 导出"
      onClose={onClose}
      footer={
        <>
          <Button variant="quiet" onClick={onClose}>关闭</Button>
          <div style={{ flex: 1 }} />
          <Button variant="secondary" onClick={() => void onImportJson(true)}>试运行</Button>
          <Button variant="primary" onClick={() => void onImportJson(false)}>执行导入</Button>
        </>
      }
    >
      <div className="stack">
        <p style={{ margin: 0, color: 'var(--label-secondary)', lineHeight: 'var(--line-height-relaxed)' }}>
          格式与命令行共用一份：工程按「工程编号」、单位按名称、人员按「姓名 + 证件编号」、
          部位按「1#楼/三层/东侧」路径匹配，<strong>留空即不改</strong>。
          大批量录入建议直接给 agent：
          <span className="mono"> urbsafe-cli.exe --import 文件.json --dry-run</span>
        </p>

        {ioMsg ? <div className="notice">{ioMsg}</div> : null}

        <Field label="① 导出（当前库全部工程，含已归档）">
          <textarea
            className="textarea mono"
            style={{ minHeight: 140 }}
            value={ioExport}
            readOnly
            onFocus={(e) => e.currentTarget.select()}
            aria-label="导出的 JSON"
          />
        </Field>
        <div className="filters">
          <Button variant="secondary" onClick={() => void onExportFile()}>写入 exports 文件夹</Button>
          <Button
            variant="quiet"
            onClick={() => {
              void navigator.clipboard
                .writeText(ioExport)
                .then(() => setIoMsg('已复制到剪贴板'))
                .catch(() => setIoMsg('复制失败，可手动全选复制'));
            }}
          >
            复制 JSON
          </Button>
        </div>

        <Field label="② 从 Excel 导入（人员 / 班组 / 参建单位）">
          <div className="filters filters--wrap">
            <label className="btn btn-secondary">
              <span>选择 .xlsx 文件</span>
              <input
                type="file"
                accept=".xlsx"
                style={{ display: 'none' }}
                aria-label="选择 Excel 文件"
                onChange={(e) => {
                  void onPickXlsx(e.target.files?.[0] ?? null);
                  e.target.value = '';
                }}
              />
            </label>
            <Button variant="quiet" onClick={() => void onSaveTemplate()}>
              下载导入模板
            </Button>
            <div style={{ flex: 1 }} />
            <Button variant="secondary" onClick={() => void onRunXlsx(true)} disabled={!xlsxBytes}>
              试运行
            </Button>
            <Button variant="primary" onClick={() => void onRunXlsx(false)} disabled={!xlsxBytes}>
              执行导入
            </Button>
          </div>
          {xlsxName ? (
            <div className="list-meta" style={{ marginTop: 'var(--space-2)' }}>
              {xlsxName}
            </div>
          ) : null}
        </Field>

        <Field label="③ 从 Excel 导入危大工程台账（基础数据 · 危大工程）">
          <HazardImportField onDone={onHazardImported} onError={onError} />
        </Field>

        <Field label="④ 导入（粘贴 JSON，先在库里匹配，再决定新建或更新）">
          <textarea
            className="textarea mono"
            style={{ minHeight: 160 }}
            value={ioInput}
            onChange={(e) => setIoInput(e.target.value)}
            placeholder={'{\n  "projects": [\n    { "code": "DZ-2026-017", "orgs": [ { "name": "中国五冶集团" } ] }\n  ]\n}'}
            aria-label="待导入的 JSON"
          />
        </Field>

        {ioReport ? (
          <div ref={ioReportRef}>
            <div className="card-head">
              <span className="card-title">
                {ioReport.dryRun ? '试运行结果（未写入）' : '导入结果'}
              </span>
            </div>
            {[
              ['工程', ioReport.projectsCreated, ioReport.projectsUpdated],
              ['参建单位', ioReport.orgsCreated, ioReport.orgsUpdated],
              ['人员', ioReport.personsCreated, ioReport.personsUpdated],
              ['作业班组', ioReport.crewsCreated, ioReport.crewsUpdated],
              ['部位', ioReport.locationsCreated, ioReport.locationsMatched],
            ].map(([label, created, updated]) => (
              <div
                key={String(label)}
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  gap: 'var(--space-3)',
                  minHeight: 44,
                  borderBottom: '1px solid var(--fill-tertiary)',
                }}
              >
                <span style={{ color: 'var(--label-secondary)' }}>{label}</span>
                <div style={{ flex: 1 }} />
                <span>新建 {created}</span>
                <span style={{ color: 'var(--label-secondary)' }}>
                  更新/命中 {updated}
                </span>
              </div>
            ))}
            {ioReport.errors.length > 0 ? (
              <div className="notice" style={{ marginTop: 'var(--space-3)' }}>
                <strong>有 {ioReport.errors.length} 处需要注意</strong>
                <div className="stack" style={{ marginTop: 'var(--space-2)' }}>
                  {ioReport.errors.map((msg, i) => (
                    <span key={i} style={{ fontSize: 'var(--text-footnote)' }}>{msg}</span>
                  ))}
                </div>
              </div>
            ) : null}
          </div>
        ) : null}
      </div>
    </Sheet>
  );
}
