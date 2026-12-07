import { describe, expect, it } from 'vitest';
import {
  availabilityWithin,
  boundedAvailability,
  createIfAvailable,
  errorInfo,
  getLanguageModel,
  prepareModel,
  raceSignal,
  runInSession,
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

  it('cancels the stream on abort so the read loop and onChunk stop', async () => {
    let cancelled: unknown = null;
    const pending: ReadableStreamDefaultController<string>[] = [];
    const session = {
      prompt: async () => '',
      destroy() {},
      promptStreaming: () =>
        new ReadableStream<string>({
          start(c) {
            c.enqueue('a');
            pending.push(c);
          },
          cancel(reason) {
            cancelled = reason;
          },
        }),
    };
    const ac = new AbortController();
    const seen: string[] = [];
    const p = streamPrompt(session, 'x', { signal: ac.signal }, steppingClock(1), (t) => {
      seen.push(t);
      ac.abort(new DOMException('stop', 'AbortError'));
    });
    await expect(p).rejects.toMatchObject({ name: 'AbortError' });
    expect(cancelled).toMatchObject({ name: 'AbortError' });
    expect(seen).toEqual(['a']);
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

const never = <T>() => new Promise<T>(() => {});

describe('raceSignal / availabilityWithin', () => {
  it('rejects with the signal reason and runs onAbort even if the work never settles', async () => {
    let cleaned = 0;
    const p = raceSignal(never<string>(), AbortSignal.timeout(10), () => {
      cleaned += 1;
    });
    await expect(p).rejects.toMatchObject({ name: 'TimeoutError' });
    expect(cleaned).toBe(1);
  });
  it('passes through the value or error when the work settles first', async () => {
    const s = new AbortController().signal;
    await expect(raceSignal(Promise.resolve(1), s)).resolves.toBe(1);
    await expect(raceSignal(Promise.reject(new TypeError('x')), s)).rejects.toThrow('x');
  });
  it('rejects immediately on an already aborted signal', async () => {
    const ac = new AbortController();
    ac.abort(new DOMException('stop', 'AbortError'));
    await expect(raceSignal(Promise.resolve(1), ac.signal)).rejects.toMatchObject({
      name: 'AbortError',
    });
  });
  it('boundedAvailability rejects on timeout or abort and passes create() through', async () => {
    const hanging = createMockLM({ availability: () => never<Availability>() });
    await expect(
      boundedAvailability(hanging, new AbortController().signal, 10).availability({}),
    ).rejects.toMatchObject({ name: 'TimeoutError' });
    const ac = new AbortController();
    const p = boundedAvailability(hanging, ac.signal, 10_000).availability({});
    ac.abort(new DOMException('stop', 'AbortError'));
    await expect(p).rejects.toMatchObject({ name: 'AbortError' });
    const ok = createMockLM();
    const b = boundedAvailability(ok, new AbortController().signal);
    expect(await b.availability({})).toBe('available');
    await b.create({});
    expect(ok.calls.create).toHaveLength(1);
  });
  it('availabilityWithin gives up on a hanging availability()', async () => {
    const lm = createMockLM({ availability: () => never<Availability>() });
    expect(await availabilityWithin(lm, {}, 10)).toBe('error: TimeoutError');
    expect(await availabilityWithin(createMockLM(), {}, 1000)).toBe('available');
  });
});

describe('runInSession', () => {
  it('settles on timeout and destroys the session when prompt() ignores its signal', async () => {
    const lm = createMockLM({ respond: () => never<string>(), ignoreSignal: true });
    const signal = AbortSignal.timeout(20);
    const started = Date.now();
    await expect(
      runInSession(lm, {}, signal, steppingClock(1), (s) => s.prompt('x', { signal })),
    ).rejects.toMatchObject({ name: 'TimeoutError' });
    expect(Date.now() - started).toBeLessThan(1000);
    expect(lm.calls.destroy).toBe(1);
  });
  it('stops a streaming prompt that ignores its signal', async () => {
    const lm = createMockLM({ respond: () => never<string>(), ignoreSignal: true });
    const signal = AbortSignal.timeout(20);
    await expect(
      runInSession(lm, {}, signal, steppingClock(1), (s) => streamPrompt(s, 'x', { signal })),
    ).rejects.toMatchObject({ name: 'TimeoutError' });
    expect(lm.calls.destroy).toBe(1);
  });
  it('returns value and session info, destroying the session once', async () => {
    const lm = createMockLM({ respond: () => 'hi' });
    const r = await runInSession(lm, {}, new AbortController().signal, steppingClock(1), (s) =>
      s.prompt('x'),
    );
    expect(r).toMatchObject({ value: 'hi', contextWindow: 4096, contextUsage: 10 });
    expect(lm.calls.destroy).toBe(1);
  });
  it('destroys a session whose create() finishes after the timeout', async () => {
    let finishCreate: () => void = () => {};
    const base = createMockLM();
    const lm: typeof base = {
      ...base,
      create: (o) =>
        new Promise((resolve) => {
          finishCreate = () => resolve(base.create(o));
        }),
    };
    const signal = AbortSignal.timeout(10);
    await expect(
      runInSession(lm, {}, signal, steppingClock(1), (s) => s.prompt('x')),
    ).rejects.toMatchObject({ name: 'TimeoutError' });
    expect(base.calls.destroy).toBe(0);
    finishCreate(); // the slow create() completes later
    await new Promise((r) => setTimeout(r, 0));
    expect(base.calls.create).toHaveLength(1);
    expect(base.calls.destroy).toBe(1);
    expect(base.calls.prompts).toHaveLength(0);
  });

  it('does not call create() when aborted while availability() was pending (S3)', async () => {
    const ac = new AbortController();
    const lm = createMockLM({
      availability: async (): Promise<Availability> => {
        ac.abort(new DOMException('stop', 'AbortError'));
        return 'available';
      },
    });
    await expect(
      runInSession(lm, {}, ac.signal, steppingClock(1), (s) => s.prompt('x')),
    ).rejects.toMatchObject({ name: 'AbortError' });
    await new Promise((r) => setTimeout(r, 0));
    expect(lm.calls.create).toHaveLength(0);
  });

  it('does not even check availability with an already aborted signal', async () => {
    const ac = new AbortController();
    ac.abort(new DOMException('stop', 'AbortError'));
    const lm = createMockLM();
    await expect(createIfAvailable(lm, { signal: ac.signal })).rejects.toMatchObject({
      name: 'AbortError',
    });
    expect(lm.calls.availability).toBe(0);
  });

  it('skips without create() when not available', async () => {
    const lm = createMockLM({ availability: () => 'downloadable' });
    const r = await runInSession(lm, {}, new AbortController().signal, steppingClock(1), (s) =>
      s.prompt('x'),
    );
    expect(r).toMatchObject({ availability: 'downloadable' });
    expect(lm.calls.create).toHaveLength(0);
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
