// 界面/导出约定自检：把「反复被改回去」的规矩做成机器能查的 10 条，改坏了直接报红。
// 用法：npm run ui:check（或 node scripts/check-conventions.mjs）
import { readFileSync, readdirSync, statSync, existsSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const results = [];
const fail = (rule, file, line, msg) => results.push({ rule, file, line, msg, ok: false });
const warn = (rule, file, line, msg) => results.push({ rule, file, line, msg, ok: true, warn: true });
const pass = (rule) => results.push({ rule, ok: true });

/**
 * 已知欠账：这些文件里还留着要改的东西，先记着、不拦构建；改成 PASS 后从名单里删掉。
 * 新出现的同类问题一律 FAIL——gate 变绿才说明没有新增。
 */
const DEBT = {
  // 第二十三轮已清空：四处原生 datalist 全部换成 ComboCell，再有新出现直接 FAIL
  R1: new Set([]),
};

const read = (p) => readFileSync(join(ROOT, p), 'utf8');
const walk = (dir, out = []) => {
  for (const name of readdirSync(join(ROOT, dir))) {
    const rel = join(dir, name);
    if (statSync(join(ROOT, rel)).isDirectory()) walk(rel, out);
    else out.push(rel.replace(/\\/g, '/'));
  }
  return out;
};
const srcFiles = walk('src').filter((f) => /\.(tsx?|css)$/.test(f));
const lineOf = (text, index) => text.slice(0, index).split('\n').length;

/* 1. 表内禁原生 datalist（浏览器自带三角会压住文字、弹层还会偏） */
{
  let bad = 0;
  for (const f of srcFiles.filter((f) => f.endsWith('.tsx'))) {
    const t = read(f);
    for (const m of t.matchAll(/<datalist/g)) {
      const known = DEBT.R1.has(f);
      if (known) warn('R1 禁原生 datalist（欠账）', f, lineOf(t, m.index), '计划改用 src/ui 的 ComboCell');
      else {
        bad += 1;
        fail('R1 禁原生 datalist', f, lineOf(t, m.index), '用 src/ui 的 ComboCell / MenuSelect');
      }
    }
  }
  if (!bad) pass('R1 禁原生 datalist');
}

/* 2. 工具页不许有任何形式的标题栏（toolbar-meta 是行内小标注，不算标题栏） */
{
  const banned = [/\bpage-head\b/g, /\bbreadcrumb\b/g, /\btool-head\b/g, /className="toolbar"/g];
  let bad = 0;
  for (const f of srcFiles.filter((f) => f.startsWith('src/tools/'))) {
    const t = read(f);
    for (const re of banned) {
      for (const m of t.matchAll(re)) {
        bad += 1;
        fail('R2 工具页无标题栏', f, lineOf(t, m.index), `出现 ${re}，工具名只放系统标题栏与导航`);
      }
    }
  }
  if (!bad) pass('R2 工具页无标题栏');
}

/* 3. 导航选中块取工具页底色，不许用纯白 --bg-primary */
{
  const css = read('src/styles/app.css');
  const m = css.match(/\.nav-mark \{[\s\S]*?\}/);
  const ok = m && !/background:\s*var\(--bg-primary\)/.test(m[0]) && /--bg-grouped-primary/.test(m[0] + css);
  if (ok) pass('R3 导航选中块取工具页底色');
  else fail('R3 导航选中块取工具页底色', 'src/styles/app.css', m ? lineOf(css, css.indexOf(m[0])) : 1, '.nav-mark 必须用 --bg-grouped-primary');
}

/* 4. 导出侧禁 SELECT *（加列不许影响原有版式读数） */
{
  const exportRs = [
    'src-tauri/crates/urbsafe-core/src/inspectdoc.rs',
    'src-tauri/crates/urbsafe-core/src/inspectpdf.rs',
    'src-tauri/crates/urbsafe-core/src/penaltydoc.rs',
    'src-tauri/crates/urbsafe-core/src/penaltypdf.rs',
    'src-tauri/crates/urbsafe-core/src/logpdf.rs',
    'src-tauri/crates/urbsafe-core/src/ledger.rs',
    'src-tauri/crates/urbsafe-core/src/pack.rs',
  ];
  let bad = 0;
  for (const f of exportRs) {
    if (!existsSync(join(ROOT, f))) continue;
    const t = read(f);
    for (const m of t.matchAll(/SELECT\s+\*\s+FROM/gi)) {
      bad += 1;
      fail('R4 导出侧禁 SELECT *', f, lineOf(t, m.index), '改成显式列名');
    }
  }
  if (!bad) pass('R4 导出侧禁 SELECT *');
}

/* 5. 前端不许手拼 urbsafe:// 协议，一律走 api.photoUrl() */
{
  let bad = 0;
  for (const f of srcFiles.filter((f) => /\.tsx?$/.test(f))) {
    const t = read(f);
    for (const m of t.matchAll(/urbsafe:\/\//g)) {
      bad += 1;
      fail('R5 禁手拼照片协议', f, lineOf(t, m.index), '用 api.photoUrl()');
    }
  }
  if (!bad) pass('R5 禁手拼照片协议');
}

/* 6. 照片/签名不许以 base64 落库：写库语句里出现 data:image 就是走回头路
     （导出/测试里出现 base64 是正常的——docx 内嵌图片、用例输入——所以只查 INSERT/UPDATE 行） */
{
  let bad = 0;
  for (const f of walk('src-tauri').filter((f) => f.endsWith('.rs') && !f.includes('/target/'))) {
    const t = read(f);
    t.split('\n').forEach((line, i) => {
      if (!/INSERT\s+INTO|UPDATE\s+[a-z_]+\s+SET/i.test(line)) return;
      if (!/data:image|;base64,/.test(line)) return;
      bad += 1;
      fail('R6 base64 不许进库', f, i + 1, '照片/签名只存相对路径，字节走 media::store()');
    });
  }
  if (!bad) pass('R6 base64 不许进库');
}

/* 7. src/tools 下每个工具目录都要在 registry.tsx 里注册，否则永远点不到 */
{
  const dirs = readdirSync(join(ROOT, 'src/tools')).filter((n) =>
    statSync(join(ROOT, 'src/tools', n)).isDirectory(),
  );
  const reg = read('src/tools/registry.tsx');
  let bad = 0;
  for (const d of dirs) {
    const file = join('src/tools', d, `${d.charAt(0).toUpperCase()}${d.slice(1)}Tool.tsx`).replace(/\\/g, '/');
    const anyTool = walk(`src/tools/${d}`).some((f) => /Tool\.tsx$/.test(f));
    if (!anyTool) continue;
    const name = walk(`src/tools/${d}`).find((f) => /Tool\.tsx$/.test(f)).split('/').pop().replace('.tsx', '');
    if (!reg.includes(`'./${d}/${name}'`) && !reg.includes(`./${d}/${name}`)) {
      bad += 1;
      fail('R7 工具必须注册', file, 1, `registry.tsx 里没有 ${name}`);
    }
  }
  if (!bad) pass('R7 工具必须注册');
}

/* 8. 构建脚本必须仍是类型检查 + 打包（别把 tsc 悄悄去掉） */
{
  const pkg = JSON.parse(read('package.json'));
  const ok = /tsc --noEmit/.test(pkg.scripts.build) && /vite build/.test(pkg.scripts.build);
  if (ok) pass('R8 build 先 tsc 再 vite');
  else fail('R8 build 先 tsc 再 vite', 'package.json', 1, 'build 必须是 tsc --noEmit && vite build');
}

/* 9. 命令表不许漂移：界面的每个 #[tauri::command] 都要在 core 的 api::COMMANDS 里有一份，
 *    反过来 api 里注册的命令也必须真的挂在界面上（agent 走 CLI 时靠这张表） */
{
  const main = read('src-tauri/src/main.rs');
  const api = read('src-tauri/crates/urbsafe-core/src/api.rs');
  const uiCmds = new Set();
  for (const m of main.matchAll(/#\[tauri::command[^\]]*\]\s*(?:pub\s+)?(?:async\s+)?fn\s+([a-z0-9_]+)/g)) uiCmds.add(m[1]);
  const apiCmds = new Set();
  for (const m of api.matchAll(/spec!\("([a-z0-9_]+)"/g)) apiCmds.add(m[1]);
  let bad = 0;
  for (const c of uiCmds) {
    if (!apiCmds.has(c)) {
      bad += 1;
      fail('R9 命令表不许漂移', 'src-tauri/crates/urbsafe-core/src/api.rs', 1, `界面有 ${c}，api::COMMANDS 里没有`);
    }
  }
  for (const c of apiCmds) {
    if (!uiCmds.has(c)) {
      bad += 1;
      fail('R9 命令表不许漂移', 'src-tauri/src/main.rs', 1, `api 里有 ${c}，界面没挂这个命令`);
    }
  }
  if (!bad) pass(`R9 命令表不许漂移（${uiCmds.size} 条）`);
}

/* 10. 工具条控件统一 32px：宿主那份在 app.css 的「工具条控件统一」块里，
 *     插件自己在 style.css 里跟；高度只许 28 / 32（mini / 常规），
 *     出现 36 / 40 / 44 就是又长回去了——工具条看起来会参差。 */
{
  const BAR_SEL = /(\.(ls|proc|dl|kb|rl|tpl)-(bar|btn|chip|dir|search|toolbar)|\.tpl-q\b|\.risk-lite (button|input|select)|\bproc-dir\b|\bdl-dir\b)/;
  /* 图标 svg / 箭头是 14px 的正常尺寸，不算控件高度 */
  const SKIP_SEL = /svg|chev|caret|icon/;
  const ALLOWED = new Set([28, 32]);
  let bad = 0;

  const css = read('src/styles/app.css');
  if (!/工具条控件统一/.test(css)) {
    bad += 1;
    fail('R10 工具条控件统一 32px', 'src/styles/app.css', 1, '缺「工具条控件统一」区块，别把工具条高度规则删掉');
  }

  const pluginCss = walk('plugins').filter((f) => f.endsWith('.css'));
  for (const f of pluginCss) {
    const t = read(f);
    const re = /([^{}]+)\{([^}]*)\}/g;
    let m;
    while ((m = re.exec(t))) {
      const sel = m[1].trim();
      const body = m[2];
      if (!BAR_SEL.test(sel) || SKIP_SEL.test(sel)) continue;
      const h = body.match(/(?:^|[;\s])height:\s*(\d+)px/);
      if (!h) continue;
      const v = Number(h[1]);
      if (!ALLOWED.has(v)) {
        bad += 1;
        fail('R10 工具条控件统一 32px', f, lineOf(t, m.index), `${sel} 高 ${v}px，工具条只许 28/32`);
      }
    }
  }
  if (!bad) pass('R10 工具条控件统一 32px');
}

const bad = results.filter((r) => !r.ok);
const warns = results.filter((r) => r.warn);
for (const r of results) {
  if (r.warn) console.log(`WARN  ${r.rule}  ${r.file}:${r.line}  ${r.msg}`);
  else if (r.ok) console.log(`PASS  ${r.rule}`);
  else console.log(`FAIL  ${r.rule}  ${r.file}:${r.line}  ${r.msg}`);
}
const tail = [];
if (warns.length) tail.push(`${warns.length} 条已知欠账（不拦构建，见 DEBT）`);
if (bad.length) tail.push(`${bad.length} 条不符合约定（见 .agents/lessons.md）`);
console.log(tail.length ? `\n${tail.join('，')}` : '\n约定自检全部通过');
process.exit(bad.length === 0 ? 0 : 1);