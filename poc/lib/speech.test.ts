import { describe, expect, it } from 'vitest';
import {
  getRecognitionCtor,
  groupVoices,
  recognizeOnce,
  type SpeechRecognitionCtor,
  type SpeechRecognitionLike,
} from './speech';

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

  it('times out', async () => {
    const ctor = mockCtor(() => {});
    const r = await recognizeOnce(ctor, { lang: 'en-US', timeoutMs: 5 });
    expect(r.timedOut).toBe(true);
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
