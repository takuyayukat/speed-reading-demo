import { describe, expect, it } from 'vitest';
import { createMockLM } from '../testing/mock-lm';
import {
  buildCandidates,
  defaultCandidates,
  detectSupportedLanguages,
  displayName,
  getCachedLanguages,
  isComboSupported,
  type KeyValueStore,
  probeLanguages,
  supportedFrom,
  toPrimaryLanguages,
} from './languages';

const FIVE = new Set(['en', 'ja', 'es', 'de', 'fr']);
const outLang = (o?: LanguageModelCreateCoreOptions) =>
  o?.expectedOutputs?.[0]?.languages?.[0] ?? '';

function memoryStore(): KeyValueStore & { data: Map<string, string> } {
  const data = new Map<string, string>();
  return {
    data,
    getItem: (k) => data.get(k) ?? null,
    setItem: (k, v) => {
      data.set(k, v);
    },
  };
}

describe('candidates', () => {
  it('normalizes to primary subtags and de-duplicates', () => {
    expect(toPrimaryLanguages(['en-US', 'en', 'ja-JP', 'pt-BR', '???'])).toEqual([
      'en',
      'ja',
      'pt',
    ]);
    expect(buildCandidates(['en', 'ja'], ['ja-JP', 'de-DE'])).toEqual(['en', 'ja', 'de']);
  });
  it('adds the browser languages to the fixed list', () => {
    const c = defaultCandidates({ navigator: { languages: ['ja-JP', 'eo'] } });
    expect(c.slice(0, 2)).toEqual(['en', 'ja']);
    expect(c).toContain('eo');
    expect(c.filter((l) => l === 'ja')).toHaveLength(1);
  });
  it('adds the languages of the speech synthesis voices (design.md §3.3)', () => {
    const c = defaultCandidates({
      navigator: { languages: ['ja-JP'] },
      speechSynthesis: { getVoices: () => [{ lang: 'eu-ES' }, { lang: 'ja-JP' }, { lang: '' }] },
    });
    expect(c).toContain('eu');
    expect(c.filter((l) => l === 'ja')).toHaveLength(1);
  });
  it('ignores a failing getVoices()', () => {
    const c = defaultCandidates({
      navigator: { languages: [] },
      speechSynthesis: {
        getVoices: () => {
          throw new Error('nope');
        },
      },
    });
    expect(c[0]).toBe('en');
  });
});

describe('probeLanguages', () => {
  it('probes with inputs [en, L] / outputs [L] and keeps non-unavailable languages', async () => {
    const seen: LanguageModelCreateCoreOptions[] = [];
    const lm = createMockLM({
      availability: (o) => {
        if (o) seen.push(o);
        return FIVE.has(outLang(o)) ? 'available' : 'unavailable';
      },
    });
    const { probes } = await probeLanguages(lm, ['en', 'ja', 'zh']);
    expect(supportedFrom(probes)).toEqual(['en', 'ja']);
    expect(seen[1]).toEqual({
      expectedInputs: [{ type: 'text', languages: ['en', 'ja'] }],
      expectedOutputs: [{ type: 'text', languages: ['ja'] }],
    });
  });

  it('treats exceptions as unsupported and reflects a newly added language', async () => {
    const supported = new Set([...FIVE, 'it']);
    const lm = createMockLM({
      availability: (o) => {
        const l = outLang(o);
        if (l === 'xx') throw new DOMException('unsupported', 'NotSupportedError');
        return supported.has(l) ? 'downloadable' : 'unavailable';
      },
    });
    const { probes } = await probeLanguages(lm, ['en', 'it', 'xx', 'ko']);
    expect(supportedFrom(probes)).toEqual(['en', 'it']);
    expect(probes[2]?.error?.name).toBe('NotSupportedError');
  });
});

