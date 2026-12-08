import { describe, expect, it } from 'vitest';
import { createMockLM } from '../testing/mock-lm';
import { checkEnvironment, type EnvCheck, unsupportedReasons } from './env';

const chrome = (major: number, mobile = false) => ({
  userAgent: `Mozilla/5.0 Chrome/${major}.0.0.0 Safari/537.36`,
  userAgentData: { brands: [{ brand: 'Google Chrome', version: String(major) }], mobile },
});

describe('checkEnvironment', () => {
  it('reports no-api when LanguageModel is missing', async () => {
    const c = await checkEnvironment({ g: { navigator: chrome(140) } });
    expect(c).toMatchObject({ model: 'no-api', chromeMajor: 140, mobile: false });
    expect(c.speechRecognition).toBe(false);
  });

  it('passes the given language options to availability() and reports the state', async () => {
    let seen: LanguageModelCreateCoreOptions | undefined;
    const lm = createMockLM({
      availability: (o) => {
        seen = o;
        return 'downloadable';
      },
    });
    const c = await checkEnvironment({ g: { LanguageModel: lm, navigator: chrome(158) } });
    expect(c.model).toBe('downloadable');
    expect(seen?.expectedInputs?.[0]?.languages).toEqual(['en']);
    expect(c.audioInput).toBeUndefined();
  });

  it('checks audio input only when asked', async () => {
    const lm = createMockLM({
      availability: (o) =>
        o?.expectedInputs?.some((i) => i.type === 'audio') ? 'unavailable' : 'available',
    });
    const c = await checkEnvironment({
      g: { LanguageModel: lm, navigator: chrome(158) },
      audioInput: true,
    });
    expect(c).toMatchObject({ model: 'available', audioInput: 'unavailable' });
  });

  it('turns a throwing or hanging availability() into "error"', async () => {
    const throwing = createMockLM({
      availability: () => {
        throw new DOMException('bad', 'InvalidStateError');
      },
    });
    const a = await checkEnvironment({ g: { LanguageModel: throwing, navigator: chrome(158) } });
    expect(a).toMatchObject({ model: 'error', modelError: { name: 'InvalidStateError' } });
    const hanging = createMockLM({ availability: () => new Promise<Availability>(() => {}) });
    const b = await checkEnvironment({
      g: { LanguageModel: hanging, navigator: chrome(158) },
      timeoutMs: 10,
    });
    expect(b).toMatchObject({ model: 'error', modelError: { name: 'TimeoutError' } });
  });

  it('detects speech APIs including the webkit prefix', async () => {
    const c = await checkEnvironment({
      g: { navigator: {}, webkitSpeechRecognition: class {}, speechSynthesis: {} },
    });
    expect(c).toMatchObject({
      speechRecognition: true,
      speechSynthesis: true,
      browser: null,
      mobile: null,
    });
  });
});

const base: EnvCheck = {
  model: 'available',
  browser: { brand: 'Google Chrome', version: '158' },
  chromeMajor: 158,
  mobile: false,
  speechRecognition: true,
  speechSynthesis: true,
};

describe('unsupportedReasons', () => {
  it('is empty when the model can be used or downloaded', () => {
    for (const model of ['available', 'downloadable', 'downloading'] as const) {
      expect(unsupportedReasons({ ...base, model })).toEqual([]);
    }
  });
  it('explains a missing API by browser and version', () => {
    expect(unsupportedReasons({ ...base, model: 'no-api', chromeMajor: 140 })).toEqual([
      'reason.oldChrome',
      'reason.noApi',
    ]);
    expect(
      unsupportedReasons({ ...base, model: 'no-api', chromeMajor: null, browser: null }),
    ).toEqual(['reason.notChrome', 'reason.noApi']);
    expect(unsupportedReasons({ ...base, model: 'no-api', mobile: true })).toEqual([
      'reason.mobile',
      'reason.noApi',
    ]);
  });
  it('points to device requirements when unavailable, and to the error otherwise', () => {
    expect(unsupportedReasons({ ...base, model: 'unavailable' })).toEqual(['reason.device']);
    expect(unsupportedReasons({ ...base, model: 'error' })).toEqual(['reason.error']);
  });
});
