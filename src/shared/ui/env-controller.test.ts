import { describe, expect, it } from 'vitest';
import type { KeyValueStore } from '../ai/languages';
import { AUDIO_INPUT_OPTIONS } from '../ai/lm';
import { createMockLM } from '../testing/mock-lm';
import { createEnvController, type EnvState } from './env-controller';

const tick = () => new Promise((r) => setTimeout(r, 0));

const FIVE = new Set(['en', 'ja', 'es', 'de', 'fr']);
const outLang = (o?: LanguageModelCreateCoreOptions) =>
  o?.expectedOutputs?.[0]?.languages?.[0] ?? '';
const nav = { languages: ['ja-JP'], userAgent: 'Chrome/158.0.0.0' };

function memoryStore(init: Record<string, string> = {}): KeyValueStore {
  const data = new Map(Object.entries(init));
  return { getItem: (k) => data.get(k) ?? null, setItem: (k, v) => void data.set(k, v) };
}

function setup(lmOpts: Parameters<typeof createMockLM>[0] = {}, store = memoryStore()) {
  const lm = createMockLM(lmOpts);
  const states: EnvState[] = [];
  const ctl = createEnvController({
    g: { LanguageModel: lm, navigator: nav },
    store,
    cacheKey: 'sr:langs',
    onChange: (s) => states.push(structuredClone(s)),
  });
  return { lm, ctl, states, store };
}

describe('createEnvController.start', () => {
  it('shows cached languages first, then the check result and fresh languages', async () => {
    const store = memoryStore({
      'sr:langs': JSON.stringify({ languages: ['en'], checkedAt: 'x' }),
    });
    const { ctl, states } = setup(
      { availability: (o) => (FIVE.has(outLang(o)) ? 'available' : 'unavailable') },
      store,
    );
    await ctl.start();
    expect(states[0]).toMatchObject({ check: null, languages: ['en'] });
    expect(states.at(-1)?.check?.model).toBe('available');
    expect(states.at(-1)?.languages).toEqual(['en', 'ja', 'es', 'de', 'fr']);
  });

  it('does not probe languages when the API is missing', async () => {
    const states: EnvState[] = [];
    const ctl = createEnvController({
      g: { navigator: nav },
      store: memoryStore(),
      cacheKey: 'sr:langs',
      onChange: (s) => states.push(structuredClone(s)),
    });
    await ctl.start();
    expect(states.at(-1)).toMatchObject({ check: { model: 'no-api' }, languages: null });
  });

  it('never calls create() (no download) while checking', async () => {
    const { ctl, lm } = setup({ availability: () => 'downloadable' });
    await ctl.start();
    expect(lm.calls.create).toHaveLength(0);
  });

  it('passes demo-specific check options (e.g. audio input for language learning)', async () => {
    const lm = createMockLM({
      availability: (o) =>
        o?.expectedInputs?.some((i) => i.type === 'audio') ? 'downloadable' : 'available',
    });
    const states: EnvState[] = [];
    const ctl = createEnvController({
      g: { LanguageModel: lm, navigator: nav },
      cacheKey: 'll:langs',
      checkOptions: { audioInput: true },
      onChange: (s) => states.push(structuredClone(s)),
    });
    await ctl.start();
    expect(states.at(-1)?.check).toMatchObject({ model: 'available', audioInput: 'downloadable' });
  });

  it('keeps the newest languages when an older detection finishes last', async () => {
    let phase: 'old' | 'new' = 'old';
    let calls = 0;
    const gates: (() => void)[] = [];
    const lm = createMockLM({
      availability: (o) => {
        calls += 1;
        if (calls === 1) return 'downloadable'; // the first environment check
        if (phase === 'new') return FIVE.has(outLang(o)) ? 'available' : 'unavailable';
        // the first detection: answers "available" for everything, but only later
        return new Promise<Availability>((r) => gates.push(() => r('available')));
      },
    });
    const store = memoryStore();
    const states: EnvState[] = [];
    const ctl = createEnvController({
      g: { LanguageModel: lm, navigator: nav },
      store,
      cacheKey: 'sr:langs',
      onChange: (s) => states.push(structuredClone(s)),
    });
    const started = ctl.start();
    await tick();
    expect(gates.length).toBeGreaterThan(0);
    phase = 'new';
    await ctl.prepare();
    expect(states.at(-1)?.languages).toEqual(['en', 'ja', 'es', 'de', 'fr']);
    for (const open of gates) open();
    await started;
    expect(states.at(-1)?.languages).toEqual(['en', 'ja', 'es', 'de', 'fr']);
    expect(JSON.parse(store.getItem('sr:langs') ?? '{}').languages).toEqual([
      'en',
      'ja',
      'es',
      'de',
      'fr',
    ]);
  });
});

