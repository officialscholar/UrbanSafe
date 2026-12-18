// 校验 SafetyLogTool.tsx 里 toggleToken 的行为：点一下带入、再点一下撤掉，撤中间项不会把两侧粘死。
// 直接调用源码里的实现（不复制粘贴），源码改了就跟着变。
import { readFileSync } from 'node:fs';

const src = readFileSync(new URL('../src/tools/safetylog/SafetyLogTool.tsx', import.meta.url), 'utf8');
const pick = (name) => {
  const start = src.indexOf(`function ${name}(`);
  if (start < 0) throw new Error(`找不到 ${name}`);
  // 从函数名开始，按花括号配平截取整段
  let i = src.indexOf('{', start);
  let depth = 0;
  for (let j = i; j < src.length; j += 1) {
    if (src[j] === '{') depth += 1;
    else if (src[j] === '}') {
      depth -= 1;
      if (depth === 0) return src.slice(start, j + 1);
    }
  }
  throw new Error(`${name} 括号不配平`);
};

const constOf = (name) => {
  const at = src.indexOf(`const ${name} =`);
  // 单行箭头函数以「;\n」收尾（正则里的分号后面不是换行，不会被截断）
  return src.slice(at, src.indexOf(';\n', at) + 1);
};

// 源码是 TypeScript，这里只去掉简单类型标注再当 JavaScript 跑
const js = (s) => s.replace(/:\s*(string|number|boolean|void|Node)\b(\s*\|\s*null)?/g, '');

const code = `${js(constOf('trimEdge'))}\n${js(pick('toggleToken'))}\nexport { toggleToken };`;
const mod = await import(`data:text/javascript;base64,${Buffer.from(code).toString('base64')}`);
const { toggleToken } = mod;

const cases = [
  // [说明, 原值, token, match, 期望]
  ['空值点击 → 直接写入', '', '高处作业', '高处作业', '高处作业'],
  ['追加第二项 → 中文分号分隔', '高处作业', '动火作业', '动火作业', '高处作业；动火作业'],
  ['重复点击 → 撤掉唯一项', '高处作业', '高处作业', '高处作业', ''],
  ['撤掉末尾项', '高处作业；动火作业', '动火作业', '动火作业', '高处作业'],
  ['撤掉开头项不粘分号', '高处作业；动火作业；交叉施工', '高处作业', '高处作业', '动火作业；交叉施工'],
  ['撤掉中间项两边不粘连', '高处作业；动火作业；交叉施工', '动火作业', '动火作业', '高处作业；交叉施工'],
  ['带中文句号的末尾 → 先清尾再追加', '模板支撑体系搭拆。', '交叉施工', '交叉施工', '模板支撑体系搭拆；交叉施工'],
  ['班组按名字认，人数不同也算已带入', '木工班组 32 人；钢筋班组 18 人', '钢筋班组 18 人', '钢筋班组', '木工班组 32 人'],
  ['班组人数变化后仍能撤掉', '木工班组 22 人', '木工班组 32 人', '木工班组', ''],
];

let bad = 0;
for (const [name, value, token, match, want] of cases) {
  const got = toggleToken(value, token, match);
  const ok = got === want;
  if (!ok) bad += 1;
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}\n      得到「${got}」${ok ? '' : ` 期望「${want}」`}`);
}
console.log(bad === 0 ? `\n全部 ${cases.length} 条通过` : `\n${bad} 条不通过`);
process.exit(bad === 0 ? 0 : 1);