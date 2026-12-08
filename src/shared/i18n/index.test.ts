import { describe, expect, it } from 'vitest';
import { ENV_MESSAGES } from './env-messages';
import { createTranslate, format, isUiLang, keyDiff, resolveUiLang } from './index';

describe('i18n helpers', () => {
  it('resolves the UI language with ja as the default', () => {
    expect(resolveUiLang('en')).toBe('en');
    expect(resolveUiLang('de')).toBe('ja');
    expect(resolveUiLang(null)).toBe('ja');
    expect(isUiLang('ja')).toBe(true);
    expect(isUiLang(1)).toBe(false);
  });
  it('formats placeholders and leaves unknown ones', () => {
    expect(format('{a} / {b}', { a: 1 })).toBe('1 / {b}');
    expect(format('x')).toBe('x');
  });
  it('translates with a dictionary', () => {
    const t = createTranslate({ hi: 'Hi {name}' });
    expect(t('hi', { name: 'A' })).toBe('Hi A');
  });
});

describe('env messages', () => {
  it('ja and en have the same keys and no empty strings', () => {
    expect(keyDiff(ENV_MESSAGES.ja, ENV_MESSAGES.en)).toEqual([]);
    for (const dict of Object.values(ENV_MESSAGES)) {
      expect(Object.values(dict).every((s) => s.trim().length > 0)).toBe(true);
    }
  });
  it('placeholders match between languages', () => {
    const vars = (s: string) => [...s.matchAll(/\{(\w+)\}/g)].map((m) => m[1]).sort();
    for (const [key, ja] of Object.entries(ENV_MESSAGES.ja)) {
      expect(vars(ENV_MESSAGES.en[key as keyof typeof ENV_MESSAGES.en]), key).toEqual(vars(ja));
    }
  });
});
