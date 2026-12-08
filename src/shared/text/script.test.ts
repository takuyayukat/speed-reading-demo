import { describe, expect, it } from 'vitest';
import { usesSpaces } from './script';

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
