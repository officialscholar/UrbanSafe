/**
 * 插件页宿主：内置工具是 React 组件，插件是「拿一个 DOM 容器自己画」，
 * 这一层负责把两者接上——容器、数据接口、卸载清理、错误兜底。
 * 外壳（导航、标题栏、切页动画）对插件完全等同内置工具，因为插件也是工具页的一条。
 */
import React, { useEffect, useRef, useState } from 'react';
import { api, pluginUrl } from '@/core/api';
import type { Project } from '@/core/types';
import type { LoadedPlugin } from './loader';

interface Props {
  plugin: LoadedPlugin;
  project: Project;
  openTool: (id: string) => void;
  reloadBoot: () => Promise<void>;
}

/**
 * 按清单 `allow` 裁一次底座接口。
 *
 * 插件的 main.js 是本机代码，真正能约束它的不是「约定」而是「钥匙」：
 * 没在 plugin.json 里逐个写明方法名，调用就到不了底座。
 * 这里返回的是一个只读视图——插件拿到的方法都指向同一个 api 对象，
 * 想要别的方法只能在清单里加，改了清单才需要重新审核插件能碰什么。
 */
function guardApi(plugin: LoadedPlugin) {
  const allow = new Set(plugin.manifest.allow ?? []);
  const denied = (name: string) =>
    Promise.reject(
      new Error(
        `插件「${plugin.manifest.name}」没有申请 api.${name} 权限：` +
          `要用就在 plugins\\${plugin.manifest.id}\\plugin.json 的 allow 里加上「${name}」`,
      ),
    );
  return new Proxy(api, {
    get(target, prop, receiver) {
      if (typeof prop !== 'string') return Reflect.get(target, prop, receiver);
      // await ctx.api 时不能误判成 thenable
      if (prop === 'then') return undefined;
      if (!allow.has(prop)) return () => denied(prop);
      const v = Reflect.get(target, prop, target);
      return typeof v === 'function' ? (v as (...a: unknown[]) => unknown).bind(target) : v;
    },
  });
}

/** 交给插件脚本的宿主接口，见 docs\插件开发指南.md */
function buildApi(
  plugin: LoadedPlugin,
  props: Pick<Props, 'project' | 'openTool' | 'reloadBoot'>,
) {
  const id = plugin.manifest.id;
  return {
    h: React.createElement,
    React,
    plugin: { id, version: plugin.manifest.version },
    project: props.project,
    /** 插件自己的键值存储，隔离在 plugin_kv 表里，碰不到底座业务表 */
    data: {
      get: (key: string) => api.pluginDataGet(id, key),
      set: (key: string, value: string) => api.pluginDataSet(id, key, value),
      list: () => api.pluginDataList(id),
      delete: (key: string) => api.pluginDataDelete(id, key),
    },
    /** 底座数据与导出接口，受清单 allow 白名单约束 */
    api: guardApi(plugin),
    openTool: props.openTool,
    reloadBoot: props.reloadBoot,
    /** 插件自己的静态资源地址，用来挂图片、字体 */
    asset: (file: string) => pluginUrl(id, file),
  };
}

export function PluginHost({ plugin, project, openTool, reloadBoot }: Props) {
  const hostRef = useRef<HTMLDivElement | null>(null);
  const [error, setError] = useState<string | null>(plugin.error ?? null);
  /* openTool / reloadBoot 只通过 ref 取最新值，不进 effect 依赖。
     原因：这两个函数哪怕在 App 里已经 useCallback，只要父组件换了渲染路径，
     引用一旦变动就会把插件整页重挂——插件自己的状态（资料清单当前分类、
     表单草稿、滚动位置）会被打回初始值。插件只在「换插件」或「换工程」时重挂。 */
  const apiRef = useRef({ openTool, reloadBoot });
  apiRef.current = { openTool, reloadBoot };

  useEffect(() => {
    const el = hostRef.current;
    setError(plugin.error ?? null);
    if (!el || !plugin.def) {
      if (el) el.innerHTML = '';
      return;
    }
    let alive = true;
    let cleanup: void | (() => void);
    /* 每次重挂都换一个干净的挂载点：插件习惯把 click 等监听器绑在传进来的节点上，
       若复用同一个 div，依赖变化（openTool / reloadBoot 每次渲染都是新函数）就会
       把监听器一套套叠上去——一次点击跑好几次，打开文件夹时连弹好几个窗口。 */
    el.textContent = '';
    const mount = document.createElement('div');
    mount.className = 'plugin-mount';
    el.appendChild(mount);
    try {
      const out = plugin.def.render(mount, buildApi(plugin, { project, ...apiRef.current }));
      if (typeof out === 'function') {
        cleanup = out;
      } else if (out && typeof (out as Promise<unknown>).then === 'function') {
        (out as Promise<void | (() => void)>)
          .then((fn) => {
            if (typeof fn === 'function') {
              if (alive) cleanup = fn;
              else fn();
            }
          })
          .catch((e: unknown) => {
            if (alive) setError(e instanceof Error ? e.message : String(e));
          });
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
    return () => {
      alive = false;
      if (typeof cleanup === 'function') {
        try {
          cleanup();
        } catch {
          /* 插件自己的清理报错不该污染宿主 */
        }
      }
      el.innerHTML = '';
      if (mount.parentNode) mount.parentNode.removeChild(mount);
    };
    // 只在换插件 / 换工程时重挂；openTool、reloadBoot 走 ref，插件自己的状态由插件自己管。
    // 依赖用 project.id 而不是 project 对象：换工程才重挂，bootstrap 返回新对象但同一个工程时不重挂。
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [plugin, project.id]);

  if (error) {
    return (
      <div className="canvas-inner">
        <div className="card err-card">
          <div className="card-head">
            <div className="card-title">插件「{plugin.manifest.name}」加载失败</div>
          </div>
          <p className="card-hint">{error}</p>
          <p className="card-hint">
            修好后重开软件即可；插件目录：程序目录下的 <code>plugins\{plugin.manifest.id}\</code>。
          </p>
        </div>
      </div>
    );
  }
  return <div className="canvas-inner" ref={hostRef} />;
}