import { useCallback, useEffect, useRef, useState } from 'react';
import { api, isTauri } from '@/core/api';
import type {
  UpdateApplyResult,
  UpdateDownloadResult,
  UpdateInfo,
  UpdateProgress,
} from '@/core/types';
import { Button, Sheet } from './index';

/* 标题栏「检查更新」
   - 外观：24×24 命中区（与主题色轮同规格，标题栏只有 38px 高，装不下 44 的方块）
   - 启动 3 秒后静默查一次，**只点亮红点不弹窗**：天天开软件的人不该每次被弹一次
   - 点按钮才开面板；有新版给「下载更新包」，Rust 侧边下边发进度事件，这里画进度条
   - 下载完自动弹出结果，给「立即更新并重启」：解压覆盖程序目录（data\ 不动），
     旧 exe 改名留档，替换完自动重启进新版本 */

const REPO_URL = 'https://github.com/officialscholar/UrbanSafe/releases';
const SOURCE_URL = 'https://github.com/officialscholar/UrbanSafe';
const LICENSE_URL = 'https://github.com/officialscholar/UrbanSafe/blob/main/LICENSE';

type Phase = 'idle' | 'checking' | 'done' | 'error';
type DL = 'idle' | 'busy' | 'done' | 'error';

const fmtSize = (n?: number | null): string => {
  if (!n || n <= 0) return '';
  return n >= 1024 * 1024 ? `${(n / 1024 / 1024).toFixed(1)} MB` : `${Math.max(1, Math.round(n / 1024))} KB`;
};

/** ISO → 本地日期 `2026-12-19`（不自己按字符串切，跨时区会差一天） */
const fmtDate = (iso?: string): string => {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
};

/**
 * Release 正文是 markdown，这里只做「去掉记号、保留换行」的轻量清洗：
 * 粗体星号、标题井号、反引号、链接换成纯文字，列表项换成圆点。
 * 上完整 markdown 渲染没必要——更新说明就那么几行，字读清楚最要紧。
 */
