import { describe, expect, it } from 'vitest';
import {
  charMatchRate,
  compareJa,
  countUnits,
  diceCoefficient,
  hasDuplicateChoices,
  katakanaToHiragana,
  levenshtein,
  matchEvidence,
  normalizeForMatch,
  usesSpaces,
} from './text';

describe('usesSpaces', () => {
  it.each([
    ['en', true],
    ['de', true],
    ['ar', true],
    ['ko', true],
    ['ja', false],
    ['zh', false],
    ['th', false],
    ['qaa', true],
    ['not a tag', true],
  ])('%s -> %s', (lang, expected) => {
    expect(usesSpaces(lang)).toBe(expected);
  });
});

describe('countUnits', () => {
  it('counts words for English', () => {
    expect(countUnits('The quick, brown fox.', 'en')).toEqual({ unit: 'words', count: 4 });
  });
  it('counts characters without punctuation for Japanese', () => {
    expect(countUnits('今日は、晴れ。', 'ja')).toEqual({ unit: 'chars', count: 5 });
  });
});

describe('normalizeForMatch', () => {
  it('removes width, quote and punctuation variation', () => {
    expect(normalizeForMatch('「ＡＢＣ」 です。')).toBe(normalizeForMatch('"abc"です'));
    expect(normalizeForMatch('He said, “Hi!”')).toBe('hesaidhi');
  });
});

describe('diceCoefficient', () => {
  it('is 1 for identical strings and 0 for disjoint', () => {
    expect(diceCoefficient('abcd', 'abcd')).toBe(1);
    expect(diceCoefficient('abcd', 'wxyz')).toBe(0);
    expect(diceCoefficient('a', 'b')).toBe(0);
  });
  it('is between 0 and 1 for partial overlap', () => {
    const d = diceCoefficient('night', 'nacht');
    expect(d).toBeGreaterThan(0);
    expect(d).toBeLessThan(1);
  });
});

describe('matchEvidence', () => {
  const passage = 'Mia visited Oslo in 2019. She bought a red bicycle there. It cost 300 euros.';
  it('accepts an exact quote with punctuation/width differences', () => {
    expect(matchEvidence(passage, 'she bought a red bicycle there', 'en')).toEqual({
      kind: 'exact',
      score: 1,
    });
  });
  it('accepts a near quote above the threshold', () => {
    const m = matchEvidence(passage, 'She bought a red bicycle here.', 'en');
    expect(m.kind).toBe('similar');
    expect(m.score).toBeGreaterThanOrEqual(0.8);
  });
  it('rejects an unrelated sentence', () => {
    expect(matchEvidence(passage, 'Tom likes swimming in summer.', 'en').kind).toBe('none');
  });
  it('rejects empty evidence', () => {
    expect(matchEvidence(passage, '  。 ', 'en')).toEqual({ kind: 'none', score: 0 });
  });
  it('works for Japanese', () => {
    const ja = '花子は二〇一九年に京都を訪れた。そこで赤い自転車を買った。';
    expect(matchEvidence(ja, '「そこで赤い自転車を買った」', 'ja').kind).toBe('exact');
  });
});

describe('hasDuplicateChoices', () => {
  it('detects duplicates after normalization', () => {
    expect(hasDuplicateChoices(['Oslo', 'oslo.', 'Bergen', 'Paris'])).toBe(true);
    expect(hasDuplicateChoices(['Oslo', 'Rome', 'Bergen', 'Paris'])).toBe(false);
  });
});

describe('Japanese comparison', () => {
  it('converts katakana to hiragana', () => {
    expect(katakanaToHiragana('コーヒーをノム')).toBe('こーひーをのむ');
  });
  it('levenshtein / charMatchRate', () => {
    expect(levenshtein('kitten', 'sitting')).toBe(3);
    expect(charMatchRate('abcd', 'abcd')).toBe(1);
    expect(charMatchRate('abcd', 'abxd')).toBe(0.75);
    expect(charMatchRate('ab', 'xxxxxx')).toBe(0);
    expect(charMatchRate('', '')).toBe(1);
  });
  it('classifies exact / reading / mismatch', () => {
    const sentence = '私はコーヒーを飲みます。';
    const reading = 'わたしはこーひーをのみます。';
    expect(compareJa(sentence, reading, '私はコーヒーを飲みます').kind).toBe('exact');
    expect(compareJa(sentence, reading, 'わたしはコーヒーをのみます').kind).toBe('reading');
    const m = compareJa(sentence, reading, 'わたしはコーヒーを飲みます');
    expect(m.kind).toBe('mismatch');
    expect(m.textRate).toBeGreaterThan(0.5);
  });
});
