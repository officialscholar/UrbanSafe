import { useEffect, useState } from 'react';

/* 拖着工具飞的那张小卡片（`?ghost=1&name=…&icon=…`）。

   它是一扇由宿主开的 240×46 透明小窗：网页里的卡片会被窗口边界裁掉，
   只有另开一扇窗才能真的跟着光标飞出宿主、跨到别的屏幕上。
   这一页只画一张卡，不碰底座、不注册插件。 */

function ghostParam(key: string): string {
  const raw = new URLSearchParams(window.location.search).get(key) ?? '';
  try {
    return decodeURIComponent(raw);
  } catch {
    return raw;
  }
}

export function isGhostWindow(): boolean {
  return new URLSearchParams(window.location.search).get('ghost') === '1';
}

export function GhostApp() {
  const [card, setCard] = useState({
    name: ghostParam('name') || '工具',
    icon: ghostParam('icon') || '▦',
  });
  useEffect(() => {
    document.body.classList.add('is-ghost');
    // 宿主把卡片换成这次拖的工具：这扇小窗是预热好的（避免拖出去先空三四百毫秒）
    (window as unknown as { __ghostSet?: (p: Partial<typeof card>) => void }).__ghostSet = (p) =>
      setCard((cur) => ({ name: p.name || cur.name, icon: p.icon || cur.icon }));
    return () => {
      document.body.classList.remove('is-ghost');
      delete (window as unknown as { __ghostSet?: unknown }).__ghostSet;
    };
  }, []);
  return (
    <div className="drag-ghost is-armed is-flying">
      <span className="drag-ghost-icon">{card.icon}</span>
      <span className="drag-ghost-name">{card.name}</span>
      <span className="drag-ghost-hint">松手 · 在这里成窗</span>
    </div>
  );
}
