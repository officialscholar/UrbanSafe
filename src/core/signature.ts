/**
 * 电子签名的图片处理：上传一次，之后所有签字位都按姓名调用。
 *
 * 入口只有一处——「基础数据 · 人员台账」，输出 640px 内的透明底 PNG。
 */
import { borderLum, inkPixel } from './signatureInk';

/**
 * 把签名图片压成打印用 PNG：缩到 640px 内，白纸底变透明、笔画压成纯黑。
 * - 透明底的 PNG：按「原有透明度 × 墨水浓度」算，不会把透明区分当成黑墨（否则整张全黑）
 * - 边缘本身是深色的图（比如深色背景的照片）：不做去底，按原样缩放
 */
export async function signatureToPng(file: File, maxWidth = 640): Promise<string> {
  if (!file.type.startsWith('image/')) throw new Error('请选择 PNG、JPG 或 WEBP 图片');
  if (file.size > 12 * 1024 * 1024) throw new Error('图片超过 12MB，建议先裁到只剩签名部分再上传');
  const url = URL.createObjectURL(file);
  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const el = new Image();
      el.onload = () => resolve(el);
      el.onerror = () => reject(new Error('这张图片读不出来，换一张试试'));
      el.src = url;
    });
    if (!img.naturalWidth || !img.naturalHeight) throw new Error('这张图片是空的，换一张试试');
    const scale = Math.min(1, maxWidth / img.naturalWidth);
    const w = Math.max(1, Math.round(img.naturalWidth * scale));
    const h = Math.max(1, Math.round(img.naturalHeight * scale));
    const canvas = document.createElement('canvas');
    canvas.width = w;
    canvas.height = h;
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('当前环境不支持图片处理，请在桌面端应用里上传');
    ctx.drawImage(img, 0, 0, w, h);
    const data = ctx.getImageData(0, 0, w, h);
    const px = data.data;

    /* 先看一圈边缘：不透明的深色边说明底不是纸，别硬抠 */
    const edge = borderLum(px, w, h);
    if (edge.count > 0 && edge.mean < 90) {
      return canvas.toDataURL('image/png');
    }

    for (let i = 0; i < px.length; i += 4) {
      const [r, g, b, a] = inkPixel(px[i], px[i + 1], px[i + 2], px[i + 3]);
      px[i] = r;
      px[i + 1] = g;
      px[i + 2] = b;
      px[i + 3] = a;
    }
    ctx.putImageData(data, 0, 0);
    const out = canvas.toDataURL('image/png');
    // 入库上限 1.5M 字符，超了就再缩一档重来
    return out.length > 900_000 ? signatureToPng(file, Math.round(maxWidth * 0.6)) : out;
  } finally {
    URL.revokeObjectURL(url);
  }
}
/**
 * 签字位开关：`sigOff` 存的是「不贴签名」的字段 key（逗号分隔）。
 *
 * - `sigOn(v,'issuer')` → 这一栏现在还贴不贴签名图
 * - 新单据默认把该有的 key 全写进去（也就是默认打名字），点一下 ✍ 才切到贴签名
 * - 空串 = 全贴，与加开关之前的老单据行为一致，所以老单据重新导出结果不变
 */
export function sigOn(sigOff: string | undefined, key: string): boolean {
  if (!sigOff) return true;
  return !sigOff
    .split(',')
    .map((s) => s.trim().toLowerCase())
    .includes(key.toLowerCase());
}

/** 点 ✍ 之后的新值：贴签名→改成打名字（key 进「不贴」名单）；打名字→改成贴签名（key 从名单里去掉） */
export function toggleSigOff(sigOff: string | undefined, key: string): string {
  const on = sigOn(sigOff, key);
  const keys = (sigOff ?? '')
    .split(',')
    .map((s) => s.trim())
    .filter((s) => s && s.toLowerCase() !== key.toLowerCase());
  if (on) keys.push(key);
  return keys.join(',');
}

/** 一份单据把这几个签字位都关掉时用的值（新单据的默认状态：先都打名字） */
export function allSigOff(keys: string[]): string {
  return keys.join(',');
}