describe('detectSupportedLanguages / getCachedLanguages', () => {
  it('saves the result so the next start can show it at once', async () => {
    const store = memoryStore();
    expect(getCachedLanguages(store, 'sr:langs')).toBeNull();
    const lm = createMockLM({
      availability: (o) => (FIVE.has(outLang(o)) ? 'available' : 'unavailable'),
    });
    const langs = await detectSupportedLanguages(lm, {
      candidates: ['en', 'ja', 'es', 'de', 'fr', 'zh', 'ko'],
      store,
      key: 'sr:langs',
      date: () => new Date('2026-12-09T00:00:00Z'),
    });
    expect(langs).toEqual(['en', 'ja', 'es', 'de', 'fr']);
    expect(getCachedLanguages(store, 'sr:langs')).toEqual(langs);
    expect(JSON.parse(store.data.get('sr:langs') ?? '{}').checkedAt).toBe(
      '2026-12-09T00:00:00.000Z',
    );
  });

  it('updates the cache when a language is added (6 languages)', async () => {
    const store = memoryStore();
    store.setItem('sr:langs', JSON.stringify({ languages: ['en', 'ja'], checkedAt: 'x' }));
    const six = new Set([...FIVE, 'it']);
    const lm = createMockLM({
      availability: (o) => (six.has(outLang(o)) ? 'available' : 'unavailable'),
    });
    await detectSupportedLanguages(lm, {
      candidates: ['en', 'ja', 'es', 'de', 'fr', 'it'],
      store,
      key: 'sr:langs',
    });
    expect(getCachedLanguages(store, 'sr:langs')).toHaveLength(6);
  });

  it('ignores a broken cache and a failing store', async () => {
    const store = memoryStore();
    store.setItem('k', '{broken');
    expect(getCachedLanguages(store, 'k')).toBeNull();
    store.setItem('k', JSON.stringify({ languages: [1, 2] }));
    expect(getCachedLanguages(store, 'k')).toBeNull();
    const failing: KeyValueStore = {
      getItem: () => {
        throw new Error('blocked');
      },
      setItem: () => {
        throw new Error('full');
      },
    };
    expect(getCachedLanguages(failing, 'k')).toBeNull();
    await expect(
      detectSupportedLanguages(createMockLM(), { candidates: ['en'], store: failing, key: 'k' }),
    ).resolves.toEqual(['en']);
  });

  it('keeps the previous cache when every probe failed (e.g. all timed out)', async () => {
    const store = memoryStore();
    store.setItem('sr:langs', JSON.stringify({ languages: ['en', 'ja'], checkedAt: 'x' }));
    const lm = createMockLM({
      availability: () => {
        throw new DOMException('slow', 'TimeoutError');
      },
    });
    const langs = await detectSupportedLanguages(lm, {
      candidates: ['en', 'ja'],
      store,
      key: 'sr:langs',
    });
    expect(langs).toEqual([]);
    expect(getCachedLanguages(store, 'sr:langs')).toEqual(['en', 'ja']);
  });

  it('rejects without touching the cache when the signal aborted during the probes', async () => {
    const store = memoryStore();
    store.setItem('sr:langs', JSON.stringify({ languages: ['en'], checkedAt: 'x' }));
    const ac = new AbortController();
    const lm = createMockLM({
      availability: () => {
        ac.abort(new DOMException('superseded', 'AbortError'));
        return 'available';
      },
    });
    await expect(
      detectSupportedLanguages(lm, {
        candidates: ['en', 'ja'],
        store,
        key: 'sr:langs',
        signal: ac.signal,
      }),
    ).rejects.toMatchObject({ name: 'AbortError' });
    expect(getCachedLanguages(store, 'sr:langs')).toEqual(['en']);
  });
});

describe('isComboSupported / displayName', () => {
  it('checks the exact combination and treats errors as unsupported', async () => {
    let seen: LanguageModelCreateCoreOptions | undefined;
    const lm = createMockLM({
      availability: (o) => {
        seen = o;
        return 'available';
      },
    });
    expect(await isComboSupported(lm, ['en', 'ja', 'de'], ['de', 'ja'])).toBe(true);
    expect(seen?.expectedOutputs?.[0]?.languages).toEqual(['de', 'ja']);
    const bad = createMockLM({
      availability: () => {
        throw new DOMException('x', 'NotSupportedError');
      },
    });
    expect(await isComboSupported(bad, ['en'], ['xx'])).toBe(false);
    const no = createMockLM({ availability: () => 'unavailable' });
    expect(await isComboSupported(no, ['en'], ['ko'])).toBe(false);
  });
  it('names languages in the UI language', () => {
    expect(displayName('de', 'ja')).toBe('ドイツ語');
    expect(displayName('de', 'en')).toBe('German');
    expect(displayName('not a tag', 'en')).toBe('not a tag');
  });
});