describe('createEnvController.prepare', () => {
  it('downloads with progress, then re-checks the environment', async () => {
    let downloaded = false;
    const { ctl, states, lm } = setup({
      availability: () => (downloaded ? 'available' : 'downloadable'),
      downloadProgress: [0.25, 1],
    });
    await ctl.start();
    const done = ctl.prepare();
    downloaded = true;
    await done;
    const progress = states.map((s) => s.prepare).filter((p) => p.phase === 'running');
    expect(progress.map((p) => p.progress)).toEqual([0, 0.25, 1]);
    expect(states.at(-1)).toMatchObject({
      check: { model: 'available' },
      prepare: { phase: 'idle' },
    });
    expect(lm.calls.create).toHaveLength(1);
    expect(typeof lm.calls.create[0]?.monitor).toBe('function');
  });

  it('emits progress only when the shown percentage changes', async () => {
    let downloaded = false;
    const { ctl, states } = setup({
      availability: () => (downloaded ? 'available' : 'downloadable'),
      downloadProgress: [0.1, 0.101, 0.1049, 0.11, 0.11, 1, 1],
    });
    await ctl.start();
    const done = ctl.prepare();
    downloaded = true;
    await done;
    const progress = states.map((s) => s.prepare).filter((p) => p.phase === 'running');
    expect(progress.map((p) => p.progress)).toEqual([0, 0.1, 0.11, 1]);
  });

  it('prepares with the given options', async () => {
    const lm = createMockLM({ availability: () => 'downloadable' });
    const ctl = createEnvController({
      g: { LanguageModel: lm, navigator: nav },
      cacheKey: 'll:langs',
      prepareOptions: AUDIO_INPUT_OPTIONS,
      onChange: () => {},
    });
    await ctl.start();
    await ctl.prepare();
    expect(lm.calls.create[0]?.expectedInputs).toEqual(AUDIO_INPUT_OPTIONS.expectedInputs);
  });

  it('reports a failure with the error name', async () => {
    const { ctl, states } = setup({
      availability: () => 'downloadable',
      createError: new DOMException('net', 'NetworkError'),
    });
    await ctl.start();
    await ctl.prepare();
    expect(states.at(-1)?.prepare).toEqual({ phase: 'failed', error: 'NetworkError' });
  });

  it('can be cancelled even if create() never settles', async () => {
    const base = createMockLM({ availability: () => 'downloadable' });
    const lm = { ...base, create: () => new Promise<never>(() => {}) };
    const states: EnvState[] = [];
    const ctl = createEnvController({
      g: { LanguageModel: lm, navigator: nav },
      store: memoryStore(),
      cacheKey: 'sr:langs',
      onChange: (s) => states.push(structuredClone(s)),
    });
    await ctl.start();
    const p = ctl.prepare();
    ctl.cancel();
    await p;
    expect(states.at(-1)?.prepare).toEqual({ phase: 'cancelled' });
  });

  it('ignores a second prepare() while one is running', async () => {
    const base = createMockLM({ availability: () => 'downloadable' });
    let creates = 0;
    const lm = {
      ...base,
      create: () => {
        creates += 1;
        return new Promise<never>(() => {});
      },
    };
    const ctl = createEnvController({
      g: { LanguageModel: lm, navigator: nav },
      store: memoryStore(),
      cacheKey: 'sr:langs',
      onChange: () => {},
    });
    await ctl.start();
    const a = ctl.prepare();
    const b = ctl.prepare();
    await tick(); // let the first one reach create()
    ctl.cancel();
    await Promise.all([a, b]);
    expect(creates).toBe(1);
  });
});
