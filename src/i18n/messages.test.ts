import { describe, expect, it } from 'vitest';
import { keyDiff } from '../shared/i18n/index';
import { APP_MESSAGES } from './messages';

describe('app messages', () => {
  it('ja and en have the same keys and placeholders', () => {
    expect(keyDiff(APP_MESSAGES.ja, APP_MESSAGES.en)).toEqual([]);
    const vars = (s: string) => [...s.matchAll(/\{(\w+)\}/g)].map((m) => m[1]).sort();
    for (const [key, ja] of Object.entries(APP_MESSAGES.ja)) {
      expect(vars(APP_MESSAGES.en[key as keyof typeof APP_MESSAGES.en]), key).toEqual(vars(ja));
    }
  });
});
