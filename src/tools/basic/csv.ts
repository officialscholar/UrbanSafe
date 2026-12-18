/** 导出台账 / 通讯录用的 CSV 拼装 */

/** CSV 单元格：逗号、引号、换行都要转义，不然 Excel 里会串列 */
export const csvCell = (value: string | number): string => {
  const s = String(value ?? '');
  // 已经是 ="..." 形式的文本公式（身份证号等）原样写出，不再包引号
  if (/^="[^"]*"$/.test(s)) return s;
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};

/**
 * 身份证号、手机号、纯数字证号：CSV 里写成 ="..."，
 * Excel 才会按文本完整显示，否则会变成 5.13E+17 或末位变 0。
 */
export const textCell = (value: string): string => (/^\d{6,}$/.test(value) ? `="${value}"` : value);

export const csvText = (rows: (string | number)[][]): string =>
  rows.map((r) => r.map(csvCell).join(',')).join('\n');

/** 导出文件名用的本地日期：20261212 */
export const todayStamp = (): string => {
  const d = new Date();
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}`;
};