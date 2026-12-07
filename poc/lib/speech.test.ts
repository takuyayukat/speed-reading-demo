import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  audioLevels,
  getRecognitionCtor,
  groupVoices,
  recognizeOnce,
  type SpeechRecognitionCtor,
  type SpeechRecognitionLike,
  speakOnce,
} from './speech';

afterEach(() => {
  vi.unstubAllGlobals();
});

type Script = (rec: SpeechRecognitionLike) => void;

/** Minimal SpeechRecognition mock driven by a script run on start(). */
function mockCtor(script: Script, withLocal = true): SpeechRecognitionCtor {
  return class extends EventTarget {
    lang = '';
    continuous = false;
    interimResults = false;
    maxAlternatives = 1;
    declare processLocally?: boolean;
    onresult: SpeechRecognitionLike['onresult'] = null;
    onerror: SpeechRecognitionLike['onerror'] = null;
    onend: SpeechRecognitionLike['onend'] = null;
    onstart: SpeechRecognitionLike['onstart'] = null;
    onaudiostart: SpeechRecognitionLike['onaudiostart'] = null;
    onspeechstart: SpeechRecognitionLike['onspeechstart'] = null;
    constructor() {
      super();
      if (withLocal) this.processLocally = false;
    }
    start() {
      queueMicrotask(() => script(this));
    }
    stop() {}
    abort() {
      this.onend?.();
    }
  } as unknown as SpeechRecognitionCtor;
}

describe('getRecognitionCtor', () => {
  it('prefers the unprefixed constructor', () => {
    const a = mockCtor(() => {});
    const b = mockCtor(() => {});
    expect(getRecognitionCtor({ SpeechRecognition: a, webkitSpeechRecognition: b })?.name).toBe(
      'SpeechRecognition',
    );
    expect(getRecognitionCtor({ webkitSpeechRecognition: b })?.name).toBe(
      'webkitSpeechRecognition',
    );
    expect(getRecognitionCtor({})).toBeNull();
  });
});

describe('recognizeOnce', () => {
  it('collects alternatives with confidence and sets options', async () => {
    let seen: SpeechRecognitionLike | undefined;
    const ctor = mockCtor((rec) => {
      seen = rec;
      rec.onstart?.();
      rec.onresult?.({
        resultIndex: 0,
        results: {
          length: 1,
          0: {
            isFinal: true,
            length: 2,
            0: { transcript: 'hello', confidence: 0.9 },
            1: { transcript: 'yellow', confidence: 0.1 },
          },
        },
      });
      rec.onend?.();
    });
    const r = await recognizeOnce(ctor, { lang: 'en-US', processLocally: true });
    expect(r.alternatives).toEqual([
      { transcript: 'hello', confidence: 0.9 },
      { transcript: 'yellow', confidence: 0.1 },
    ]);
    expect(r.processLocally).toBe(true);
    expect(seen?.processLocally).toBe(true);
    expect(seen?.maxAlternatives).toBe(3);
    expect(r.events.map((e) => e.type)).toEqual(['start', 'result', 'end']);
  });

  it('records errors and reports when processLocally is unsupported', async () => {
    const ctor = mockCtor((rec) => {
      rec.onerror?.({ error: 'not-allowed' });
      rec.onend?.();
    }, false);
    const r = await recognizeOnce(ctor, { lang: 'ja-JP', processLocally: true });
    expect(r.error).toEqual({ error: 'not-allowed', message: undefined });
    expect(r.processLocally).toBe('unsupported');
  });

  it('reports a timeout before start separately (permission prompt / model load)', async () => {
    const ctor = mockCtor(() => {});
    const r = await recognizeOnce(ctor, { lang: 'en-US', startTimeoutMs: 5, timeoutMs: 1000 });
    expect(r.timedOut).toBe('before-start');
  });

  it('starts the listening timer only after the recognizer started', async () => {
    const ctor = mockCtor((rec) => {
      // a slow start (e.g. permission prompt) longer than the listening timeout
      setTimeout(() => rec.onstart?.(), 30);
    });
    const r = await recognizeOnce(ctor, { lang: 'en-US', startTimeoutMs: 1000, timeoutMs: 10 });
    expect(r.timedOut).toBe('while-listening');
    expect(r.events.map((e) => e.type)).toContain('start');
  });

  it('resolves on abort', async () => {
    const ac = new AbortController();
    const ctor = mockCtor(() => ac.abort());
    const r = await recognizeOnce(ctor, { lang: 'en-US', signal: ac.signal });
    expect(r.error).toEqual({ error: 'aborted', message: 'aborted by user' });
  });

  it('"finished speaking" calls stop() and keeps the final result; reports listening start', async () => {
    const stop = new AbortController();
    const listening: number[] = [];
    const ctor = mockCtor((rec) => {
      rec.onstart?.();
      rec.stop = () => {
        rec.onresult?.({
          resultIndex: 0,
          results: {
            length: 1,
            0: { isFinal: true, length: 1, 0: { transcript: 'hi', confidence: 1 } },
          },
        });
        rec.onend?.();
      };
      stop.abort();
    });
    const r = await recognizeOnce(ctor, {
      lang: 'en-US',
      timeoutMs: 1234,
      stopSignal: stop.signal,
      onListening: (ms) => listening.push(ms),
    });
    expect(listening).toEqual([1234]);
    expect(r.alternatives).toEqual([{ transcript: 'hi', confidence: 1 }]);
    expect(r.error).toBeUndefined();
    expect(r.events.map((e) => e.type)).toEqual(['start', 'user-stop', 'result', 'end']);
  });
});

