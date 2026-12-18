import { useCallback, useEffect, useState } from 'react';
import { api, isTauri } from '@/core/api';
import type { BackupInfo } from '@/core/types';
import { Button, Empty, Sheet } from '@/ui';

/* 数据备份：手动备份、按份恢复、压缩数据库。
   不做常驻提示条，动作结果只在卡片右上角留一行小字。 */

const pad = (n: number, len = 2) => String(n).padStart(len, '0');

/** 备份文件名用的本地时间：20261212-153012 */
function fileStamp(): string {
  const d = new Date();
  return (
    `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}-` +
    `${pad(d.getHours())}${pad(d.getMinutes())}${pad(d.getSeconds())}`
  );
}

const KIND_LABEL: Record<string, string> = {
  daily: '自动',
  beforeRestore: '恢复前',
  preMigrate: '升级前',
};

function fmtBytes(n: number): string {
  if (!n) return '0 B';
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(0)} KB`;
  return `${(n / 1024 / 1024).toFixed(2)} MB`;
}

function fmtTime(ms: number): string {
  if (!ms) return '—';
  const d = new Date(ms);
  return (
    `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ` +
    `${pad(d.getHours())}:${pad(d.getMinutes())}`
  );
}

export default function BackupTool() {
  const [info, setInfo] = useState<BackupInfo | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<string | null>(null);
  /** 待确认恢复的备份名 */
  const [picking, setPicking] = useState<string | null>(null);
  const [restoring, setRestoring] = useState(false);

  const refresh = useCallback(async () => {
    try {
      setInfo(await api.backupInfo());
      setError(null);
    } catch (e) {
      setError(String(e));
    }
  }, []);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  const run = async (task: () => Promise<string>) => {
    if (busy) return;
    setBusy(true);
    setNote(null);
    try {
      setNote(await task());
      await refresh();
    } catch (e) {
      setError(String(e));
    } finally {
      setBusy(false);
    }
  };

  const backupNow = () =>
    run(async () => {
      const entry = await api.backupCreate(fileStamp());
      return `已备份 ${entry.name}（${fmtBytes(entry.bytes)}）`;
    });

  const openDir = () =>
    run(async () => {
      const dir = await api.backupOpenDir();
      return `已打开 ${dir}`;
    });

  const exportHome = () =>
    run(async () => {
      const dir = await api.backupExportHome(fileStamp());
      return `已另存到 ${dir}`;
    });

  const compact = () =>
    run(async () => {
      const freed = await api.dataVacuum();
      return freed > 0 ? `已压缩，回收 ${fmtBytes(freed)}` : '已压缩，没有可回收的空间';
    });

  const confirmRestore = async () => {
    if (!picking) return;
    setRestoring(true);
    try {
      await api.backupRestore(picking);
      // 程序会退出并重启，界面停留在这行提示就够了
      setNote(`正在用 ${picking} 恢复并重启…`);
      await api.appRestart();
    } catch (e) {
      setError(String(e));
      setRestoring(false);
      setPicking(null);
    }
  };

  return (
    <div className="canvas-inner">
      {!isTauri() ? (
        <div className="notice">
          <span>浏览器预览没有本地数据库，备份与恢复只在桌面端可用。</span>
        </div>
      ) : null}

      <div className="card">
        <div className="card-head">
          <span className="card-title">当前数据库</span>
          <div style={{ flex: 1 }} />
          {note ? <span className="card-hint">{note}</span> : null}
        </div>

        <div className="backup-path" title={info?.dbPath ?? ''}>
          {info?.dbPath ?? '读取中…'}
        </div>

        <div className="backup-stats">
          <div className="backup-stat">
            <span className="backup-stat-label">数据库</span>
            <span className="backup-stat-value">{fmtBytes(info?.dbBytes ?? 0)}</span>
          </div>
          <div className="backup-stat">
            <span className="backup-stat-label">照片文件</span>
            <span className="backup-stat-value">
              {fmtBytes(info?.photoBytes ?? 0)}
              <span className="backup-stat-sub"> · {info?.photoCount ?? 0} 张</span>
            </span>
          </div>
          <div className="backup-stat">
            <span className="backup-stat-label">备份份数</span>
            <span className="backup-stat-value">{info?.backups.length ?? 0}</span>
          </div>
          <div className="backup-stat" title="备份目录里共用的一份照片仓库，恢复备份时用它补回缺失照片">
            <span className="backup-stat-label">照片仓库</span>
            <span className="backup-stat-value">
              {fmtBytes(info?.mediaBytes ?? 0)}
              <span className="backup-stat-sub"> · {info?.mediaCount ?? 0} 张</span>
            </span>
          </div>
        </div>

        <div className="backup-actions">
          <Button variant="primary" onClick={() => void backupNow()} disabled={busy}>
            立即备份
          </Button>
          <Button onClick={() => void exportHome()} disabled={busy}>
            另存到「文档」
          </Button>
          <Button onClick={() => void openDir()} disabled={busy}>
            打开备份文件夹
          </Button>
          <Button onClick={() => void compact()} disabled={busy}>
            压缩数据库
          </Button>
        </div>

        <p className="backup-foot">
          备份包含数据库与照片：新照片会增量补进备份目录的照片仓库，恢复时自动补回。
          「另存到文档」是完整副本（库 + 照片），可拷到 U 盘或换电脑使用。
        </p>
      </div>

      <div className="card">
        <div className="card-head">
          <span className="card-title">备份记录</span>
          <span className="card-hint">手动保留 20 份 · 每日自动保留 7 份</span>
        </div>

        {info && info.backups.length === 0 ? (
          <Empty icon="⤓" title="还没有备份" hint="每天首次启动会自动存一份" />
        ) : (
          <div className="backup-list">
            {info?.backups.map((b) => (
              <div className="backup-row" key={b.name}>
                <span className="backup-row-time">{fmtTime(b.createdMs)}</span>
                <span className="backup-row-name" title={b.name}>
                  {KIND_LABEL[b.kind] ? (
                    <span className="backup-tag">{KIND_LABEL[b.kind]}</span>
                  ) : null}
                  {b.name}
                </span>
                <span className="backup-row-size">{fmtBytes(b.bytes)}</span>
                <button
                  type="button"
                  className="btn btn-secondary btn-sm"
                  onClick={() => setPicking(b.name)}
                  aria-label={`用 ${b.name} 恢复`}
                >
                  恢复
                </button>
              </div>
            ))}
          </div>
        )}
      </div>

      {error ? (
        <div className="notice notice--error">
          <span>{error}</span>
        </div>
      ) : null}

      {picking ? (
        <Sheet
          title="恢复备份"
          onClose={() => (restoring ? undefined : setPicking(null))}
          footer={
            <>
              <Button variant="secondary" onClick={() => setPicking(null)} disabled={restoring}>
                取消
              </Button>
              <Button variant="danger" onClick={() => void confirmRestore()} disabled={restoring}>
                {restoring ? '正在恢复…' : '覆盖当前数据并重启'}
              </Button>
            </>
          }
        >
          <p style={{ margin: 0, lineHeight: 1.6 }}>
            将用 <strong>{picking}</strong> 覆盖当前数据库，程序随后自动重启。
          </p>
          <p style={{ margin: '8px 0 0', color: 'var(--label-secondary)' }}>
            现在的库会先存成一份 before-restore 备份，恢复错了还能再换回来。
          </p>
        </Sheet>
      ) : null}
    </div>
  );
}