/**
 * 「检查记录」正文与隐患表之间的同步规则（纯函数，单测见 __tests__/recordText.test.ts）。
 *
 * 一条隐患在正文里写成一行「部位＋隐患情况」：
 *   部位「复配搅拌站旁基坑」+ 情况「无临边防护」→「复配搅拌站旁基坑无临边防护」
 *
 * 老记录的正文里只写了隐患情况（没有部位）。这里同时认这两种写法：
 * 用户一改隐患表，正文里那一段就整段换成新写法，而不是因为对不上旧串、
 * 被当成「用户改过」把新内容另起一段补在最前面（那会让正文翻倍）。
 */

export type HazardLine = { location: string; detail: string };

/** 隐患表 → 正文里的那几行（新写法：部位＋隐患情况；情况为空的条目不占行） */
export function hazardLines(hazards: HazardLine[]): string {
  return hazards
    .map((h) => {
      const loc = h.location.trim();
      const detail = h.detail.trim();
      if (!detail) return '';
      if (!loc || detail.startsWith(loc)) return detail;
      // 部位以标点收尾就直接接上；部位末位与情况首位都不是汉字（如「3#」+「1.2m 护栏」）补一个空格
      if (/[，,、；;。.：:]$/.test(loc)) return `${loc}${detail}`;
      const cjk = /[\u4e00-\u9fa5]/;
      const gap = !cjk.test(loc.slice(-1)) && !cjk.test(detail.charAt(0)) ? ' ' : '';
      return `${loc}${gap}${detail}`;
    })
    .filter(Boolean)
    .join('\n');
}

/** 老记录里的写法：一行一条，只写隐患情况、不带部位 */
export function hazardLinesPlain(hazards: { detail: string }[]): string {
  return hazards
    .map((h) => h.detail.trim())
    .filter(Boolean)
    .join('\n');
}

/**
 * 把隐患表的增删改变成「检查记录」正文的变化：
 * 只替换上次自动写入的那一段，用户自己在后面补的内容（整改要求、复查情况）原样保留。
 * prevAlt 是老写法（只有隐患情况），用来认出「自动写入的那一段」。
 */
export function syncRecordText(text: string, prev: string, next: string, prevAlt = ''): string {
  if (prev === next) return text;
  const cands = [prev, prevAlt].filter((p) => p.trim() && p !== next);
  cands.sort((a, b) => b.length - a.length); // 长的先试，避免短串先在长串里误中
  if (cands.length === 0) {
    if (!next) return text;
    const rest = text.replace(/^\n+/, '');
    return rest ? `${next}\n${rest}` : next;
  }
  for (const p of cands) {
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

/** 隐患表变了就同步正文：新写法「部位＋情况」，同时认老记录的旧写法 */
export function syncHazardText(text: string, before: HazardLine[], after: HazardLine[]): string {
  return syncRecordText(text, hazardLines(before), hazardLines(after), hazardLinesPlain(before));
}