import { afterEach, describe, expect, it, vi } from 'vitest';
import { groupVoices, speakOnce } from './synthesis';

afterEach(() => {
  vi.unstubAllGlobals();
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
