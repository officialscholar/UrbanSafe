/**
 * 插件加载器：把 `plugins\<id>\` 里的入口脚本挂进宿主。
 *
 * 为什么用「普通 script + 全局注册」而不是 ESM `import()`：
 *   · 插件不该被要求配打包器（写一个 main.js 就能用），ESM 的裸模块说明符在运行时解析不了；
 *   · 普通脚本没有跨源模块的 CORS 限制，`plugin://` 自定义协议直接能跑；
 *   · 注册是显式的：脚本调一次 `UrbanSafePlugins.register({ id, render })`，
 *     宿主按 id 认领，id 与清单对不上就不认——比「猜默认导出」稳。
 */
import { api, pluginUrl } from '@/core/api';
import type { PluginManifest, PluginProblem } from '@/core/types';

export interface PluginDef {
  id: string;
  /** 在给定容器里画界面；返回函数则作为卸载清理 */
  render: (
    el: HTMLElement,
    ctx: unknown,
  ) => void | (() => void) | Promise<void | (() => void)>;
}

export interface LoadedPlugin {
  manifest: PluginManifest;
  def?: PluginDef;
  /** 加载失败的原因（界面会把这一页画成错误卡片，而不是整页白） */
  error?: string;
}

export interface LoadResult {
  items: LoadedPlugin[];
  problems: PluginProblem[];
}

const REGISTER_TIMEOUT = 8000;
const pending = new Map<string, (def: PluginDef) => void>();
let installed = false;

function installGlobal(): void {
  if (installed || typeof window === 'undefined') return;
  installed = true;
  (window as unknown as { UrbanSafePlugins?: { register: (def: PluginDef) => void } })
    .UrbanSafePlugins = {
    register(def) {
      const id = String(def?.id ?? '');
      const take = pending.get(id);
      if (take) {
        pending.delete(id);
        take(def);
      }
    },
  };
}

function injectStyle(manifest: PluginManifest): void {
  if (!manifest.style) return;
  const href = pluginUrl(manifest.id, manifest.style);
  if (!href) return;
  const link = document.createElement('link');
  link.rel = 'stylesheet';
  link.href = href;
  document.head.appendChild(link);
}

function loadScript(manifest: PluginManifest): Promise<PluginDef> {
  return new Promise<PluginDef>((resolve, reject) => {
    const src = pluginUrl(manifest.id, manifest.entry);
    if (!src) {
      reject(new Error('浏览器预览模式不加载插件'));
      return;
    }
    const timer = window.setTimeout(() => {
      pending.delete(manifest.id);
      reject(
        new Error(
          `入口脚本 8 秒内没有调用 UrbanSafePlugins.register（检查 register 的 id 是否与文件夹同名）`,
        ),
      );
    }, REGISTER_TIMEOUT);
    pending.set(manifest.id, (def) => {
      window.clearTimeout(timer);
      resolve(def);
    });
    const el = document.createElement('script');
    el.src = src;
    el.async = true;
    el.onerror = () => {
      window.clearTimeout(timer);
      pending.delete(manifest.id);
      reject(new Error(`入口脚本加载失败：${src}`));
    };
    document.head.appendChild(el);
  });
}

/** 扫一遍插件目录并把入口都加载进来；坏插件只影响它自己那一页 */
export async function loadPlugins(): Promise<LoadResult> {
  installGlobal();
  let listed;
  try {
    listed = await api.pluginList();
  } catch (e) {
    return { items: [], problems: [{ dir: 'plugins', message: String(e) }] };
  }
  const items = await Promise.all(
    listed.plugins.map(async (manifest) => {
      try {
        injectStyle(manifest);
        const def = await loadScript(manifest);
        if (def.id !== manifest.id) {
          throw new Error(`register 的 id「${def.id}」与清单「${manifest.id}」不一致`);
        }
        if (typeof def.render !== 'function') {
          throw new Error('register 里没有 render 函数');
        }
        return { manifest, def } as LoadedPlugin;
      } catch (e) {
        return {
          manifest,
          error: e instanceof Error ? e.message : String(e),
        } as LoadedPlugin;
      }
    }),
  );
  return { items, problems: listed.problems ?? [] };
}