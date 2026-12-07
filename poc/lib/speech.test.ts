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
