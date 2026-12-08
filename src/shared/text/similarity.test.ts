import { describe, expect, it } from 'vitest';
import { charMatchRate, diceCoefficient, levenshtein } from './similarity';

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

describe('levenshtein / charMatchRate', () => {
  it('computes edit distance and match rate', () => {
    expect(levenshtein('kitten', 'sitting')).toBe(3);
    expect(charMatchRate('abcd', 'abcd')).toBe(1);
    expect(charMatchRate('abcd', 'abxd')).toBe(0.75);
    expect(charMatchRate('ab', 'xxxxxx')).toBe(0);
    expect(charMatchRate('', '')).toBe(1);
  });
});
