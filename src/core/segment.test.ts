import { describe, expect, it } from 'vitest';
import { readingUnits } from './segment';

describe('readingUnits', () => {
  it('uses BudouX phrases for Japanese (PoC-4: phrases, not single particles)', () => {
    const units = readingUnits('私は本を読んでいる。', 'ja');
    expect(units.join('')).toBe('私は本を読んでいる。');
    expect(units).toContain('読んでいる。');
    // Intl.Segmenter would give "読ん" / "で" / "いる"
    expect(units).not.toContain('で');
  });

  it('does not join across line breaks or keep leading spaces in Japanese', () => {
    expect(readingUnits('東京\n京都', 'ja')).toEqual(['東京', '京都']);
    const units = readingUnits('AI が 生成', 'ja');
    expect(units.every((u) => u === u.trim() && u.length > 0)).toBe(true);
    expect(units.join('')).toBe('AIが生成');
  });

  it('splits space-separated languages into words', () => {
    expect(readingUnits('Hello,  big world.', 'en')).toEqual(['Hello,', 'big', 'world.']);
  });

  it('uses Intl.Segmenter for no-space languages without a BudouX model (zh)', () => {
    const text = '我们今天去公园散步。';
    expect(readingUnits(text, 'zh').join('')).toBe(text);
  });
});
