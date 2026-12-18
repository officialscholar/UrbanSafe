/** 人员台账里跟日期 / 证件有关的换算与展示文案 */

/** 身份证号粗校验：15 位纯数字，或 18 位（前 17 位数字 + 数字/X） */
export const idCardLooksValid = (value: string): boolean => {
  const s = value.trim();
  if (s.length === 15) return /^\d{15}$/.test(s);
  if (s.length === 18) return /^\d{17}[\dXx]$/.test(s);
  return false;
};

/** 从身份证号推算年龄：18 位取第 7–14 位、15 位取第 7–12 位作为出生日期 */
export const ageFromIdCard = (value: string): number | null => {
  const s = value.trim();
  const birth =
    s.length === 18 ? s.slice(6, 14) : s.length === 15 ? `19${s.slice(6, 12)}` : '';
  if (!/^\d{8}$/.test(birth)) return null;
  const year = Number(birth.slice(0, 4));
  const month = Number(birth.slice(4, 6));
  const day = Number(birth.slice(6, 8));
  if (year < 1900 || month < 1 || month > 12 || day < 1 || day > 31) return null;
  const now = new Date();
  let age = now.getFullYear() - year;
  if (now.getMonth() + 1 < month || (now.getMonth() + 1 === month && now.getDate() < day)) {
    age -= 1;
  }
  return age > 0 && age < 120 ? age : null;
};

/** 距今天数：负数表示已过期 */
export const daysUntil = (date: string): number | null => {
  if (!date) return null;
  const d = new Date(`${date}T00:00:00`);
  if (Number.isNaN(d.getTime())) return null;
  const now = new Date();
  now.setHours(0, 0, 0, 0);
  return Math.round((d.getTime() - now.getTime()) / 86_400_000);
};

/** 到期配色：已过期红、60 天内橙 */
export const expiryTone = (date: string): 'red' | 'orange' | null => {
  const n = daysUntil(date);
  if (n === null) return null;
  if (n < 0) return 'red';
  if (n <= 60) return 'orange';
  return null;
};

export const expiryText = (date: string): string => {
  const n = daysUntil(date);
  if (n === null) return '—';
  if (n < 0) return `${date} · 已过期${Math.abs(n)}天`;
  if (n === 0) return `${date} · 今日到期`;
  return `${date} · 剩${n}天`;
};

/** 表格里只放短状态，日期单独一列显示，避免徽标被裁切 */
export const shortExpiry = (date: string): string => {
  const n = daysUntil(date);
  if (n === null) return '—';
  if (n < 0) return `过期${Math.abs(n)}天`;
  if (n === 0) return '今日到期';
  return `剩${n}天`;
};

/** 证书类型拆成「证书名 + 括号内容」，表格里分两行显示，避免长串被截断 */
export const certMain = (type: string): string => type.replace(/[（(].*?[）)]\s*$/, '').trim() || type;

export const certSub = (type: string): string => {
  const m = type.match(/[（(](.*?)[）)]\s*$/);
  return m ? m[1].trim() : '';
};