describe('recognizeOnce "finished" button races (S1)', () => {
  const finalResult = (rec: SpeechRecognitionLike) =>
    rec.onresult?.({
      resultIndex: 0,
      results: {
        length: 1,
        0: { isFinal: true, length: 1, 0: { transcript: 'ok', confidence: 1 } },
      },
    });

  it('a press just before the listening limit still waits for the result (grace timer)', async () => {
    const stop = new AbortController();
    const ctor = mockCtor((rec) => {
      rec.onstart?.();
      // the result arrives 40 ms after stop(), i.e. after the 30 ms listening limit
      rec.stop = () => {
        setTimeout(() => {
          finalResult(rec);
          rec.onend?.();
        }, 40);
      };
      setTimeout(() => stop.abort(), 20);
    });
    const r = await recognizeOnce(ctor, {
      lang: 'en-US',
      timeoutMs: 30,
      stopGraceMs: 1000,
      stopSignal: stop.signal,
    });
    expect(r.timedOut).toBe(false);
    expect(r.alternatives).toEqual([{ transcript: 'ok', confidence: 1 }]);
  });

  it('gives up after the grace time when no result arrives after stop()', async () => {
    const stop = new AbortController();
    const ctor = mockCtor((rec) => {
      rec.onstart?.();
      stop.abort();
    });
    const r = await recognizeOnce(ctor, {
      lang: 'en-US',
      timeoutMs: 10_000,
      stopGraceMs: 10,
      stopSignal: stop.signal,
    });
    expect(r.timedOut).toBe('after-stop');
  });

  it('a press before the recognizer started is applied once it starts', async () => {
    const stop = new AbortController();
    let stopCalls = 0;
    const listening: number[] = [];
    const ctor = mockCtor((rec) => {
      rec.stop = () => {
        stopCalls += 1;
        finalResult(rec);
        rec.onend?.();
      };
      stop.abort(); // pressed while "マイクを準備中…"
      setTimeout(() => rec.onstart?.(), 5);
    });
    const r = await recognizeOnce(ctor, {
      lang: 'en-US',
      timeoutMs: 10_000,
      stopSignal: stop.signal,
      onListening: (ms) => listening.push(ms),
    });
    expect(stopCalls).toBe(1);
    expect(r.alternatives).toHaveLength(1);
    expect(r.durationMs).toBeLessThan(5000);
    // no countdown for a recognizer that is already being stopped
    expect(listening).toEqual([]);
  });

  it('records a throwing stop() instead of hanging', async () => {
    const stop = new AbortController();
    const ctor = mockCtor((rec) => {
      rec.onstart?.();
      rec.stop = () => {
        throw new DOMException('bad state', 'InvalidStateError');
      };
      stop.abort();
    });
    const r = await recognizeOnce(ctor, { lang: 'en-US', stopSignal: stop.signal });
    expect(r.error).toEqual({ name: 'InvalidStateError', message: 'bad state' });
  });

  it('does not start the mic when the run is already aborted', async () => {
    const ac = new AbortController();
    ac.abort();
    let started = false;
    const ctor = mockCtor(() => {
      started = true;
    });
    const r = await recognizeOnce(ctor, { lang: 'en-US', signal: ac.signal });
    await new Promise((res) => setTimeout(res, 0));
    expect(started).toBe(false);
    expect(r.error).toEqual({ error: 'aborted', message: 'aborted by user' });
  });
});

