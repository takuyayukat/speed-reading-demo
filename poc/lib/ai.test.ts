import { describe, expect, it } from 'vitest';
import {
  createIfAvailable,
  errorInfo,
  getLanguageModel,
  prepareModel,
  skipReason,
  streamPrompt,
  textLanguageOptions,
  timed,
  withTimeout,
} from './ai';
import { buildCandidates, probeLanguages, supportedFrom, toPrimaryLanguages } from './languages';
import { createMockLM, steppingClock } from './testing/mock-lm';

describe('getLanguageModel', () => {
  it('returns undefined when the API is missing', () => {
    expect(getLanguageModel({})).toBeUndefined();
  });
  it('returns the global when present', () => {
    const lm = createMockLM();
    expect(getLanguageModel({ LanguageModel: lm })).toBe(lm);
  });
});

describe('errorInfo / timed', () => {
  it('extracts DOMException-like errors', () => {
    expect(errorInfo(new DOMException('nope', 'NotSupportedError'))).toEqual({
      name: 'NotSupportedError',
      message: 'nope',
    });
    expect(errorInfo('x')).toEqual({ name: 'Unknown', message: 'x' });
  });
  it('captures errors and elapsed time', async () => {
    const r = await timed(async () => {
      throw new TypeError('bad');
    }, steppingClock(5));
    expect(r).toEqual({ ok: false, error: { name: 'TypeError', message: 'bad' }, ms: 5 });
  });
});

describe('streamPrompt', () => {
  it('concatenates delta chunks and records first-chunk time', async () => {
    const session = await createMockLM({ respond: () => 'hello world' }).create();
    const seen: string[] = [];
    const r = await streamPrompt(session, 'hi', {}, steppingClock(10), (t) => seen.push(t));
    expect(r.text).toBe('hello world');
    expect(r.chunks).toBe(2);
    expect(r.firstChunkMs).toBe(10);
    expect(seen).toEqual(['hello ', 'hello world']);
  });

  it('appends a delta that happens to start with the text so far', async () => {
    const session = await createMockLM({
      respond: () => 'ははい',
      chunk: () => ['は', 'はい'],
    }).create();
    expect((await streamPrompt(session, 'x', {})).text).toBe('ははい');
  });
});

describe('textLanguageOptions / skipReason / withTimeout', () => {
  it('removes duplicate languages', () => {
    expect(textLanguageOptions(['en', 'ja', 'en'], ['ja', 'ja'])).toEqual({
      expectedInputs: [{ type: 'text', languages: ['en', 'ja'] }],
      expectedOutputs: [{ type: 'text', languages: ['ja'] }],
    });
  });
  it('gives a reason per availability state', () => {
    expect(skipReason('unavailable')).toMatch(/not supported/);
    expect(skipReason('downloadable')).toMatch(/AI を準備する/);
    expect(skipReason('downloading')).toMatch(/in progress/);
  });
  it('aborts with TimeoutError after the timeout, or with the user reason', async () => {
    const s = withTimeout(new AbortController().signal, 10);
    await new Promise((r) => setTimeout(r, 30));
    expect(s.aborted).toBe(true);
    expect((s.reason as Error).name).toBe('TimeoutError');
    const ac = new AbortController();
    const u = withTimeout(ac.signal, 10000);
    ac.abort(new DOMException('stop', 'AbortError'));
    expect((u.reason as Error).name).toBe('AbortError');
  });
});

describe('createIfAvailable', () => {
  it('does not call create() unless available', async () => {
    const lm = createMockLM({ availability: () => 'downloadable' });
    const r = await createIfAvailable(lm, { initialPrompts: [{ role: 'system', content: 's' }] });
    expect(r).toEqual({ session: null, availability: 'downloadable' });
    expect(lm.calls.create).toHaveLength(0);
  });
  it('creates when available', async () => {
    const lm = createMockLM();
    const r = await createIfAvailable(lm, {});
    expect(r.session).not.toBeNull();
    expect(lm.calls.create).toHaveLength(1);
  });
});

describe('prepareModel', () => {
  it('creates once with a monitor and reports availability before/after', async () => {
    let n = 0;
    const lm = createMockLM({ availability: () => (n++ === 0 ? 'downloadable' : 'available') });
    const r = await prepareModel(lm, {}, () => {});
    expect(r).toEqual({ availabilityBefore: 'downloadable', availabilityAfter: 'available' });
    expect(typeof lm.calls.create[0]?.monitor).toBe('function');
  });
});

describe('languages', () => {
  it('normalizes to primary subtags and de-duplicates', () => {
    expect(toPrimaryLanguages(['en-US', 'en', 'ja-JP', 'pt-BR', '???'])).toEqual([
      'en',
      'ja',
      'pt',
    ]);
    expect(buildCandidates(['en', 'ja'], ['ja-JP', 'de-DE'])).toEqual(['en', 'ja', 'de']);
  });

  const FIVE = new Set(['en', 'ja', 'es', 'de', 'fr']);
  const outLang = (o?: LanguageModelCreateCoreOptions) =>
    o?.expectedOutputs?.[0]?.languages?.[0] ?? '';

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
