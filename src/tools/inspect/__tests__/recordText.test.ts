import { describe, expect, it } from 'vitest';
import {
  hazardLines,
  hazardLinesPlain,
  hazardLinesUnnumbered,
  syncHazardText,
  syncRecordText,
} from '../recordText';

const H = (location: string, detail: string) => ({ location, detail });

describe('hazardLines：隐患写成「序号、部位＋隐患情况」', () => {
  it('部位与情况连写，前面带序号', () => {
    expect(hazardLines([H('复配搅拌站旁基坑', '无临边防护')])).toBe(
      '1、复配搅拌站旁基坑无临边防护',
    );
  });

  it('情况里已经带了部位就不重复拼', () => {
    expect(hazardLines([H('基坑', '基坑无临边防护')])).toBe('1、基坑无临边防护');
  });

  it('没有部位时只写情况', () => {
    expect(hazardLines([H('', '未系安全带')])).toBe('1、未系安全带');
  });

  it('部位以标点收尾直接接上', () => {
    expect(hazardLines([H('2#楼东侧，', '临边防护缺失')])).toBe('1、2#楼东侧，临边防护缺失');
  });

  it('两侧都是西文/数字时补空格', () => {
    expect(hazardLines([H('3#', '1.2m 防护栏缺失')])).toBe('1、3# 1.2m 防护栏缺失');
  });

  it('情况为空的条目不占行、也不占号', () => {
    expect(hazardLines([H('基坑', ''), H('塔吊', '限位失效')])).toBe('1、塔吊限位失效');
  });

  it('多条目按顺序一行一条、序号连续', () => {
    expect(hazardLines([H('基坑', '无临边防护'), H('塔吊', '限位失效'), H('', '未系安全带')])).toBe(
      '1、基坑无临边防护\n2、塔吊限位失效\n3、未系安全带',
    );
  });
});

describe('syncHazardText：正文跟着隐患表走', () => {
  const before = [H('基坑', '无临边防护'), H('塔吊', '限位失效')];
  const after = [H('复配搅拌站旁基坑', '无临边防护'), H('塔吊', '限位失效')];

  it('最早的老记录只写情况：改一条就整段换成新写法，不追加、不翻倍', () => {
    const text = hazardLinesPlain(before); // 「无临边防护\n限位失效」
    const out = syncHazardText(text, before, after);
    expect(out).toBe('1、复配搅拌站旁基坑无临边防护\n2、塔吊限位失效');
    expect(out.split('\n')).toHaveLength(2);
  });

  it('0.1.6 写的「部位＋情况」无序号：也整段换成带序号的', () => {
    const text = hazardLinesUnnumbered(before); // 「基坑无临边防护\n塔吊限位失效」
    const out = syncHazardText(text, before, after);
    expect(out).toBe('1、复配搅拌站旁基坑无临边防护\n2、塔吊限位失效');
    expect(out.split('\n')).toHaveLength(2);
  });

  it('已经带人工补充的内容原样保留在后面', () => {
    const text = `${hazardLinesPlain(before)}\n整改要求：两日内完成`;
    const out = syncHazardText(text, before, after);
    expect(out).toBe(
      '1、复配搅拌站旁基坑无临边防护\n2、塔吊限位失效\n整改要求：两日内完成',
    );
  });

  it('正文已是新写法：再改一条仍然只有两行', () => {
    const text = hazardLines(before);
    const out = syncHazardText(text, before, after);
    expect(out).toBe('1、复配搅拌站旁基坑无临边防护\n2、塔吊限位失效');
  });

  it('新增一条隐患追加到末尾那一行之后', () => {
    const next = [...before, H('水泵房', '外架基础悬空')];
    const out = syncHazardText(hazardLines(before), before, next);
    expect(out.split('\n')).toHaveLength(3);
    expect(out.endsWith('3、水泵房外架基础悬空')).toBe(true);
  });

  it('删掉一条隐患，正文对应行一起消失、剩下的重新编号', () => {
    const next = [H('塔吊', '限位失效')];
    const out = syncHazardText(hazardLines(before), before, next);
    expect(out).toBe('1、塔吊限位失效');
  });

  it('隐患表与正文对不上时不动用户写的正文，只把新的补在最前面', () => {
    const text = '施工便道积水\n塔吊限位失效'; // 用户手改过，与隐患表不一致
    const out = syncHazardText(text, before, after);
    expect(out.startsWith('1、复配搅拌站旁基坑无临边防护')).toBe(true);
    expect(out).toContain('施工便道积水');
    expect(out).toContain('塔吊限位失效');
  });
});

describe('syncRecordText：边界', () => {
  it('前后一致时原样返回', () => {
    expect(syncRecordText('甲\n乙', '甲\n乙', '甲\n乙')).toBe('甲\n乙');
  });

  it('正文为空时写入隐患段落', () => {
    expect(syncRecordText('', '', '甲\n乙')).toBe('甲\n乙');
  });

  it('隐患全清空时只剩用户补充的内容', () => {
    expect(syncRecordText('甲\n乙\n整改要求：两日内完成', '甲\n乙', '')).toBe('整改要求：两日内完成');
  });
});