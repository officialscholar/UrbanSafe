/**
 * 「检查记录」正文与隐患表之间的同步规则（纯函数，单测见 __tests__/recordText.test.ts）。
 *
 * 一条隐患在正文里写成一行「序号＋部位＋隐患情况」：
 *   第 1 条：部位「复配搅拌站旁基坑」+ 情况「无临边防护」→「1、复配搅拌站旁基坑无临边防护」
 *
 * 正文历史上写进去过三种样子，同步时都要认，否则旧串对不上会被当成「用户改过」、
 * 把新内容另起一段补在最前面（正文翻倍）：
 *   ①「序号＋部位＋情况」  —— 当前写法
 *   ②「部位＋情况」        —— 0.1.6 的写法
 *   ③「只写情况」          —— 更早的写法
 */

export type HazardLine = { location: string; detail: string };

/** 一条隐患压成正文里的一行（部位＋情况，不带序号） */
function bodyLine(h: HazardLine): string {
  const loc = h.location.trim();
  const detail = h.detail.trim();
  if (!detail) return '';
  if (!loc || detail.startsWith(loc)) return detail;
  // 部位以标点收尾就直接接上；部位末位与情况首位都不是汉字（如「3#」+「1.2m 护栏」）补一个空格
  if (/[，,、；;。.：:]$/.test(loc)) return `${loc}${detail}`;
  const cjk = /[\u4e00-\u9fa5]/;
  const gap = !cjk.test(loc.slice(-1)) && !cjk.test(detail.charAt(0)) ? ' ' : '';
  return `${loc}${gap}${detail}`;
}

/** 隐患表 → 正文里的那几行：「序号、部位＋隐患情况」；情况为空的条目不占行、也不占号 */
export function hazardLines(hazards: HazardLine[]): string {
  return hazards
    .map(bodyLine)
    .filter(Boolean)
    .map((line, i) => `${i + 1}、${line}`)
    .join('\n');
}

/** 0.1.6 的写法：有部位、没序号。只用来认出老正文，不用于写入 */
export function hazardLinesUnnumbered(hazards: HazardLine[]): string {
  return hazards.map(bodyLine).filter(Boolean).join('\n');
}

/** 更早的写法：一行一条，只写隐患情况、不带部位。同样只用于认老正文 */
export function hazardLinesPlain(hazards: { detail: string }[]): string {
  return hazards
    .map((h) => h.detail.trim())
    .filter(Boolean)
    .join('\n');
}

/**
 * 在正文里把「上次自动写入的那一段」整段换成 next，用户自己补的内容（整改要求、复查情况）原样保留。
 * cands 是这一段可能被写进去过的各种旧文本，长的先试（避免短串先在长串里误中）。
 */
function replaceBlock(text: string, cands: string[], next: string): string {
  const list = cands.filter((p) => p.trim() && p !== next);
  list.sort((a, b) => b.length - a.length);
  if (list.length === 0) {
    if (!next) return text;
    const rest = text.replace(/^\n+/, '');
    return rest ? `${next}\n${rest}` : next;
  }
  for (const p of list) {
    const at = text.indexOf(p);
    if (at < 0) continue;
    const before = text.slice(0, at);
    let after = text.slice(at + p.length);
    if (!before) after = after.replace(/^\n+/, '');
    if (!next) return (before + after).replace(/^\n+/, '');
    if (!before) return after ? `${next}\n${after}` : next;
    return before + next + after;
  }
  // 用户把自动写入的那几行改过了：不动他写的内容，只把新的补在最前面
  if (!next) return text;
  const rest = text.replace(/^\n+/, '');
  return rest ? `${next}\n${rest}` : next;
}

/**
 * 把隐患表的增删改变成「检查记录」正文的变化：
 * 只替换上次自动写入的那一段，用户自己在后面补的内容原样保留。
 * prevAlt 是老写法（只有隐患情况），用来认出「自动写入的那一段」。
 */
export function syncRecordText(text: string, prev: string, next: string, prevAlt = ''): string {
  if (prev === next) return text;
  return replaceBlock(text, [prev, prevAlt], next);
}

/** 隐患表变了就同步正文：写入「序号＋部位＋情况」，同时认两代旧写法 */
export function syncHazardText(text: string, before: HazardLine[], after: HazardLine[]): string {
  const next = hazardLines(after);
  if (hazardLines(before) === next) return text;
  return replaceBlock(
    text,
    [hazardLines(before), hazardLinesUnnumbered(before), hazardLinesPlain(before)],
    next,
  );
}