const plainNotes = (s?: string): string =>
  (s ?? '')
    .replace(/^#{1,6}\s*/gm, '')
    .replace(/\*\*(.+?)\*\*/g, '$1')
    .replace(/`([^`]+)`/g, '$1')
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    .replace(/^\s*[-*]\s+/gm, '• ')
    .replace(/\n{3,}/g, '\n\n')
    .trim();

export function UpdateCheck() {
  const [open, setOpen] = useState(false);
  const [phase, setPhase] = useState<Phase>('idle');
  const [info, setInfo] = useState<UpdateInfo | null>(null);
  const [error, setError] = useState('');
  const [dl, setDl] = useState<DL>('idle');
  const [saved, setSaved] = useState<UpdateDownloadResult | null>(null);
  const [dlError, setDlError] = useState('');
  const [progress, setProgress] = useState<UpdateProgress | null>(null);
  const [applying, setApplying] = useState(false);
  const [applied, setApplied] = useState<UpdateApplyResult | null>(null);
  const [applyError, setApplyError] = useState('');
  const [restarting, setRestarting] = useState(false);
  const silent = useRef(false);

  const run = useCallback(async (showSheet: boolean) => {
    setPhase('checking');
    setError('');
    setDl('idle');
    setSaved(null);
    setDlError('');
    setProgress(null);
    setApplied(null);
    setApplyError('');
    setRestarting(false);
    if (showSheet) setOpen(true);
    try {
      const r = await api.updateCheck();
      setInfo(r);
      setPhase('done');
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
      setPhase('error');
    }
  }, []);

  // 启动后静默查一次（仅桌面端）：有新版就带红点，不打扰
  useEffect(() => {
    if (!isTauri() || silent.current) return;
    silent.current = true;
    const t = window.setTimeout(() => void run(false), 3000);
    return () => window.clearTimeout(t);
  }, [run]);

  // 下载期间监听 Rust 侧进度事件（非 Tauri 环境没有这个模块，动态引入免报错）
  useEffect(() => {
    if (!isTauri() || dl !== 'busy') return;
    let off: (() => void) | undefined;
    let dead = false;
    void import('@tauri-apps/api/event').then(async ({ listen }) => {
      const un = await listen<UpdateProgress>('update-progress', (e) => setProgress(e.payload));
      if (dead) un();
      else off = un;
    });
    return () => {
      dead = true;
      off?.();
    };
  }, [dl]);

  const download = async () => {
    if (!info?.asset_url || !info.asset_name) return;
    setDl('busy');
    setDlError('');
    setProgress(null);
    setApplied(null);
    setApplyError('');
    setOpen(true);
    try {
      const r = await api.updateDownload(info.asset_url, info.asset_name);
      setSaved(r);
      setDl('done');
      // 下完自动把面板拉到最前：用户可能已经切到别的工具去了
      setOpen(true);
    } catch (e) {
      setDlError(e instanceof Error ? e.message : String(e));
      setDl('error');
    }
  };

  const applyUpdate = async () => {
    const name = saved?.name || info?.asset_name;
    if (!name) return;
    setApplying(true);
    setApplyError('');
    try {
      const r = await api.updateApply(name);
      setApplied(r);
      const exeFailed = r.failed.some((f) => f.startsWith('UrbanSafe.exe'));
      if (exeFailed) {
        setApplyError('主程序没能替换，请看下面的失败清单');
        setApplying(false);
        return;
      }
      // exe 已经换成新文件，重启即进新版本；留 900ms 让「正在重启」先画出来
      setRestarting(true);
      window.setTimeout(() => void api.updateRestart(), 900);
    } catch (e) {
      setApplyError(e instanceof Error ? e.message : String(e));
      setApplying(false);
    }
  };

  const pct =
    progress && progress.total > 0
      ? Math.min(100, Math.round((progress.done / progress.total) * 100))
      : null;
  const fresh = info?.has_update === true;
  const busy = phase === 'checking';
  const label = fresh ? `有新版本 ${info?.latest}（当前 ${info?.current}）` : '检查更新';
  const installing = applying || restarting;

  const foot = () => {
    if (phase === 'error') {
      return (
        <>
          <Button variant="secondary" onClick={() => void api.openUrl(REPO_URL)}>
            发布页
          </Button>
          <Button variant="primary" onClick={() => void run(true)}>
            重试
          </Button>
        </>
      );
    }
    if (phase !== 'done' || !fresh) {
      return (
        <>
          <Button variant="secondary" onClick={() => void api.openUrl(info?.page_url || REPO_URL)}>
            发布页
          </Button>
          <Button variant="primary" onClick={() => setOpen(false)}>
            好
          </Button>
        </>
      );
    }
    if (installing) {
      return (
        <Button variant="primary" disabled>
          {restarting ? '正在重启…' : '正在替换程序文件…'}
        </Button>
      );
    }
    if (dl === 'done') {
      return (
        <>
          <Button variant="quiet" onClick={() => setOpen(false)}>
            稍后
          </Button>
          <Button variant="primary" onClick={() => void applyUpdate()}>
            立即更新并重启
          </Button>
        </>
      );
    }
    return (
      <>
        <Button variant="secondary" onClick={() => void api.openUrl(info?.page_url || REPO_URL)}>
          发布页
        </Button>
        <Button variant="quiet" onClick={() => setOpen(false)}>
          稍后
        </Button>
        <Button
          variant="primary"
          disabled={dl === 'busy' || !info?.asset_url}
          onClick={() => void download()}
        >
          {dl === 'busy'
            ? `下载中${pct != null ? ` ${pct}%` : '…'}`
            : `下载更新包${fmtSize(info?.asset_size) ? `（${fmtSize(info?.asset_size)}）` : ''}`}
        </Button>
      </>
    );
  };

  return (
    <>
      <button
        type="button"
        className="update-btn"
        aria-label={label}
        title={label}
        onClick={() => void run(true)}
      >
        <svg width="13" height="13" viewBox="0 0 16 16" fill="none" aria-hidden="true">
          <path
            d="M13.1 6.6a5.3 5.3 0 1 0 .15 2.9"
            stroke="currentColor"
            strokeWidth="1.4"
            strokeLinecap="round"
          />
          <path
            d="M13.3 3.4v3.3H10"
            stroke="currentColor"
            strokeWidth="1.4"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        </svg>
        {fresh ? <span className="update-badge" aria-hidden="true" /> : null}
      </button>

      {open ? (
        <Sheet title="软件更新" onClose={() => (installing ? undefined : setOpen(false))} footer={foot()}>
          {busy ? (
            <div className="update-row">
              <span className="update-spin" aria-hidden="true" />
              <span>正在检查更新…</span>
            </div>
          ) : phase === 'error' ? (
            <div className="update-row is-error">
              <span aria-hidden="true">⚠️</span>
              <span>{error}</span>
            </div>
          ) : info ? (
            <>
              <div className="update-vers">
                <span className="update-chip">当前 {info.current}</span>
                <span className="update-arrow" aria-hidden="true">
                  →
                </span>
                <span className={`update-chip${fresh ? ' is-new' : ''}`}>
                  最新 {info.latest ?? '—'}
                </span>
              </div>
              {info.published_at && fresh ? (
                <div className="update-meta">发布于 {fmtDate(info.published_at)}</div>
              ) : null}
              {fresh ? (
                <>
                  {info.notes ? <div className="update-notes">{plainNotes(info.notes)}</div> : null}

                  {dl === 'busy' || (dl === 'done' && progress) ? (
                    <div className="update-prog">
                      <div
                        className={`update-prog-bar${pct == null ? ' is-indet' : ''}`}
                        role="progressbar"
                        aria-label="更新包下载进度"
                        aria-valuemin={0}
                        aria-valuemax={100}
                        aria-valuenow={pct ?? undefined}
                      >
                        <span style={pct == null ? undefined : { width: `${pct}%` }} />
                      </div>
                      <div className="update-prog-num">
                        {pct != null ? `${pct}%` : '下载中…'}
                        {progress && progress.done > 0 ? (
                          <span className="update-meta-inline">
                            {fmtSize(progress.done)}
                            {progress.total > 0 ? ` / ${fmtSize(progress.total)}` : ''}
                          </span>
                        ) : null}
                      </div>
                    </div>
                  ) : null}

                  {restarting ? (
                    <div className="update-row">
                      <span className="update-spin" aria-hidden="true" />
                      <span>程序文件已替换，正在重启…</span>
                    </div>
                  ) : null}

                  {applying ? (
                    <div className="update-row">
                      <span className="update-spin" aria-hidden="true" />
                      <span>正在解压并覆盖程序文件（data 数据目录不会动）…</span>
                    </div>
                  ) : null}

                  {applied && !restarting ? (
                    <div className="update-done">
                      <div className="update-done-head">
                        已更新 {applied.applied} 个文件
                        {applied.exeBackup ? '，旧程序已留档' : ''}
                      </div>
                      {applied.failed.length ? (
                        <div className="update-fail">
                          <div>以下文件没换成功（多半是被占用，不影响主程序）：</div>
                          {applied.failed.map((f) => (
                            <div key={f} className="update-path">
                              · {f}
                            </div>
                          ))}
                        </div>
                      ) : null}
                      {applied.exeBackup ? (
                        <div className="update-meta">
                          旧程序：{applied.exeBackup}（想退回旧版就把它改回 UrbanSafe.exe）
                        </div>
                      ) : null}
                      <div className="update-meta">关闭程序后重新打开即为新版本。</div>
                    </div>
                  ) : null}

                  {dl === 'done' && !applied && !applying ? (
                    <div className="update-done">
                      <div className="update-done-head">更新包已下载，可以一键更新</div>
                      <div className="update-path">{saved?.path}</div>
                      <div className="update-meta">
                        点「立即更新并重启」：先替换程序文件，再自动重启进入新版本；data
                        数据目录（库、照片、导出）不会被覆盖。替换前会留一份旧程序副本，可随时回滚。
                      </div>
                      <Button size="sm" variant="secondary" onClick={() => void api.revealFile(saved?.path ?? '')}>
                        打开所在文件夹
                      </Button>
                    </div>
                  ) : null}

                  {applyError ? (
                    <div className="update-row is-error">
                      <span aria-hidden="true">⚠️</span>
                      <span>{applyError}</span>
                    </div>
                  ) : null}

                  {dl === 'error' ? (
                    <div className="update-row is-error">
                      <span aria-hidden="true">⚠️</span>
                      <span>{dlError}</span>
                    </div>
                  ) : null}
                </>
              ) : (
                <div className="update-meta">{info.note ?? '当前已是最新版本。'}</div>
              )}
            </>
          ) : null}

          {/* AGPL 第 5 条要求交互界面显示「适当法律告示」：版权、无担保、许可类型与副本获取方式。
              放在面板底部常驻，不随检查结果变化——查不到网也该看得到。 */}
          <div className="update-legal">
            <div>
              UrbanSafe {info?.current ?? ''} · AGPL-3.0-or-later · © 2026 UrbanSafe contributors
            </div>
            <div>本程序按 AGPL-3.0 提供，不附带任何担保（NO WARRANTY）。</div>
            <div className="update-legal-links">
              <button type="button" className="update-legal-link" onClick={() => void api.openUrl(SOURCE_URL)}>
                源码仓库
              </button>
              <button type="button" className="update-legal-link" onClick={() => void api.openUrl(LICENSE_URL)}>
                查看许可证
              </button>
            </div>
          </div>
        </Sheet>
      ) : null}
    </>
  );
}