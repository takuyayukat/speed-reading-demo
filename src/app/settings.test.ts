import { describe, expect, it } from 'vitest';
import {
  DEFAULT_SETTINGS,
  loadSettings,
  normalizeSettings,
  parseSettings,
  resolveLang,
  SETTINGS_KEY,
  saveSettings,
  UNIT_N,
} from './settings';

function memoryStore(initial: Record<string, string> = {}) {
  const data = new Map(Object.entries(initial));
  return {
    data,
    getItem: (k: string) => data.get(k) ?? null,
    setItem: (k: string, v: string) => {
      data.set(k, v);
    },
  };
}

const blocked = {
  getItem: (): string | null => {
    throw new DOMException('blocked', 'SecurityError');
  },
  setItem: (): void => {
    throw new DOMException('blocked', 'SecurityError');
  },
};

describe('parseSettings', () => {
  it('returns the defaults for anything that is not an object', () => {
    expect(parseSettings(null)).toEqual(DEFAULT_SETTINGS);
    expect(parseSettings('x')).toEqual(DEFAULT_SETTINGS);
  });

  it('keeps valid fields and replaces invalid ones with the defaults', () => {
    const s = parseSettings({
      lang: 'ja',
      category: 'fictional-history',
      length: 'nope',
      difficulty: 'advanced',
      unit: { kind: 'chars', n: 6 },
      speed: { wpm: 400, cpm: 'fast' },
      generateAllFirst: true,
    });
    expect(s.lang).toBe('ja');
    expect(s.category).toBe('fictional-history');
    expect(s.length).toBe(DEFAULT_SETTINGS.length);
    expect(s.difficulty).toBe('advanced');
    expect(s.unit).toEqual({ kind: 'chars', n: 6 });
    expect(s.speed).toEqual({ wpm: 400, cpm: DEFAULT_SETTINGS.speed.cpm });
    expect(s.generateAllFirst).toBe(true);
  });

  it('clamps N and the speeds to their limits', () => {
    const s = parseSettings({ unit: { kind: 'words', n: 99 }, speed: { wpm: 5000, cpm: 1 } });
    expect(s.unit).toEqual({ kind: 'words', n: UNIT_N.words.max });
    expect(s.speed.wpm).toBe(1000);
    expect(s.speed.cpm).toBe(100);
  });

  it('rejects an unknown unit kind', () => {
    expect(parseSettings({ unit: { kind: 'page', n: 1 } }).unit).toEqual(DEFAULT_SETTINGS.unit);
  });

  it('places in place with dimmed surroundings by default (§4.3, 2026-12-11)', () => {
    expect(DEFAULT_SETTINGS.placement).toBe('inplace');
    expect(DEFAULT_SETTINGS.surround).toBe('dim');
  });

  it('keeps older saved settings: no placement -> in place, other fields unchanged', () => {
    const old = {
      lang: 'ja',
      category: 'story',
      length: 'short',
      difficulty: 'advanced',
      unit: { kind: 'chars', n: 6 },
      speed: { wpm: 400, cpm: 1572 },
      generateAllFirst: true,
    };
    expect(parseSettings(old)).toEqual({ ...old, placement: 'inplace', surround: 'dim' });
  });

  it('keeps a valid placement / surround and replaces invalid ones', () => {
    expect(parseSettings({ placement: 'center', surround: 'hidden' })).toMatchObject({
      placement: 'center',
      surround: 'hidden',
    });
    expect(parseSettings({ placement: 'random', surround: 'x' })).toMatchObject({
      placement: 'inplace',
      surround: 'dim',
    });
  });

  it('accepts the "1 line" unit in place only (the centered display has no layout)', () => {
    expect(parseSettings({ unit: { kind: 'line', n: 3 } }).unit).toEqual({ kind: 'line', n: 1 });
    expect(parseSettings({ placement: 'center', unit: { kind: 'line', n: 1 } }).unit).toEqual(
      DEFAULT_SETTINGS.unit,
    );
    expect(
      normalizeSettings({ ...DEFAULT_SETTINGS, placement: 'center', unit: { kind: 'line', n: 1 } })
        .unit,
    ).toEqual(DEFAULT_SETTINGS.unit);
  });
});

describe('loadSettings / saveSettings', () => {
  it('round-trips through the sr:settings key', () => {
    const store = memoryStore();
    const s = { ...DEFAULT_SETTINGS, lang: 'de', generateAllFirst: true };
    expect(saveSettings(store, s)).toBe(true);
    expect(store.data.has(SETTINGS_KEY)).toBe(true);
    expect(loadSettings(store)).toEqual(s);
  });

  it('falls back to the defaults on broken JSON', () => {
    expect(loadSettings(memoryStore({ [SETTINGS_KEY]: '{oops' }))).toEqual(DEFAULT_SETTINGS);
  });

  it('works when storage is missing or blocked', () => {
    expect(loadSettings(undefined)).toEqual(DEFAULT_SETTINGS);
    expect(loadSettings(blocked)).toEqual(DEFAULT_SETTINGS);
    expect(saveSettings(blocked, DEFAULT_SETTINGS)).toBe(false);
    expect(saveSettings(undefined, DEFAULT_SETTINGS)).toBe(false);
  });
});

describe('resolveLang', () => {
  it('keeps the saved language when it is supported', () => {
    expect(resolveLang('de', ['en', 'ja', 'de'], 'ja')).toBe('de');
  });
  it('falls back to the UI language, then English, then the first one', () => {
    expect(resolveLang('ko', ['en', 'ja'], 'ja')).toBe('ja');
    expect(resolveLang(null, ['es', 'en'], 'ja')).toBe('en');
    expect(resolveLang(null, ['fr', 'es'], 'ja')).toBe('fr');
  });
  it('returns null when no language is known yet', () => {
    expect(resolveLang('en', null, 'ja')).toBeNull();
    expect(resolveLang('en', [], 'ja')).toBeNull();
  });
});
