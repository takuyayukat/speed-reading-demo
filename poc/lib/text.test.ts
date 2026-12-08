import { describe, expect, it } from 'vitest';
import { compareJa } from './text';

describe('Japanese comparison', () => {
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
