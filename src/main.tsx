import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import App from './App';
import { DetachedApp, detachedToolId } from './DetachedApp';
import { GhostApp, isGhostWindow } from './GhostApp';
import { initTheme, restoreThemeFromDb } from './core/theme';
import './styles/app.css';

// 先定主题再渲染，首屏不会先闪一下白色
initTheme();
// 缓存被清过（localStorage 空）但从库里能找到上次的选择，就补回来；不阻塞渲染
void restoreThemeFromDb();

/* 同一个 bundle 三种壳：
   · 普通启动 → 完整外壳（标题栏 + 侧栏 + 工具页）；
   · `?detach=<工具 id>` → 拖出来的独立窗口，只有标题栏和这一个工具页；
   · `?ghost=1` → 拖动时跟着光标飞的那张小卡片（透明小窗）。 */
const detached = detachedToolId();

createRoot(document.getElementById('root') as HTMLElement).render(
  <StrictMode>
    {isGhostWindow() ? <GhostApp /> : detached ? <DetachedApp toolId={detached} /> : <App />}
  </StrictMode>,
);
