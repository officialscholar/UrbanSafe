// 校验签名图片的「墨水换算」：透明底 PNG 不能变成一整块黑，白纸底要去成透明，深色底原样保留。
// 像素数据由 Python（Pillow）解码后写成 .bin，这里用源码里的同一套函数处理，避免两套实现各说各话。
import { readFileSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { transformSync } from 'esbuild';

const file = new URL('../src/core/signatureInk.ts', import.meta.url);
const { code } = transformSync(readFileSync(file, 'utf8'), { loader: 'ts', format: 'esm' });
const mod = await import(`data:text/javascript;base64,${Buffer.from(code).toString('base64')}`);
const { inkPixel, borderLum } = mod;

const dir = process.env.SIG_FIXTURE_DIR;
if (!dir) throw new Error('缺少 SIG_FIXTURE_DIR');

const cases = [
  { file: 'sig_a', name: '透明底 PNG', expect: 'ink', minInk: 0.02, maxInk: 0.45, minClear: 0.4 },
  { file: 'sig_b', name: '白纸底照片', expect: 'ink', minInk: 0.02, maxInk: 0.45, minClear: 0.4 },
  { file: 'sig_c', name: '深色底照片', expect: 'keep' },
];

let bad = 0;
for (const c of cases) {
  const meta = JSON.parse(await readFile(path.join(dir, `${c.file}.json`), 'utf8'));
  const raw = await readFile(path.join(dir, `${c.file}.bin`));
  const { w, h } = meta;
  const edge = borderLum(raw, w, h);
  const keepOriginal = edge.count > 0 && edge.mean < 90;

  const total = (w * h);
  let clear = 0;
  let ink = 0;
  const px = Buffer.from(raw); // 复制一份，别改原数据
  for (let i = 0; i < px.length; i += 4) {
    const [r, g, b, a] = inkPixel(px[i], px[i + 1], px[i + 2], px[i + 3]);
    if (a <= 6) clear += 1;
    else if (r === 0 && g === 0 && b === 0) ink += 1;
  }
  const clearPct = clear / total;
  const inkPct = ink / total;

  if (c.expect === 'keep') {
    const ok = keepOriginal;
    if (!ok) bad += 1;
    console.log(
      `${ok ? 'PASS' : 'FAIL'}  ${c.name}：边缘不透明像素 ${edge.count} 个、平均亮度 ${edge.mean.toFixed(1)}，判定「${keepOriginal ? '原样保留' : '去底处理'}」（应为原样保留）`,
    );
    continue;
  }

  const ok = !keepOriginal && inkPct >= c.minInk && inkPct <= c.maxInk && clearPct >= c.minClear;
  if (!ok) bad += 1;
  console.log(
    `${ok ? 'PASS' : 'FAIL'}  ${c.name}：边缘亮度 ${edge.mean.toFixed(1)}（${edge.count} 个不透明像素）→ ${keepOriginal ? '原样保留' : '去底'}；处理后黑墨 ${(inkPct * 100).toFixed(1)}%、透明 ${(clearPct * 100).toFixed(1)}%`,
  );
}

console.log(bad === 0 ? `\n全部 ${cases.length} 条通过` : `\n${bad} 条不通过`);
process.exit(bad === 0 ? 0 : 1);