/**
 * 签名图片的「墨水透明度」换算，单独拎出来是为了能脱离浏览器单测。
 *
 * 关键点：透明底的 PNG 在 canvas 里读出来是 RGBA(0,0,0,0)，
 * 如果只看亮度（0 = 黑），透明区会被当成浓墨，整张图变成一块黑。
 * 所以最终透明度 = 墨水浓度 × 原有透明度。
 */

/** 一个像素该落多黑：返回 [r,g,b,a] */
export function inkPixel(r: number, g: number, b: number, a: number): [number, number, number, number] {
  if (a <= 0) return [0, 0, 0, 0];
  const keep = a / 255;
  const lum = 0.299 * r + 0.587 * g + 0.114 * b;
  const ink = Math.max(0, Math.min(255, Math.round((205 - lum) * 2.2)));
  const alpha = Math.round(ink * keep);
  return alpha <= 6 ? [0, 0, 0, 0] : [0, 0, 0, alpha];
}

/** 边缘（只看不透明的像素）平均亮度：低于阈值说明底不是白纸，别硬抠 */
export function borderLum(
  px: ArrayLike<number>,
  w: number,
  h: number,
): { mean: number; count: number } {
  const vals: number[] = [];
  const push = (i: number) => {
    if (px[i + 3] > 20) vals.push(0.299 * px[i] + 0.587 * px[i + 1] + 0.114 * px[i + 2]);
  };
  for (let x = 0; x < w; x += 1) {
    push((0 * w + x) * 4);
    push(((h - 1) * w + x) * 4);
  }
  for (let y = 0; y < h; y += 1) {
    push((y * w + 0) * 4);
    push((y * w + (w - 1)) * 4);
  }
  return { mean: vals.length ? vals.reduce((a, b) => a + b, 0) / vals.length : 255, count: vals.length };
}