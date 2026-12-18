import { describe, expect, it } from 'vitest';
import type { HazardParamSpec, HazardStandard } from '../types';
import { blankValues, evalRule, judgeStd, levelTone } from '../hazard';

/* 危大工程判定的纯函数。后端 hazardwork::judge 是同一套口径（同样先判危大、再判超危大），
   这里盯住「等级只会是 none / danger / over 三档」和「门槛边界算不算」两件事。 */

const specs: HazardParamSpec[] = [
  { key: 'depth', label: '开挖深度', unit: 'm', kind: 'num', hint: '基坑开挖深度（m）' },
  { key: 'span', label: '跨度', unit: 'm', kind: 'num', hint: '结构跨度（m）' },
];

const std = (danger: HazardStandard['danger'], over: HazardStandard['over']): HazardStandard => ({
  code: 'T-1',
  cat: 'foundation',
  name: '测试项',
  basis: '',
  params: specs,
  danger,
  over,
}) as HazardStandard;

describe('evalRule', () => {
  it('任意一条条件满足就算命中', () => {
    const r = evalRule({ kind: 'any', cond: [{ key: 'depth', op: '>=', value: 3 }] }, { depth: 3 }, specs);
    expect(r.ok).toBe(true);
    expect(r.why.join()).toContain('开挖深度');
  });

  it('低于门槛不命中，并说明还差多少', () => {
    const r = evalRule({ kind: 'any', cond: [{ key: 'depth', op: '>=', value: 3 }] }, { depth: 2.9 }, specs);
    expect(r.ok).toBe(false);
    expect(r.why.join()).toContain('未达到门槛');
  });

  it('边界值算命中（>= 是闭区间，与后端一致）', () => {
    const rule = { kind: 'any' as const, cond: [{ key: 'span', op: '>=', value: 18 }] };
    expect(evalRule(rule, { span: 18 }, specs).ok).toBe(true);
    expect(evalRule(rule, { span: 17.99 }, specs).ok).toBe(false);
  });

  it('always / never', () => {
    expect(evalRule({ kind: 'always' }, {}, specs).ok).toBe(true);
    expect(evalRule({ kind: 'never' }, {}, specs).ok).toBe(false);
  });

  it('allOf 要全中，anyOf 中一个就够', () => {
    const a = { kind: 'any' as const, cond: [{ key: 'depth', op: '>=', value: 3 }] };
    const b = { kind: 'any' as const, cond: [{ key: 'span', op: '>=', value: 10 }] };
    expect(evalRule({ kind: 'allOf', of: [a, b] }, { depth: 4, span: 1 }, specs).ok).toBe(false);
    expect(evalRule({ kind: 'allOf', of: [a, b] }, { depth: 4, span: 12 }, specs).ok).toBe(true);
    expect(evalRule({ kind: 'anyOf', of: [a, b] }, { depth: 4, span: 1 }, specs).ok).toBe(true);
  });
});

describe('judgeStd', () => {
  it('不到危大门槛 → none', () => {
    const item = std(
      { kind: 'any', cond: [{ key: 'depth', op: '>=', value: 3 }] },
      { kind: 'never' },
    );
    expect(judgeStd(item, { depth: 1 }).level).toBe('none');
  });

  it('到危大但不到超危大 → danger', () => {
    const item = std(
      { kind: 'any', cond: [{ key: 'depth', op: '>=', value: 3 }] },
      { kind: 'any', cond: [{ key: 'depth', op: '>=', value: 5 }] },
    );
    expect(judgeStd(item, { depth: 4 }).level).toBe('danger');
  });

  it('同时够超危大 → over，且两类理由都带上', () => {
    const item = std(
      { kind: 'any', cond: [{ key: 'depth', op: '>=', value: 3 }] },
      { kind: 'any', cond: [{ key: 'depth', op: '>=', value: 5 }] },
    );
    const v = judgeStd(item, { depth: 6 });
    expect(v.level).toBe('over');
    expect(v.reasons.length).toBeGreaterThanOrEqual(2);
  });
});

describe('levelTone', () => {
  it('超危大偏红、危大偏橙，其余默认', () => {
    expect(levelTone('over')).toBe('red');
    expect(levelTone('danger')).toBe('orange');
    expect(levelTone('none')).toBe('default');
  });
});

describe('blankValues', () => {
  it('按参数规格给出默认 0，键与规格一致', () => {
    expect(blankValues(specs)).toEqual({ depth: 0, span: 0 });
  });

  it('空规格给空对象', () => {
    expect(blankValues([])).toEqual({});
  });
});