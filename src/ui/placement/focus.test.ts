import { describe, expect, it } from 'vitest';
import { focusIndex, splitAtFocus } from './focus';

describe('focusIndex', () => {
  it('picks the letter about 35% from the left', () => {
    expect(focusIndex(1)).toBe(0);
    expect(focusIndex(2)).toBe(0);
    expect(focusIndex(3)).toBe(1);
    expect(focusIndex(5)).toBe(1);
    expect(focusIndex(6)).toBe(2);
    expect(focusIndex(10)).toBe(3);
    expect(focusIndex(13)).toBe(4);
  });
});

describe('splitAtFocus', () => {
  it('splits a word into left / focus / right', () => {
    expect(splitAtFocus('reading')).toEqual({ left: 're', focus: 'a', right: 'ding' });
    expect(splitAtFocus('a')).toEqual({ left: '', focus: 'a', right: '' });
  });

  it('ignores surrounding punctuation when choosing the letter', () => {
    expect(splitAtFocus('"Hello,')).toEqual({ left: '"H', focus: 'e', right: 'llo,' });
    expect(splitAtFocus('(word).')).toEqual({ left: '(w', focus: 'o', right: 'rd).' });
  });

  it('keeps grapheme clusters whole', () => {
    const r = splitAtFocus('café');
    expect(`${r.left}${r.focus}${r.right}`).toBe('café');
    expect(r.focus).toBe('a');
    const e = splitAtFocus('ébćd');
    expect(`${e.left}${e.focus}${e.right}`).toBe('ébćd');
  });

  it('puts a word without letters entirely in the focus', () => {
    expect(splitAtFocus('—')).toEqual({ left: '', focus: '—', right: '' });
    expect(splitAtFocus('')).toEqual({ left: '', focus: '', right: '' });
  });
});
