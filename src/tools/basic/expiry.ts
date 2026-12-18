/** 证照到期提醒：人员证书 + 单位安全生产许可证，60 天内到期或已过期。
 *  总览页与基础数据页共用一个口径，两边数字不会对不上。 */

import type { Org, Person } from '@/core/types';
import { daysUntil, expiryTone, shortExpiry } from './dates';

/** 提前多少天开始提醒 */
export const EXPIRY_WARN_DAYS = 60;

export interface ExpiryItem {
  /** 人员 id 或单位 id，用作 key */
  id: string;
  kind: 'person' | 'org';
  /** 主体：人员姓名 / 单位名称 */
  who: string;
  /** 证书名：证书类型 / 安全生产许可证 */
  cert: string;
  date: string;
  /** 已过期红、60 天内橙 */
  tone: 'red' | 'orange';
  /** 距今天数，负数表示已过期 */
  days: number;
  /** 「剩 12 天」「过期 3 天」 */
  short: string;
}

/** 汇总到期项：先已过期、再快到期，同一天按主体名排 */
export function collectExpiring(persons: Person[], orgs: Org[]): ExpiryItem[] {
  const items: ExpiryItem[] = [];

  persons.forEach((p) => {
    const tone = expiryTone(p.certExpire);
    if (!tone) return;
    items.push({
      id: p.id,
      kind: 'person',
      who: p.name,
      cert: p.certType || '证件',
      date: p.certExpire,
      tone,
      days: daysUntil(p.certExpire) ?? 0,
      short: shortExpiry(p.certExpire),
    });
  });

  orgs.forEach((o) => {
    const tone = expiryTone(o.licenseExpire);
    if (!tone) return;
    items.push({
      id: o.id,
      kind: 'org',
      who: o.name,
      cert: '安全生产许可证',
      date: o.licenseExpire,
      tone,
      days: daysUntil(o.licenseExpire) ?? 0,
      short: shortExpiry(o.licenseExpire),
    });
  });

  return items.sort((a, b) => a.days - b.days || a.who.localeCompare(b.who, 'zh'));
}