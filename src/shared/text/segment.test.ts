import { describe, expect, it } from 'vitest';
import { countUnits, segmentPhrases, splitSentences } from './segment';

describe('countUnits', () => {
  it('counts words for English', () => {
    expect(countUnits('The quick, brown fox.', 'en')).toEqual({ unit: 'words', count: 4 });
  });
  it('counts characters without punctuation for Japanese', () => {
    expect(countUnits('今日は、晴れ。', 'ja')).toEqual({ unit: 'chars', count: 5 });
  });
});

describe('splitSentences', () => {
  it('splits English and Japanese sentences', () => {
    expect(splitSentences('One. Two!  Three?', 'en')).toEqual(['One.', 'Two!', 'Three?']);
    expect(splitSentences('晴れ。雨。', 'ja')).toEqual(['晴れ。', '雨。']);
  });
});

describe('segmentPhrases', () => {
  it('uses BudouX phrases for Japanese (PoC-4: phrases, not single particles)', () => {
    const units = segmentPhrases('私は本を読んでいる。', 'ja');
    expect(units.join('')).toBe('私は本を読んでいる。');
    expect(units).toContain('読んでいる。');
    // Intl.Segmenter would give "読ん" / "で" / "いる"
    expect(units).not.toContain('で');
  });
  it('splits space-separated languages into words with trailing punctuation kept', () => {
    expect(segmentPhrases('Hello,  big world.', 'en')).toEqual(['Hello,', 'big', 'world.']);
  });
  it.each([
    ['lo', 'ສະບາຍດີ'],
    ['zh', '我们今天去公园散步。'],
  ])('falls back to Intl.Segmenter words without a bundled parser (%s)', (lang, text) => {
    const units = segmentPhrases(text, lang);
    expect(units.length).toBeGreaterThan(0);
    expect(units.join('')).toBe(text);
    // punctuation is attached to the previous unit, never a unit of its own
    expect(units.some((u) => /^[\p{P}]+$/u.test(u))).toBe(false);
  });
  it('drops whitespace-only units for unknown tags', () => {
    expect(segmentPhrases(' a b ', 'not a tag')).toEqual(['a', 'b']);
  });
});