describe('speakOnce', () => {
  class FakeUtterance {
    lang = '';
    voice: unknown = null;
    onend: (() => void) | null = null;
    onerror: ((e: { error: string }) => void) | null = null;
    constructor(public text: string) {}
  }
  const voice = (lang: string) => ({ name: `V-${lang}`, lang }) as SpeechSynthesisVoice;
  function fakeSynth(voices: SpeechSynthesisVoice[], behaviour: 'end' | 'hang') {
    const spoken: FakeUtterance[] = [];
    const synth = {
      getVoices: () => voices,
      cancel: vi.fn(),
      speak: (u: FakeUtterance) => {
        spoken.push(u);
        if (behaviour === 'end') queueMicrotask(() => u.onend?.());
      },
    };
    return { synth: synth as unknown as SpeechSynthesis, spoken, cancel: synth.cancel };
  }

  it('does not speak without a voice for the language', async () => {
    vi.stubGlobal('SpeechSynthesisUtterance', FakeUtterance);
    const { synth, spoken } = fakeSynth([voice('en-US')], 'end');
    const r = await speakOnce(synth, 'hola', 'es-ES');
    expect(r).toMatchObject({ ok: false, error: 'no voice', voice: null });
    expect(spoken).toHaveLength(0);
  });

  it('uses a voice of the same primary language', async () => {
    vi.stubGlobal('SpeechSynthesisUtterance', FakeUtterance);
    const { synth, spoken } = fakeSynth([voice('es-MX')], 'end');
    const r = await speakOnce(synth, 'hola', 'es-ES');
    expect(r).toMatchObject({ ok: true, voice: 'V-es-MX' });
    expect(spoken[0]?.lang).toBe('es-MX');
  });

  it('cancels speech on abort and on timeout', async () => {
    vi.stubGlobal('SpeechSynthesisUtterance', FakeUtterance);
    const a = fakeSynth([voice('en-US')], 'hang');
    const ac = new AbortController();
    const p = speakOnce(a.synth, 'hi', 'en-US', { signal: ac.signal });
    ac.abort();
    expect(await p).toMatchObject({ ok: false, error: 'aborted' });
    expect(a.cancel).toHaveBeenCalled();

    const b = fakeSynth([voice('en-US')], 'hang');
    expect(await speakOnce(b.synth, 'hi', 'en-US', { timeoutMs: 5 })).toMatchObject({
      ok: false,
      error: 'timeout',
    });
    expect(b.cancel).toHaveBeenCalled();
  });
});

describe('audioLevels', () => {
  it('computes peak and RMS', () => {
    expect(audioLevels([0, 0.5, -1, 0.5])).toEqual({ peak: 1, rms: 0.6124 });
    expect(audioLevels([])).toEqual({ peak: 0, rms: 0 });
    expect(audioLevels(new Float32Array(100)).peak).toBe(0);
  });
});

describe('groupVoices', () => {
  it('groups by primary language', () => {
    const g = groupVoices([
      { name: 'A', lang: 'en-US', localService: true, default: true },
      { name: 'B', lang: 'en-GB', localService: false, default: false },
      { name: 'C', lang: 'ja-JP', localService: true, default: false },
    ]);
    expect(g).toEqual([
      { lang: 'en', total: 2, local: 1, locales: ['en-US', 'en-GB'] },
      { lang: 'ja', total: 1, local: 1, locales: ['ja-JP'] },
    ]);
  });
});
