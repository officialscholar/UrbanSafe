/**
 * 主题：浅色 / 深色 / 彩色
 *
 * 做法：只往 <html> 上写一个 data-theme，颜色差异全部落在 design-tokens.css 的变量里
 * （:root[data-theme='dark'] / :root[data-theme='colorful']），组件层不再判断主题。
 * 第一次启动没有存过选择时跟随系统偏好（深色系统 → 深色主题），之后以用户选择为准。
 */

import { api } from './api';

export type ThemeId = 'light' | 'dark' | 'colorful';

const STORAGE_KEY = 'urbsafe.theme';
/** 主题在库里的落点：tool_state 表，用外壳专用 id 免得和工具页面撞 */
const DB_TOOL = '__shell__';
const DB_KEY = 'theme';

export const THEMES: { id: ThemeId; label: string; hint: string }[] = [
  { id: 'light', label: '浅色', hint: '白底卡片，系统灰分组' },
  { id: 'dark', label: '深色', hint: '纯黑底，夜间不刺眼' },
  { id: 'colorful', label: '彩色', hint: '系统蓝紫渐变外壳' },
];

function isThemeId(v: unknown): v is ThemeId {
  return v === 'light' || v === 'dark' || v === 'colorful';
}

function stored(): ThemeId | null {
  try {
    const v = localStorage.getItem(STORAGE_KEY);
    return isThemeId(v) ? v : null;
  } catch {
    return null;
  }
}

/** 没存过就按系统偏好定一个初始值（只决定第一次长什么样） */
export function initialTheme(): ThemeId {
  const saved = stored();
  if (saved) return saved;
  const dark =
    typeof window.matchMedia === 'function' &&
    window.matchMedia('(prefers-color-scheme: dark)').matches;
  return dark ? 'dark' : 'light';
}

let current: ThemeId = initialTheme();
const listeners = new Set<(t: ThemeId) => void>();

function paint(id: ThemeId) {
  const root = document.documentElement;
  root.dataset.theme = id;
  // 原生控件（日期选择器、滚动条、下拉框）跟着主题走
  root.style.colorScheme = id === 'dark' ? 'dark' : 'light';
}

export function getTheme(): ThemeId {
  return current;
}

export function applyTheme(id: ThemeId) {
  current = id;
  paint(id);
  listeners.forEach((fn) => fn(id));
}

/** 换成用户选的主题并记住 */
export function setTheme(id: ThemeId) {
  try {
    localStorage.setItem(STORAGE_KEY, id);
  } catch {
    /* 隐私模式下存不了，不影响本次生效 */
  }
  // 再往库里存一份：localStorage 在 WebView2 的缓存目录里，清缓存或换缓存位置就会丢，
  // 而库跟着 data\ 走，换机器也能带上
  void api.uiStateSet(DB_TOOL, DB_KEY, id).catch(() => undefined);
  applyTheme(id);
}

/** 浏览器缓存被清（或换了 WebView 数据目录）时，localStorage 是空的：从库里把主题捞回来。
 *  localStorage 有值时不动，避免和首屏抢先后。 */
export async function restoreThemeFromDb() {
  if (stored()) return;
  try {
    const v = await api.uiStateGet(DB_TOOL, DB_KEY);
    if (isThemeId(v) && v !== current) applyTheme(v);
  } catch {
    /* 读不到就保持初始值 */
  }
}

/** 启动时调一次：把初始主题写进 DOM，避免首屏闪一下默认色 */
export function initTheme() {
  paint(current);
}

export function subscribeTheme(fn: (t: ThemeId) => void): () => void {
  listeners.add(fn);
  return () => listeners.delete(fn);
}