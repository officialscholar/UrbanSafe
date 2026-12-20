import { useEffect, useRef } from 'react';

/**
 * 「录入即保存」的兜底：离开页面之前把还没落库的内容补写一次。
 *
 * 三个时机都会触发：
 *  - `pagehide` / `beforeunload`：关窗口、刷新、跳外部页面；
 *  - `visibilitychange(hidden)`：最小化、切到别的应用、切换系统桌面；
 *  - 组件卸载（返回的清场函数）：切换工具页时。
 *
 * 传进来的 `flush` 每次渲染都会更新到 ref 里，所以里面可以直接读最新的
 * state / draft（不要另外用闭包变量，否则拿到的是旧值）。
 * 回调自己负责判断「有没有东西要写」，空调用要便宜。
 */
export function useFlushOnLeave(flush: () => void | Promise<unknown>) {
  const ref = useRef(flush);
  ref.current = flush;

  useEffect(() => {
    const run = () => {
      try {
        void ref.current();
      } catch {
        /* 页面已经在关了，来不及提示，也不该拦 */
      }
    };
    const onVisibility = () => {
      if (document.visibilityState === 'hidden') run();
    };
    window.addEventListener('pagehide', run);
    window.addEventListener('beforeunload', run);
    document.addEventListener('visibilitychange', onVisibility);
    return () => {
      window.removeEventListener('pagehide', run);
      window.removeEventListener('beforeunload', run);
      document.removeEventListener('visibilitychange', onVisibility);
      run();
    };
  }, []);
}

/** 录入即保存的停手间隔：输入停顿这么久就把改动写进库。
 *  取 600ms 的理由：比打字极值的间隔长，不会每敲一个字就写一次库；
 *  又短到用户点「换一页 / 关窗口 / 看导出」之前基本都已经落了盘。 */
export const AUTOSAVE_DELAY = 600;