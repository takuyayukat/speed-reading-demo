import { describe, expect, it } from 'vitest';
import { katakanaToHiragana, normalizeForMatch, normalizeJa } from './normalize';

describe('normalizeForMatch', () => {
  it('removes width, quote and punctuation variation', () => {
    expect(normalizeForMatch('「ＡＢＣ」 です。')).toBe(normalizeForMatch('"abc"です'));
    expect(normalizeForMatch('He said, “Hi!”')).toBe('hesaidhi');
  });
});

describe('Japanese normalization', () => {
  it('converts katakana to hiragana', () => {
    expect(katakanaToHiragana('コーヒーをノム')).toBe('こーひーをのむ');
  });
  it('normalizeJa unifies width and kana and drops punctuation', () => {
    expect(normalizeJa('ｺｰﾋｰを、飲む。')).toBe('こーひーを飲む');
  });
});
