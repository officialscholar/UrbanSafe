import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { isTauri } from '@/core/api';
import { THEMES, getTheme, setTheme, subscribeTheme } from '@/core/theme';
import { UpdateCheck } from './UpdateCheck';

/* 自绘标题栏（macOS 风格交通灯）
   - 窗口在 tauri.conf.json 里设成 decorations: false，系统标题栏不再显示
   - 整条是拖动区（data-tauri-drag-region），双击放大 / 还原由 webview 自己处理
   - 右侧三个圆点：关 / 最小化 / 最大化，颜色和直径按 macOS 的 12pt 交通灯做
   - 左侧一个同规格圆点做外观切换（浅色 / 深色 / 彩色），点开是小菜单
   - 浏览器预览里既没有窗口 API，也不该出现这些点，直接不渲染 */

type WinLike = {
  minimize: () => Promise<void>;
  toggleMaximize: () => Promise<void>;
  close: () => Promise<void>;
};

async function currentWindow(): Promise<WinLike> {
  const { getCurrentWindow } = await import('@tauri-apps/api/window');
  return getCurrentWindow() as unknown as WinLike;
}

/** 外观切换：12px 圆点（和右侧交通灯同规格），点开是三条外观选项 */
function ThemeSwitch() {
  const theme = useSyncExternalStore(subscribeTheme, getTheme, getTheme);
  const [open, setOpen] = useState(false);
  const boxRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      if (!boxRef.current?.contains(e.target as Node)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpen(false);
    };
    document.addEventListener('mousedown', onDown);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onDown);
      document.removeEventListener('keydown', onKey);
    };
  }, [open]);

  const active = THEMES.find((t) => t.id === theme) ?? THEMES[0];

  return (
    <div className="theme-switch" ref={boxRef}>
      <button
        type="button"
        className="theme-dot"
        aria-haspopup="menu"
        aria-expanded={open}
        aria-label={`切换外观，当前${active.label}`}
        title={`外观：${active.label}`}
        onClick={() => setOpen((v) => !v)}
      />
      {open ? (
        <div className="theme-menu" role="menu" aria-label="外观">
          {THEMES.map((t) => (
            <button
              key={t.id}
              type="button"
              role="menuitemradio"
              aria-checked={t.id === theme}
              className={`theme-item${t.id === theme ? ' is-active' : ''}`}
              onClick={() => {
                setTheme(t.id);
                setOpen(false);
              }}
            >
              <span className={`theme-swatch theme-swatch--${t.id}`} aria-hidden="true" />
              <span className="theme-item-label">{t.label}</span>
              <span className="theme-check" aria-hidden="true">
                {t.id === theme ? '✓' : ''}
              </span>
            </button>
          ))}
        </div>
      ) : null}
    </div>
  );
}

/**
 * @param lead 左边那一组「外观切换 + 检查更新」要不要显示。
 *   独立窗口里关掉：换外观只影响这一个窗口，反而让人以为整个软件都变了；
 *   检查更新也不该在几个窗口里各查一次。交通灯始终保留。
 */
export function TitleBar({ title = 'UrbanSafe', lead = true }: { title?: string; lead?: boolean }) {
  const tauri = isTauri();
  const [maximized, setMaximized] = useState(false);

  useEffect(() => {
    if (!tauri) return;
    let unlisten: (() => void) | undefined;
    let alive = true;
    void (async () => {
      const { getCurrentWindow } = await import('@tauri-apps/api/window');
      const w = getCurrentWindow();
      const sync = () => {
        void w.isMaximized().then((v) => alive && setMaximized(v));
      };
      sync();
      unlisten = await w.onResized(sync);
    })();
    return () => {
      alive = false;
      unlisten?.();
      };
  }, [tauri]);

  const run = async (action: (w: WinLike) => Promise<void>) => {
    if (!tauri) return;
    const w = await currentWindow();
    await action(w);
  };

  if (!tauri) return null;

  return (
    <div className="titlebar" data-tauri-drag-region>
      <div className="titlebar-lead" data-tauri-drag-region>
        {lead ? (
          <>
            <ThemeSwitch />
            <UpdateCheck />
          </>
        ) : null}
      </div>
      <div className="titlebar-title" data-tauri-drag-region>
        {title}
      </div>
      <div className="traffic-lights">
        <button
          type="button"
          className="traffic close"
          aria-label="关闭窗口"
          title="关闭"
          onClick={() => void run((w) => w.close())}
        />
        <button
          type="button"
          className="traffic min"
          aria-label="最小化窗口"
          title="最小化"
          onClick={() => void run((w) => w.minimize())}
        />
        <button
          type="button"
          className="traffic max"
          aria-label={maximized ? '还原窗口' : '最大化窗口'}
          title={maximized ? '还原' : '最大化'}
          onClick={() => void run((w) => w.toggleMaximize())}
        />
      </div>
    </div>
  );
}