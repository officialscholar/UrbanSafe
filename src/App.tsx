import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { CSSProperties } from 'react';
import { api, isTauri } from '@/core/api';
import type { Bootstrap, ToolManifest } from '@/core/types';
import { toolComponents } from '@/tools/registry';
import { Empty } from '@/ui';
import { ErrorBoundary } from '@/ui/ErrorBoundary';
import { TitleBar } from '@/ui/TitleBar';
import { loadPlugins, type LoadedPlugin } from '@/plugins/loader';
import { PluginHost } from '@/plugins/PluginHost';

/** 侧栏固定顺序：工作台 → 安全检查 →（插件组）→ 数据底座 */
const GROUP_ORDER = ['工作台', '安全检查', '数据底座'];

function groupRank(name: string, pluginGroups: string[]): number {
  if (name === '数据底座') return 1000;
  const i = GROUP_ORDER.indexOf(name);
  if (i >= 0) return i;
  const j = pluginGroups.indexOf(name);
  return 10 + (j < 0 ? 999 : j);
}

export default function App() {
  const [boot, setBoot] = useState<Bootstrap | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [activeId, setActiveIdState] = useState(
    () => window.location.hash.replace(/^#/, '').split('/')[0] || 'overview',
  );
  /** 页面切换方向：1 往左滑（去后面的工具），-1 往右滑；按导航顺序算 */
  const [dir, setDir] = useState(1);
  const canvasRef = useRef<HTMLDivElement | null>(null);
  /** 导航里的滑动指示块：跟着当前工具走，切换时滑过去而不是闪一下 */
  const navListRef = useRef<HTMLDivElement | null>(null);
  const navItemRefs = useRef(new Map<string, HTMLButtonElement>());
  const [navMark, setNavMark] = useState<{ top: number; height: number } | null>(null);
  /** 启动自愈提示（库损坏后已用备份顶上之类），关掉就不再显示 */
  const [startupNote, setStartupNote] = useState<string | null>(null);
  /** 外部（CLI / agent）改过库时 +1：让当前工具页重挂载一次，重新拉数据 */
  const [dataEpoch, setDataEpoch] = useState(0);
  /** 从 plugins\ 目录扫出来的插件（每个文件夹算一个工具） */
  const [plugins, setPlugins] = useState<LoadedPlugin[]>([]);
  const [pluginNote, setPluginNote] = useState<string | null>(null);
  /** 已经拖出宿主的工具：工具 id → 窗口 label（关窗时从这里摘掉，工具收回导航） */
  const [detached, setDetached] = useState<Record<string, string>>({});
  const detachedRef = useRef<Record<string, string>>({});
  detachedRef.current = detached;
  /** 拖出 / 收回时的一句说明，别让页面「莫名其妙少了一个工具」 */
  const [detachNote, setDetachNote] = useState<string | null>(null);
  /** 正在把导航项往外拖：跟手的小卡片 + 落点提示；landing = 刚松手、正在化掉 */
  const [drag, setDrag] = useState<{
    id: string;
    name: string;
    icon: string;
    x: number;
    y: number;
    armed: boolean;
    landing: boolean;
  } | null>(null);
  const dragRef = useRef<{
    id: string;
    sx: number;
    sy: number;
    x: number;
    y: number;
    armed: boolean;
  } | null>(null);
  /** 拖完那一下会跟着来一次 click：压住它，免得刚拖出去又把页面切回这一页 */
  const suppressClickRef = useRef(0);
  /** 手势已经交棒给宿主（自由拖拽）：此后 DOM 的 move/up 一律不管，等宿主回话 */
  const nativeDragRef = useRef(false);
  const activeIdRef = useRef(activeId);
  activeIdRef.current = activeId;
  const sidebarRef = useRef<HTMLElement | null>(null);

  /* 这两个函数会作为 props 交给插件宿主，必须稳定：
     插件宿主的 effect 依赖它们，一旦每次渲染都换新引用，插件就会被反复重挂，
     插件内部状态（比如资料清单停在哪个分类）会被打回初始值。
     —— 最大化 / 缩放窗口会触发导航指示块重算 → App 重渲染，所以这不是小概率事件。 */
  const openTool = useCallback((id: string) => {
    setActiveIdState(id);
    window.location.hash = id;
  }, []);

  useEffect(() => {
    const onHashChange = () => {
      const id = window.location.hash.replace(/^#/, '').split('/')[0] || 'overview';
      setActiveIdState(id);
    };
    window.addEventListener('hashchange', onHashChange);
    return () => window.removeEventListener('hashchange', onHashChange);
  }, []);

  useEffect(() => {
    api
      .bootstrap()
      .then(setBoot)
      .catch((e) => setError(String(e)));
  }, []);

  useEffect(() => {
    if (boot?.notice) setStartupNote(boot.notice);
  }, [boot]);

  /* 每日首次启动自动备份：当天已备过后端会直接返回 null，不重复写盘。
     失败不打扰用户——库坏了有启动自检兜底，这里静默即可。 */
  useEffect(() => {
    if (!boot || !isTauri()) return;
    const d = new Date();
    const date = `${d.getFullYear()}${String(d.getMonth() + 1).padStart(2, '0')}${String(
      d.getDate(),
    ).padStart(2, '0')}`;
    api.backupDaily(date).catch(() => undefined);
  }, [boot]);

  /* 插件：扫 plugins\ 目录，把每个入口脚本加载进来。
     放进文件夹就在导航出现，不用重编 exe；坏插件只坏自己那一页，不拦启动。 */
  useEffect(() => {
    if (!isTauri()) return;
    let alive = true;
    loadPlugins()
      .then((r) => {
        if (!alive) return;
        setPlugins(r.items);
        const bad = [
          ...r.problems.map((p) => `${p.dir}：${p.message}`),
          ...r.items.filter((i) => i.error).map((i) => `${i.manifest.name}：${i.error}`),
        ];
        if (bad.length) {
          setPluginNote(
            `有 ${bad.length} 个插件没加载成功——${bad.slice(0, 3).join('；')}${
              bad.length > 3 ? ' …' : ''
            }`,
          );
        }
      })
      .catch(() => undefined);
    return () => {
      alive = false;
    };
  }, []);

  /* 工具独立窗口：启动时对齐一次（上一次运行拖出去的窗口已经不在了），
     之后靠宿主广播的 `tool-window-closed` 把工具收回导航——
     这就是「关掉独立窗口 = 回到宿主界面」的那一半。 */
  useEffect(() => {
    if (!isTauri()) return;
    let alive = true;
    api
      .toolWindowList()
      .then((list) => {
        if (!alive) return;
        const map: Record<string, string> = {};
        list.forEach((w) => {
          map[w.tool] = w.label;
        });
        setDetached(map);
      })
      .catch(() => undefined);

    let unlisten: (() => void) | undefined;
    let unlistenDrag: (() => void) | undefined;
    void (async () => {
      const { listen } = await import('@tauri-apps/api/event');
      // 自由拖拽的收尾：宿主按系统光标搬卡片、松手就地开窗，成败都从这条消息回来
      const un2 = await listen<{
        tool: string;
        name?: string;
        label: string | null;
        cancelled?: boolean;
        error?: string;
      }>('tool-drag-done', (ev) => {
        if (!alive) return;
        const p = ev.payload;
        nativeDragRef.current = false;
        dragRef.current = null;
        setDrag(null);
        suppressClickRef.current = Date.now() + 500;
        // 松手在侧栏那一带 = 放回原处，什么都不变
        if (p.cancelled) return;
        if (p.error) {
          setDetachNote(`拖出失败：${p.error}`);
          return;
        }
        if (!p.label) return;
        const label = p.label;
        setDetached((prev) => ({ ...prev, [p.tool]: label }));
        if (p.tool === activeIdRef.current) openTool('overview');
        setDetachNote(
          `「${p.name ?? '这个工具'}」已经在独立窗口里打开了：拖标题栏可以挪位置，关掉那个窗口它会回到这里。`,
        );
      });
      if (alive) unlistenDrag = un2;
      else un2();
      const un = await listen<string>('tool-window-closed', (ev) => {
        if (!alive) return;
        const label = ev.payload;
        const entry = Object.entries(detachedRef.current).find(([, l]) => l === label);
        if (!entry) return;
        const [toolId] = entry;
        setDetached((prev) => {
          const next = { ...prev };
          delete next[toolId];
          return next;
        });
        // 窗口关了就把工具重新显示在主窗口里，别让人再点一次导航
        setActiveIdState(toolId);
        window.location.hash = toolId;
        setDetachNote(null);
      });
      if (alive) unlisten = un;
      else un();
    })();
    return () => {
      alive = false;
      unlisten?.();
      unlistenDrag?.();
    };
  }, []);

  /** 把一个工具搬进独立窗口：宿主同时让位到总览，免得两处同时编辑同一页。
   *  给了落点（导航里松手的地方）就让窗口开在那儿——「拖到哪，就停在哪」。 */
  const detachTool = async (t: ToolManifest, at?: { x: number; y: number }) => {
    const title = `UrbanSafe · ${t.name}`;
    try {
      let label: string;
      if (at) {
        // 旧版本 exe 没有「按落点开窗」这条命令：退回默认位置的普通开窗，别让手势失灵
        label = await api
          .toolWindowOpenAt(t.id, title, at.x, at.y, window.innerWidth)
          .catch(() => api.toolWindowOpen(t.id, title));
      } else {
        label = await api.toolWindowOpen(t.id, title);
      }
      setDetached((prev) => ({ ...prev, [t.id]: label }));
      if (t.id === activeId) openTool('overview');
      setDetachNote(
        `「${t.name}」已经在独立窗口里打开了：拖标题栏可以挪位置，关掉那个窗口它会回到这里。`,
      );
    } catch (e) {
      setDetachNote(`拖出失败：${e instanceof Error ? e.message : String(e)}`);
    }
  };

  /** 松手落地：小卡片先「化掉」160ms，窗口同时在落点长出来——手势和结果对得上 */
  const dropHere = (t: ToolManifest, x: number, y: number) => {
    if (nativeDragRef.current) return;
    dragRef.current = null;
    suppressClickRef.current = Date.now() + 500;
    const px = Math.min(Math.max(x, 8), window.innerWidth - 40);
    const py = Math.min(Math.max(y, 8), window.innerHeight - 40);
    setDrag({ id: t.id, name: t.name, icon: t.icon, x: px, y: py, armed: true, landing: true });
    window.setTimeout(() => setDrag((cur) => (cur && cur.landing ? null : cur)), 170);
    void detachTool(t, { x: px, y: py });
  };

  /** 一越过侧栏就把手势交棒给宿主做「自由拖拽」：
   *  · 网页一旦把指针拖出窗口边界就收不到 move / up，DOM 卡片也会被窗口裁掉，
   *    所以卡片改由宿主按系统光标搬（能飞出宿主、能跨屏），松手就地开窗；
   *  · 交棒成功后撤掉 DOM 那张卡，避免两张卡叠在一起；
   *  · 旧版本 exe 没有这条命令 → 退回原来的「窗内落点」，手势不至于失灵。 */
  const handOverDrag = (t: ToolManifest, sidebarRight: number) => {
    nativeDragRef.current = true;
    setDrag(null);
    api
      .toolDragStart({
        tool: t.id,
        title: `UrbanSafe · ${t.name}`,
        name: t.name,
        icon: t.icon,
        sidebarRight,
        innerW: window.innerWidth,
      })
      .catch(() => {
        nativeDragRef.current = false;
        const d = dragRef.current;
        dropHere(t, d ? d.x : window.innerWidth - 240, d ? d.y : window.innerHeight - 160);
      });
  };

  /** 工具内切换工程后刷新外壳（工程编号、总览数据都跟着变） */
  const reloadBoot = useCallback(async () => {
    try {
      setBoot(await api.bootstrap());
      setError(null);
    } catch (e) {
      setError(String(e));
    }
  }, []);

  /* 外观上的「外部改动感知」：CLI / agent 直接写库，界面不会收到任何通知。
     每 4 秒（且只在窗口可见时）问一次 SQLite 的 `PRAGMA data_version`：
       · 它只在**别的连接**写过库时才变，本进程自己的保存不改变它，
         所以不存在「自己保存把自己刷掉」的问题（旧实现比文件时间戳 + 12 秒自写宽限，
         那个宽限只要和轮询节奏撞上就会误判）；
       · 用户正在输入 → 先记下，等手离开输入框再刷，不打断、不弹条；
       · 否则直接把当前工具页重挂载，数据重新拉一遍，界面自己就对上了。 */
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
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  /** 插件 → 工具清单。id 加 `plugin:` 前缀，避免与内置工具撞名 */
  const pluginTools = useMemo<ToolManifest[]>(() => {
    const order = new Map(plugins.map((p) => [`plugin:${p.manifest.id}`, p.manifest.order]));
    return plugins
      .map((p) => ({
        id: `plugin:${p.manifest.id}`,
        name: p.manifest.name,
        group: p.manifest.group || '插件',
        icon: p.manifest.icon || '▣',
        description: p.manifest.description,
        version: p.manifest.version,
        status: 'ready' as const,
        plugin: true,
      }))
      .sort((a, b) => (order.get(a.id) ?? 0) - (order.get(b.id) ?? 0));
  }, [plugins]);

  /** 全体工具：内置（未接入的也留着，总览里要显示「待接入」）+ 插件 */
  const allTools = useMemo<ToolManifest[]>(
    () => [...(boot?.tools ?? []), ...pluginTools],
    [boot, pluginTools],
  );

  const groups = useMemo(() => {
    const map = new Map<string, ToolManifest[]>();
    allTools.forEach((t) => {
      if (t.status !== 'ready') return;
      const list = map.get(t.group) ?? [];
      list.push(t);
      map.set(t.group, list);
    });
    // 固定顺序：工作台 → 安全检查 →（插件组）→ 数据底座
    // 数据底座固定钉底（.nav-group--bottom），插件组一律排在它前面。
    const pluginGroups = [...map.keys()].filter((g) => !GROUP_ORDER.includes(g));
    return [...map.entries()].sort(
      (a, b) => groupRank(a[0], pluginGroups) - groupRank(b[0], pluginGroups),
    );
  }, [allTools]);

  /** 导航里的顺序，用来决定这一页从左边还是右边滑进来（只算真正显示出来的工具） */
  const order = useMemo(() => groups.flatMap(([, tools]) => tools.map((t) => t.id)), [groups]);
  const prevId = useRef(activeId);
  /* order 只用来判断「这一页从哪边滑进来」，用 ref 取最新值：
     若把它写进依赖，每次 boot 刷新（新数组）都会再跑一遍，页面会被拉回顶部。 */
  const orderRef = useRef(order);
  orderRef.current = order;
  useEffect(() => {
    const list = orderRef.current;
    const from = list.indexOf(prevId.current);
    const to = list.indexOf(activeId);
    if (from >= 0 && to >= 0 && from !== to) setDir(to > from ? 1 : -1);
    prevId.current = activeId;
    // 换页时回到顶部，别停在上一页的滚动位置
    if (canvasRef.current) canvasRef.current.scrollTop = 0;
  }, [activeId]);

  const active = allTools.find((t) => t.id === activeId) ?? null;
  const ToolImpl = active ? toolComponents[active.id] : undefined;
  const activePlugin = active?.plugin
    ? plugins.find((p) => `plugin:${p.manifest.id}` === active.id) ?? null
    : null;

  /** 指示块位置：量当前按钮在导航列表里的位置，窗口缩放时重算。
  用 useLayoutEffect：换页那一帧就把它挪到位，否则会慢半拍、看着像卡一下 */
  useLayoutEffect(() => {
    const measure = () => {
      const btn = navItemRefs.current.get(activeId);
      if (!btn) {
        setNavMark((prev) => (prev === null ? prev : null));
        return;
      }
      const next = { top: btn.offsetTop, height: btn.offsetHeight };
      /* 位置没变就别 set：窗口最大化 / 拖边只改横向宽度，
         纵向的 top 与行高完全不变，却会让整棵树重渲染一次 */
      setNavMark((prev) =>
        prev && prev.top === next.top && prev.height === next.height ? prev : next,
      );
    };
    measure();
    window.addEventListener('resize', measure);
    return () => window.removeEventListener('resize', measure);
  }, [activeId, boot]);

  return (
    <div className={`shell${drag && !drag.landing ? ' is-dragging-tool' : ''}`}>
      <TitleBar title={active ? `UrbanSafe · ${active.name}` : 'UrbanSafe'} />
      <div className="app">
        <aside className="sidebar" ref={sidebarRef}>
          <div className="brand">
            <div className="brand-mark" aria-hidden="true">
              US
            </div>
            <div>
              <div className="brand-title">UrbanSafe</div>
              <div className="brand-sub">房屋市政工程安全管理</div>
            </div>
          </div>

          <div className="nav-list" ref={navListRef}>
            <span
              className={`nav-mark${navMark ? '' : ' is-hidden'}`}
              aria-hidden="true"
              style={
                navMark
                  ? { transform: `translateY(${navMark.top}px)`, height: navMark.height }
                  : undefined
              }
            />
            {groups.map(([group, tools], gi) => (
              <nav
                className={`nav-group${gi === groups.length - 1 ? ' nav-group--bottom' : ''}`}
                key={group}
                aria-label={group}
              >
                <div className="nav-group-label">{group}</div>
                {tools.map((t) => (
                  <button
                    key={t.id}
                    ref={(el) => {
                      if (el) navItemRefs.current.set(t.id, el);
                      else navItemRefs.current.delete(t.id);
                    }}
                    className={`nav-item${t.id === activeId ? ' is-active' : ''}${
                      detached[t.id] ? ' is-detached' : ''
                    }${drag?.id === t.id ? ' is-dragging' : ''}`}
                    /* 按住往外拖 = 把这个工具搬进独立窗口；拖到哪松手，窗口就开在哪。
                       已搬出去的，点一下只是叫到前面 */
                    onPointerDown={(e) => {
                      if (!isTauri() || t.status !== 'ready' || e.button !== 0) return;
                      dragRef.current = {
                        id: t.id,
                        sx: e.clientX,
                        sy: e.clientY,
                        x: e.clientX,
                        y: e.clientY,
                        armed: false,
                      };
                      (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
                    }}
                    onPointerMove={(e) => {
                      if (nativeDragRef.current) return;
                      const d = dragRef.current;
                      if (!d || d.id !== t.id) return;
                      if (!d.armed && Math.hypot(e.clientX - d.sx, e.clientY - d.sy) < 5) return;
                      const inside =
                        e.clientX > 0 &&
                        e.clientY > 0 &&
                        e.clientX < window.innerWidth &&
                        e.clientY < window.innerHeight;
                      if (inside) {
                        d.x = e.clientX;
                        d.y = e.clientY;
                      }
                      // 两条路都算「要把工具搬出去」：往右越过侧栏外沿，或者从**任何一边**
                      // 出了窗口（左 / 上 / 下 / 右）——侧栏在左边，从左边拖出去同样是这个手势。
                      // 过线就把手势交给宿主，卡片从此能飞出窗口、跨到别的屏上。
                      const edge = sidebarRef.current?.getBoundingClientRect().right ?? 208;
                      if (e.clientX > edge + 10 || !inside) {
                        d.armed = true;
                        handOverDrag(t, edge + 10);
                        return;
                      }
                      setDrag({
                        id: t.id,
                        name: t.name,
                        icon: t.icon,
                        x: d.x,
                        y: d.y,
                        armed: false,
                        landing: false,
                      });
                    }}
                    onPointerUp={(e) => {
                      if (nativeDragRef.current) return; // 宿主管完会回一条 tool-drag-done
                      const d = dragRef.current;
                      dragRef.current = null;
                      if (!d || d.id !== t.id) {
                        setDrag(null);
                        return;
                      }
                      const inside =
                        e.clientX > 0 &&
                        e.clientY > 0 &&
                        e.clientX < window.innerWidth &&
                        e.clientY < window.innerHeight;
                      if (!d.armed) {
                        // 一甩就出了窗口、没赶上 move 里的交棒：这会儿也算「想搬出去」，
                        // 交给宿主按松手那一刻的系统光标开窗（否则会被当成点了一下）
                        if (!inside) {
                          const edge = sidebarRef.current?.getBoundingClientRect().right ?? 208;
                          handOverDrag(t, edge + 10);
                          return;
                        }
                        // 没拖出侧栏：当普通点击，交给 onClick 切页
                        setDrag(null);
                        return;
                      }
                      dropHere(t, inside ? e.clientX : d.x, inside ? e.clientY : d.y);
                    }}
                    onPointerCancel={() => {
                      if (nativeDragRef.current) return;
                      const d = dragRef.current;
                      dragRef.current = null;
                      if (d?.armed) dropHere(t, d.x, d.y);
                      else setDrag(null);
                    }}
                    onClick={() => {
                      if (Date.now() < suppressClickRef.current) return;
                      if (t.status !== 'ready') return;
                      if (detached[t.id]) {
                        // 已在独立窗口：点导航就把那个窗口叫到前面，不开第二份
                        void api
                          .toolWindowOpen(t.id, `UrbanSafe · ${t.name}`)
                          .catch(() => undefined);
                        return;
                      }
                      openTool(t.id);
                    }}
                    disabled={t.status !== 'ready'}
                    title={
                      detached[t.id]
                        ? `${t.name}：已在独立窗口里，点击叫到前面`
                        : `${t.name}：按住拖出窗口（左右都行），可以拖成独立窗口`
                    }
                    aria-current={t.id === activeId ? 'page' : undefined}
                  >
                    <span className="nav-icon" aria-hidden="true">
                      {t.icon}
                    </span>
                    <span>{t.name}</span>
                    {t.status !== 'ready' ? <span className="nav-tail">待接入</span> : null}
                    {detached[t.id] ? <span className="nav-tail nav-tail--out">独立</span> : null}
                  </button>
                ))}
              </nav>
            ))}
          </div>

          <div className="sidebar-foot">
            <span
              className="sidebar-code"
              title={
                isTauri()
                  ? `${boot?.project.name ?? ''} ${boot?.project.code ?? ''}`.trim()
                  : '浏览器预览'
              }
            >
              {isTauri() ? (boot?.project.code ?? '—') : '浏览器预览'}
            </span>
            <button
              type="button"
              className="icon-btn"
              onClick={() => window.location.reload()}
              aria-label="重新加载数据"
              title="重新加载数据"
            >
              ↻
            </button>
          </div>
          <div className="sidebar-runtime">{boot?.runtime ?? '连接中…'}</div>
        </aside>

        <main className="workspace">
          <div className="canvas" ref={canvasRef}>
            {startupNote ? (
              <div className="startup-note">
                <div className="notice">
                  <span>{startupNote}</span>
                  <button
                    type="button"
                    className="btn btn-quiet btn-sm"
                    onClick={() => setStartupNote(null)}
                  >
                    知道了
                  </button>
                </div>
              </div>
            ) : null}
            {pluginNote ? (
              <div className="startup-note">
                <div className="notice">
                  <span>{pluginNote}</span>
                  <button
                    type="button"
                    className="btn btn-quiet btn-sm"
                    onClick={() => setPluginNote(null)}
                  >
                    知道了
                  </button>
                </div>
              </div>
            ) : null}
            {detachNote ? (
              <div className="startup-note">
                <div className="notice">
                  <span>{detachNote}</span>
                  <button
                    type="button"
                    className="btn btn-quiet btn-sm"
                    onClick={() => setDetachNote(null)}
                  >
                    知道了
                  </button>
                </div>
              </div>
            ) : null}
            <div className="page-slide" key={activeId} data-dir={dir}>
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
              ) : !active ? (
                <div className="canvas-inner">
                  <div className="card">
                    <Empty title="请选择左侧工具" />
                  </div>
                </div>
              ) : activePlugin ? (
                <ErrorBoundary key={`${activeId}#${dataEpoch}`}>
                  <PluginHost
                    plugin={activePlugin}
                    project={boot.project}
                    openTool={openTool}
                    reloadBoot={reloadBoot}
                  />
                </ErrorBoundary>
              ) : ToolImpl ? (
                <ErrorBoundary key={`${activeId}#${dataEpoch}`}>
                  <ToolImpl
                    ctx={{ project: boot.project, tools: allTools, openTool, reloadBoot }}
                  />
                </ErrorBoundary>
              ) : (
                <div className="canvas-inner">
                  <div className="card">
                    <Empty
                      title={active ? `「${active.name}」尚未接入界面模块` : '请选择左侧工具'}
                      hint={active ? '该工具已在底座注册，前端模块待补齐。' : undefined}
                    />
                  </div>
                </div>
              )}
            </div>
          </div>
        </main>
      </div>
      {/* 拖出独立窗口时跟手的小卡片：按住哪张、拖到哪、松手落在哪，手势自己说明白 */}
      {drag ? (
        <div
          className={`drag-ghost${drag.armed ? ' is-armed' : ''}${
            drag.landing ? ' is-landing' : ''
          }`}
          style={
            {
              '--gx': `${drag.x - 18}px`,
              '--gy': `${drag.y - 16}px`,
            } as CSSProperties
          }
          aria-hidden="true"
        >
          <span className="drag-ghost-icon">{drag.icon}</span>
          <span className="drag-ghost-name">{drag.name}</span>
          <span className="drag-ghost-hint">
            {drag.armed ? '松手 · 在这里成窗' : '拖出侧栏'}
          </span>
        </div>
      ) : null}
      {/* 落点提示：工作区整片亮出来，说明「松手就放在这一带」 */}
      {drag?.armed && !drag.landing ? <div className="drop-zone" aria-hidden="true" /> : null}
    </div>
  );
}