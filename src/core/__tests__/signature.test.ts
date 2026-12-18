import { describe, expect, it } from 'vitest';
import { allSigOff, sigOn, toggleSigOff } from '../signature';

/* 这些函数直接决定「导出的文书上贴签名还是打名字」，
   而且老单据的 sigOff 是空串——空串必须等于「全贴」，否则重新导出就和旧版不逐字节一致了。 */

describe('sigOn', () => {
  it('空串 / undefined 一律视为贴签名（老单据的默认行为，不能改）', () => {
    expect(sigOn('', 'issuer')).toBe(true);
    expect(sigOn(undefined, 'issuer')).toBe(true);
  });

  it('名单里的 key 不贴，名单外照贴', () => {
    expect(sigOn('issuer,manager', 'issuer')).toBe(false);
    expect(sigOn('issuer,manager', 'inspector')).toBe(true);
  });

  it('忽略大小写与空格', () => {
    expect(sigOn(' Issuer , manager ', 'issuer')).toBe(false);
  });
});

describe('toggleSigOff', () => {
  it('点一下从贴签名切成打名字，再点回来', () => {
    const off = toggleSigOff('', 'issuer');
    expect(off).toBe('issuer');
    expect(sigOn(off, 'issuer')).toBe(false);
    expect(sigOn(toggleSigOff(off, 'issuer'), 'issuer')).toBe(true);
  });

  it('只动当前这一栏，其他栏不受影响', () => {
    const off = toggleSigOff('manager', 'issuer');
    expect(sigOn(off, 'manager')).toBe(false);
    expect(sigOn(off, 'issuer')).toBe(false);
  });

  it('切换后不留下空项或重复项', () => {
    const off = toggleSigOff('issuer,manager', 'issuer');
    expect(off.split(',').filter(Boolean)).toEqual(['manager']);
  });
});

describe('allSigOff', () => {
  it('把多个签字位串成名单', () => {
    expect(allSigOff(['a', 'b'])).toBe('a,b');
    expect(sigOn(allSigOff(['a', 'b']), 'b')).toBe(false);
  });
});