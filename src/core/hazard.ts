/* 危大工程判定：与 Rust 侧 hazardwork.rs 同一套规则、同一套算法。
   规则不在这里写死——`hw_bootstrap` 把 8 类 32 条的判据树下发下来，
   这里只负责求值，保证「界面上看到的等级」和「后端存进库的等级」不会两样。 */

import type {
  HazardParamSpec,
  HazardRule,
  HazardStandard,
  HazardVerdict,
  HazardWorkLevel,
} from './types';

export type Values = Record<string, number>;

export const LEVEL_LABEL: Record<HazardWorkLevel, string> = {
  none: '非危大',
  danger: '危大工程',
  over: '超危大工程',
};

export const LEVEL_SHORT: Record<HazardWorkLevel, string> = {
  none: '非危大',
  danger: '危大',
  over: '超危大',
};

export const levelTone = (level: string): 'default' | 'orange' | 'red' | 'blue' => {
  if (level === 'over') return 'red';
  if (level === 'danger') return 'orange';
  if (level === 'none') return 'default';
  return 'blue';
};

export const blankValues = (specs: HazardParamSpec[]): Values => {
  const out: Values = {};
  specs.forEach((s) => {
    out[s.key] = 0;
  });
  return out;
};

const num = (v: number): string =>
  Math.abs(v - Math.round(v)) < 1e-9 ? String(Math.round(v)) : v.toFixed(2);

const specOf = (specs: HazardParamSpec[], key: string): HazardParamSpec | undefined =>
  specs.find((s) => s.key === key);

const condOk = (c: { key: string; op: string; value: number }, values: Values): boolean => {
  const v = values[c.key] ?? 0;
  switch (c.op) {
    case '>=':
      return v >= c.value;
    case '>':
      return v > c.value;
    case '<=':
      return v <= c.value;
    case '<':
      return v < c.value;
    default:
      return Math.abs(v - c.value) < 1e-9;
  }
};

const condText = (
  c: { key: string; op: string; value: number },
  values: Values,
  specs: HazardParamSpec[],
): string => {
  const spec = specOf(specs, c.key);
  const label = spec?.label ?? c.key;
  const unit = spec?.unit ?? '';
  return `${label} ${num(values[c.key] ?? 0)} ${c.op} ${num(c.value)}${unit}`;
};

const condNeed = (c: { key: string; op: string; value: number }, specs: HazardParamSpec[]): string => {
  const spec = specOf(specs, c.key);
  const label = spec?.label ?? c.key;
  const unit = spec?.unit ?? '';
  return `${label} ${c.op} ${num(c.value)}${unit}`;
};

export function evalRule(
  rule: HazardRule,
  values: Values,
  specs: HazardParamSpec[],
): { ok: boolean; why: string[] } {
  switch (rule.kind) {
    case 'always':
      return { ok: true, why: ['无规模门槛，采用即成立（一律）'] };
    case 'never':
      return { ok: false, why: [] };
    case 'any': {
      const hits = rule.cond.filter((c) => condOk(c, values)).map((c) => condText(c, values, specs));
      if (!hits.length) {
        return { ok: false, why: [`未达到门槛：${rule.cond.map((c) => condNeed(c, specs)).join('；')}`] };
      }
      return { ok: true, why: hits };
    }
    case 'flagAny': {
      const hits = rule.keys
        .filter((k) => (values[k] ?? 0) > 0.5)
        .map((k) => specOf(specs, k)?.label ?? k);
      return { ok: hits.length > 0, why: hits };
    }
    case 'allOf': {
      let ok = true;
      const why: string[] = [];
      rule.of.forEach((r) => {
        const one = evalRule(r, values, specs);
        if (!one.ok) ok = false;
        why.push(...one.why);
      });
      return { ok, why };
    }
    case 'anyOf': {
      for (const r of rule.of) {
        const one = evalRule(r, values, specs);
        if (one.ok) return { ok: true, why: one.why };
      }
      return { ok: false, why: [] };
    }
    default:
      return { ok: false, why: [] };
  }
}

/** 与后端 hazardwork::judge 同序：先判危大，再判是否够超危大 */
export function judgeStd(item: HazardStandard, values: Values): HazardVerdict {
  const danger = evalRule(item.danger, values, item.params);
  if (!danger.ok) {
    return {
      level: 'none',
      reasons: danger.why.length ? danger.why : ['未落入危大范围'],
    };
  }
  const over = evalRule(item.over, values, item.params);
  return {
    level: over.ok ? 'over' : 'danger',
    reasons: [...danger.why, ...over.why],
  };
}

/** 台账里「关键参数」那一列：只列填过的，勾选项写标签；
    规格外的自定义参数（键 `x_名称`）跟在后面，格式与内置的一致 */
export function formatParams(
  specs: HazardParamSpec[],
  values: Values,
  units?: Record<string, string>,
): string {
  const out: string[] = [];
  specs.forEach((s) => {
    const v = values[s.key] ?? 0;
    if (s.kind === 'bool') {
      if (v > 0.5) out.push(s.label);
    } else if (Math.abs(v) > 1e-9) {
      out.push(`${s.label} ${num(v)}${s.unit}`);
    }
  });
  const known = new Set(specs.map((s) => s.key));
  Object.keys(values)
    .filter((k) => k.startsWith('x_') && !known.has(k))
    .forEach((k) => {
      const v = values[k] ?? 0;
      if (Math.abs(v) > 1e-9) out.push(`${k.slice(2)} ${num(v)}${units?.[k] ?? ''}`);
    });
  return out.join('；');
}