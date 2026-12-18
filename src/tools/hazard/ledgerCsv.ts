import type { HazardLedgerRow, HazardStatus } from '@/core/types';

/* 隐患台账的公共口径与 CSV 拼装。
   台账页与总览「导出本月全套」共用这一份，保证两边导出的列、列序、单元格写法完全一致。
   列数锁死 11 列（AGENTS 第七节），要加信息另起文件，不许往这里加列。 */

const pad = (n: number) => String(n).padStart(2, '0');

export const todayStr = (): string => {
  const d = new Date();
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
};

/** 状态怎么来的：库里已经有值就以库里为准；空值 = 有整改后照片算已整改，否则未整改 */
export const statusOf = (row: HazardLedgerRow): HazardStatus => {
  if (row.status === '已整改' || row.status === '已复核' || row.status === '未整改') return row.status;
  return row.hasAfter ? '已整改' : '未整改';
};

export const isOverdue = (row: HazardLedgerRow): boolean =>
  !!row.deadline && row.deadline < todayStr() && statusOf(row) !== '已复核';

const csvCell = (text: string | number): string => {
  const s = String(text ?? '');
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};

export function stampName(): string {
  const d = new Date();
  return `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}-${pad(d.getHours())}${pad(
    d.getMinutes(),
  )}`;
}

/** 台账 CSV 正文（不含 BOM）；行序与台账页一致，调用方传什么就导什么 */
export function buildLedgerCsv(rows: HazardLedgerRow[]): string {
  const head = [
    '检查日期',
    '检查编号',
    '受检单位',
    '部位',
    '隐患情况',
    '整改期限',
    '罚款（元/条）',
    '整改状态',
    '复核日期',
    '复核说明',
    '逾期',
  ];
  const lines = [head.join(',')];
  rows.forEach((r) => {
    lines.push(
      [
        r.checkDate,
        r.serial,
        r.unit,
        r.location,
        r.detail,
        r.deadline,
        r.finePerItem,
        statusOf(r),
        r.reviewDate,
        r.reviewNote,
        isOverdue(r) ? '逾期' : '',
      ]
        .map(csvCell)
        .join(','),
    );
  });
  return lines.join('\n');
}