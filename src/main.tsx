import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import App from './App';
import { initTheme, restoreThemeFromDb } from './core/theme';
import './styles/app.css';

// 先定主题再渲染，首屏不会先闪一下白色
initTheme();
// 缓存被清过（localStorage 空）但从库里能找到上次的选择，就补回来；不阻塞渲染
void restoreThemeFromDb();

createRoot(document.getElementById('root') as HTMLElement).render(
  <StrictMode>
    <App />
  </StrictMode>,
);