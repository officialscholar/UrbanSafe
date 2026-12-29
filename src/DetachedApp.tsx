/**
 * 独立工具窗口：导航里把一个工具「拖出宿主」后，就用这个页面在另一个窗口里画它。
 *
 * 与主窗口的关系：
 *   · 同一个前端 bundle，只多一个 `?detach=<工具 id>`（label 由宿主取 `tool-*`）；
 *   · 数据、插件、导出全走同一套底座命令，所以功能与导航里一模一样；
 *   · 外壳只剩一条标题栏（外观/更新那组不重复出现）和工具页本身——没有侧栏；
 *   · 关掉这个窗口由宿主侧广播 `tool-window-closed`，主窗口把工具收回导航并叫到前面。
 */
import { useCallback, useEffect, useMemo, useState } from 'react';
import { api, isTauri } from '@/core/api';
import type { Bootstrap, ToolManifest } from '@/core/types';
import { toolComponents } from '@/tools/registry';
import { Empty } from '@/ui';
import { ErrorBoundary } from '@/ui/ErrorBoundary';
import { TitleBar } from '@/ui/TitleBar';
import { loadPlugins, type LoadedPlugin } from '@/plugins/loader';
import { PluginHost } from '@/plugins/PluginHost';

/** 当前窗口是不是「拖出来的工具窗口」；是就返回工具 id */
export function detachedToolId(): string | null {
  const raw = new URLSearchParams(window.location.search).get('detach');
  return raw && raw.trim() ? raw.trim() : null;
}

export function DetachedApp({ toolId }: { toolId: string }) {
  const [boot, setBoot] = useState<Bootstrap | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [plugins, setPlugins] = useState<LoadedPlugin[]>([]);
  /** 外部（宿主窗口 / 别的工具窗口 / CLI）改过库就 +1，让这一页重挂一次重拉数据 */
  const [dataEpoch, setDataEpoch] = useState(0);

  useEffect(() => {
    api
      .bootstrap()
      .then(setBoot)
      .catch((e) => setError(String(e)));
  }, []);

  useEffect(() => {
    if (!isTauri()) return;
    let alive = true;
    loadPlugins()
      .then((r) => alive && setPlugins(r.items))
      .catch(() => undefined);
    return () => {
      alive = false;
    };
  }, []);

  const reloadBoot = useCallback(async () => {
    try {
      setBoot(await api.bootstrap());
      setError(null);
    } catch (e) {
      setError(String(e));
    }
  }, []);

  /* 几个窗口同时开着时，谁写了库都该让对方看见：
     和主窗口同一套判据（`PRAGMA data_version` 只在别的连接写过库时才变），
     正在输入就先忍着，手离开输入框再刷，不打断正在填的那一行。 */
  useEffect(() => {
    if (!isTauri()) return;
    let last = 0;
    let pending = false;
    let alive = true;
    const check = async () => {
      const version = await api.dbVersion().catch(() => 0);
      if (!alive || !version) return;
      if (!last) {
        last = version;
        return;
      }
      if (version === last && !pending) return;
      const el = document.activeElement as HTMLElement | null;
      const typing =
        !!el && (el.isContentEditable || ['INPUT', 'TEXTAREA', 'SELECT'].includes(el.tagName));
      if (typing) {
        pending = true;
        return;
      }
      pending = false;
      last = version;
      setDataEpoch((n) => n + 1);
      void reloadBoot();
    };
    const tick = () => {
      if (document.visibilityState === 'visible') void check();
    };
    const timer = window.setInterval(tick, 4000);
    window.addEventListener('focus', tick);
    void check();
    return () => {
      alive = false;
      window.clearInterval(timer);
      window.removeEventListener('focus', tick);
    };
  }, [reloadBoot]);

  const pluginTools = useMemo<ToolManifest[]>(
    () =>
      plugins.map((p) => ({
        id: `plugin:${p.manifest.id}`,
        name: p.manifest.name,
        group: p.manifest.group || '插件',
        icon: p.manifest.icon || '▣',
        description: p.manifest.description,
        version: p.manifest.version,
        status: 'ready' as const,
        plugin: true,
      })),
    [plugins],
  );

  const allTools = useMemo<ToolManifest[]>(
    () => [...(boot?.tools ?? []), ...pluginTools],
    [boot, pluginTools],
  );

  /** 工具页里点别的工具（比如插件里的「去基础数据」）：再开一个独立窗口，别把当前这页顶掉 */
  const openTool = useCallback(
    (id: string) => {
      if (id === toolId) return;
      const target = allTools.find((t) => t.id === id);
      void api
        .toolWindowOpen(id, `UrbanSafe · ${target?.name ?? id}`)
        .catch(() => undefined);
    },
    [toolId, allTools],
  );

  const active = allTools.find((t) => t.id === toolId) ?? null;
  const ToolImpl = toolComponents[toolId];
  const plugin = plugins.find((p) => `plugin:${p.manifest.id}` === toolId) ?? null;

  return (
    <div className="shell shell--detached">
      <TitleBar title={active ? `UrbanSafe · ${active.name}` : 'UrbanSafe'} lead={false} />
      <main className="workspace">
        <div className="canvas">
          <div className="page-slide" key={`${toolId}#${dataEpoch}`}>
            {error ? (
              <div className="canvas-inner">
                <div className="notice">
                  <span>
                    <strong>启动失败：</strong>
                    {error}
                  </span>
                </div>
              </div>
            ) : !boot ? (
              <div className="canvas-inner">
                <div className="card">正在加载数据底座…</div>
              </div>
            ) : plugin ? (
              <ErrorBoundary key={`${toolId}#${dataEpoch}`}>
                <PluginHost
                  plugin={plugin}
                  project={boot.project}
                  openTool={openTool}
                  reloadBoot={reloadBoot}
                />
              </ErrorBoundary>
            ) : ToolImpl ? (
              <ErrorBoundary key={`${toolId}#${dataEpoch}`}>
                <ToolImpl ctx={{ project: boot.project, tools: allTools, openTool, reloadBoot }} />
              </ErrorBoundary>
            ) : (
              <div className="canvas-inner">
                <div className="card">
                  <Empty
                    title={`「${toolId}」找不到对应的界面模块`}
                    hint="插件可能被停用或改名了：关掉这个窗口，工具会回到主窗口的导航里。"
                  />
                </div>
              </div>
            )}
          </div>
        </div>
      </main>
    </div>
  );
}
