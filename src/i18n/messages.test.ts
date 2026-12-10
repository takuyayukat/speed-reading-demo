import { describe, expect, it } from 'vitest';
import { keyDiff } from '../shared/i18n/index';
import { APP_MESSAGES, DEFAULT_SOURCE_URL, sourceUrl } from './messages';

describe('sourceUrl', () => {
  it('defaults to the GitHub repository', () => {
    expect(sourceUrl(undefined)).toBe(DEFAULT_SOURCE_URL);
    expect(sourceUrl('')).toBe(DEFAULT_SOURCE_URL);
    expect(DEFAULT_SOURCE_URL).toMatch(/^https:\/\/github\.com\//);
  });
  it('accepts an http(s) URL from VITE_SOURCE_URL and ignores anything else', () => {
    expect(sourceUrl(' https://example.com/src ')).toBe('https://example.com/src');
    expect(sourceUrl('javascript:alert(1)')).toBe(DEFAULT_SOURCE_URL);
    expect(sourceUrl('not a url')).toBe(DEFAULT_SOURCE_URL);
  });
});

describe('app messages', () => {
  it('ja and en have the same keys and placeholders', () => {
    expect(keyDiff(APP_MESSAGES.ja, APP_MESSAGES.en)).toEqual([]);
    const vars = (s: string) => [...s.matchAll(/\{(\w+)\}/g)].map((m) => m[1]).sort();
    for (const [key, ja] of Object.entries(APP_MESSAGES.ja)) {
      expect(vars(APP_MESSAGES.en[key as keyof typeof APP_MESSAGES.en]), key).toEqual(vars(ja));
    }
  });
});
