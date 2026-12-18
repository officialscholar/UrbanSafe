/** 机构图 → PNG（canvas 手绘，不依赖截图库）。
 *
 *  几何直接取 layoutChart 的结果：盒子坐标 mm × scale，字号 pt → px。
 *  两种模式：
 *   · chart：只画图表区（PNG 260mm 高以上仍能贴进 Word，标题由 Word 自己排）
 *   · page ：整页 A4（含图名、副标题、页脚），贴 PPT / 微信直接用
 */

import type { BoxTone, ChartLayout, ChartMeta, ChartSkin } from './orgchart';
import { SKINS } from './orgchart';

/** 箭头长度 mm，与 orgchart.ts 的 ARROW_LEN 一致：线止于箭头底边，不留缝也不穿三角 */
const ARROW_LEN = 2.4;
/** 箭头半宽 mm（与 .oc-arrow 的 3.2mm 高一致） */
const ARROW_HALF = 1.6;

const CJK = '"PingFang SC","Microsoft YaHei","Segoe UI",sans-serif';

/** pt → px（1pt = 0.3528mm） */
const pt = (size: number, scale: number) => size * 0.3528 * scale;

export type ChartImage = { canvas: HTMLCanvasElement; widthMm: number; heightMm: number };

export function renderChartCanvas(
  layout: ChartLayout,
  meta: ChartMeta,
  mode: 'chart' | 'page',
  scale = 10,
  skin: ChartSkin = SKINS.steel,
): ChartImage {
  const { paper, chart } = layout;
  /* chart 模式给四周留 4mm 余量：圆角描边、色条不能被画布边缘切掉 */
  const bleed = mode === 'page' ? 0 : 4;
  const ox = mode === 'page' ? 0 : chart.x - bleed;
  const oy = mode === 'page' ? 0 : chart.y - bleed;
  const wmm = mode === 'page' ? paper.w : chart.w + bleed * 2;
  const hmm = mode === 'page' ? paper.h : chart.h + bleed * 2;

  const canvas = document.createElement('canvas');
  canvas.width = Math.round(wmm * scale);
  canvas.height = Math.round(hmm * scale);
  const ctx = canvas.getContext('2d');
  if (!ctx) return { canvas, widthMm: wmm, heightMm: hmm };

  ctx.fillStyle = skin.page;
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.textBaseline = 'top';

  const X = (mm: number) => (mm - ox) * scale;
  const Y = (mm: number) => (mm - oy) * scale;

  /* 标题与页脚只在整页模式画（chart 模式只保留图表区内的标注） */
  layout.texts.forEach((t) => {
    if (mode === 'chart' && t.y < chart.y) return;
    const size = pt(t.size, scale);
    ctx.font = `${t.weight && t.weight >= 600 ? '600 ' : ''}${size}px ${CJK}`;
    ctx.fillStyle = t.color ?? skin.title;
    const text = t.text;
    const wpx = ctx.measureText(text).width;
    let xpx = X(t.x);
    if (t.align === 'center') xpx -= wpx / 2;
    if (t.align === 'right') xpx -= wpx;
    ctx.fillText(text, xpx, Y(t.y));
  });

  /* 图名下的细分割线 */
  if (skin.rule) {
    const ry = Y(layout.chart.y - 4.5);
    ctx.strokeStyle = skin.ruleColor;
    ctx.lineWidth = Math.max(1, 0.6 * scale);
    ctx.beginPath();
    ctx.moveTo(X(paper.w / 2 - 30), ry);
    ctx.lineTo(X(paper.w / 2 + 30), ry);
    ctx.stroke();
  }

  /* 连线（先画线，盒子盖在上层） */
  layout.lines.forEach((l) => {
    ctx.strokeStyle = skin.line;
    ctx.lineWidth = Math.max(1, 0.75 * 0.3528 * scale);
    const dx = l.x2 - l.x1;
    const dy = l.y2 - l.y1;
    const len = Math.hypot(dx, dy) || 1;
    const cut = l.arrow ? ARROW_LEN : 0;
    const ex = l.x2 - (dx / len) * cut;
    const ey = l.y2 - (dy / len) * cut;
    ctx.beginPath();
    ctx.moveTo(X(l.x1), Y(l.y1));
    ctx.lineTo(X(ex), Y(ey));
    ctx.stroke();
    /* 箭头：三角形朝 +x，转到线的角度即可（单位层「业主 / 监理 → 总包」） */
    if (l.arrow) {
      const ang = Math.atan2(dy, dx);
      const L = ARROW_LEN * scale;
      const r = ARROW_HALF * scale;
      ctx.save();
      ctx.translate(X(l.x2), Y(l.y2));
      ctx.rotate(ang);
      ctx.fillStyle = skin.line;
      ctx.beginPath();
      /* 尖端就在 (x2,y2)，向后退 L 是底边：和 HTML 侧 translate(-100%,-50%) 同一个几何 */
      ctx.moveTo(0, 0);
      ctx.lineTo(-L, r);
      ctx.lineTo(-L, -r);
      ctx.closePath();
      ctx.fill();
      ctx.restore();
    }
  });

  const roundRect = (x: number, y: number, w: number, h: number, r: number) => {
    ctx.beginPath();
    ctx.moveTo(x + r, y);
    ctx.lineTo(x + w - r, y);
    ctx.quadraticCurveTo(x + w, y, x + w, y + r);
    ctx.lineTo(x + w, y + h - r);
    ctx.quadraticCurveTo(x + w, y + h, x + w - r, y + h);
    ctx.lineTo(x + r, y + h);
    ctx.quadraticCurveTo(x, y + h, x, y + h - r);
    ctx.lineTo(x, y + r);
    ctx.quadraticCurveTo(x, y, x + r, y);
    ctx.closePath();
  };

  layout.boxes.forEach((b) => {
    const x = X(b.x);
    const y = Y(b.y);
    const w = b.w * scale;
    const h = b.h * scale;
    const tone = (b.vacant ? 'gray' : b.tone) as BoxTone;
    roundRect(x, y, w, h, skin.radius * scale);
    ctx.fillStyle = skin.boxBg;
    ctx.fill();
    ctx.strokeStyle = b.vacant ? skin.muted : skin.border;
    ctx.lineWidth = Math.max(1, 0.5 * 0.3528 * scale);
    if (b.vacant) ctx.setLineDash([3 * scale * 0.26, 2 * scale * 0.26]);
    ctx.stroke();
    ctx.setLineDash([]);

    // 色条：顶部一条或左侧一条，由皮肤决定
    ctx.fillStyle = b.vacant ? skin.muted : skin.bar[tone];
    ctx.save();
    if (skin.barSide === 'left') {
      roundRect(x, y, Math.max(2, skin.barW * scale), h, skin.radius * scale);
    } else {
      roundRect(x, y, w, Math.max(2, skin.barW * scale), skin.radius * scale);
    }
    ctx.fill();
    ctx.restore();

    // 标题（与 HTML 版一致：上内边距 2.6 + 标题上间距 1.2）
    const titleSize = pt(b.titleFont, scale);
    const padX = 2.6 * scale;
    ctx.fillStyle = skin.title;
    ctx.font = `600 ${titleSize}px ${CJK}`;
    const tx = x + padX;
    const ty = y + 3.8 * scale;
    ctx.fillText(b.title, tx, ty);
    if (b.sub) {
      const tw = ctx.measureText(b.title).width;
      ctx.font = `${pt(6.8, scale)}px ${CJK}`;
      ctx.fillStyle = skin.muted;
      ctx.fillText(b.sub, tx + tw + 1.6 * scale, ty + 0.4 * scale);
    }

    // 正文（行高 4mm，与 HTML 的 7.5pt×1.5 行距对齐）
    const itemSize = pt(b.itemFont, scale);
    ctx.font = `${itemSize}px ${CJK}`;
    const lineH = 4 * scale;
    const cols = b.wide ? Math.max(1, b.cols ?? 1) : 1;
    const colGap = 4 * scale;
    const colW = (w - padX * 2 - colGap * (cols - 1)) / cols;
    const perCol = Math.ceil(b.itemLines.length / cols);
    const firstRowY = y + 7.6 * scale;
    b.itemLines.forEach((line, i) => {
      const col = Math.floor(i / Math.max(1, perCol));
      const row = i % Math.max(1, perCol);
      const cx = x + padX + col * (colW + colGap);
      const cy = firstRowY + row * lineH;
      // 超宽截断加省略号
      let text = line;
      while (text.length > 1 && ctx.measureText(text).width > colW) text = text.slice(0, -1);
      if (text !== line) text = `${text.slice(0, -1)}…`;
      ctx.fillStyle = b.vacant ? skin.muted : skin.item;
      ctx.fillText(text, cx, cy);
    });
    if (b.vacant) {
      ctx.fillStyle = skin.muted;
      ctx.fillText('未配置', x + padX, firstRowY);
    }
  });

  /* 整页模式补页脚 */
  if (mode === 'page') {
    const fy = (paper.h - paper.mb - 3) * scale;
    ctx.font = `${pt(8, scale)}px ${CJK}`;
    ctx.fillStyle = skin.muted;
    ctx.fillText(`编制：${meta.preparedBy || '　'}`, paper.ml * scale, fy);
    const mid = `审核：${meta.reviewedBy || '　'}`;
    ctx.fillText(mid, (paper.w / 2) * scale - ctx.measureText(mid).width / 2, fy);
    const right = `${meta.date} · ${meta.sheetNo} · 第 1 / 1 页`;
    ctx.fillText(right, (paper.w - paper.ml) * scale - ctx.measureText(right).width, fy);
  }

  return { canvas, widthMm: wmm, heightMm: hmm };
}

/** canvas → base64（不含 data: 前缀），给 save_binary_export 用 */
export const canvasBase64 = (canvas: HTMLCanvasElement): string =>
  canvas.toDataURL('image/png').split(',')[1] ?? '';