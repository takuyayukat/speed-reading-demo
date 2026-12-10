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

  it('names other Chromium browsers and detects mobiles without userAgentData', async () => {
    const edge = await checkEnvironment({
      g: {
        navigator: {
          userAgent: 'Mozilla/5.0 Chrome/140.0.0.0 Safari/537.36 Edg/140.0.1',
          userAgentData: {
            brands: [
              { brand: 'Chromium', version: '140' },
              { brand: 'Microsoft Edge', version: '140' },
            ],
            mobile: false,
          },
        },
      },
    });
    expect(edge).toMatchObject({
      browser: { brand: 'Microsoft Edge', googleChrome: false },
      chromeMajor: 140,
      mobile: false,
    });
    const iphone = await checkEnvironment({
      g: {
        navigator: {
          userAgent:
            'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) CriOS/148.0.7200.10 Mobile/15E148 Safari/604.1',
        },
      },
    });
    expect(iphone).toMatchObject({ model: 'no-api', mobile: true });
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
  browser: { brand: 'Google Chrome', version: '158', googleChrome: true, source: 'ua-ch' },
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
  it('asks for Google Chrome (not a newer version) in other Chromium browsers', () => {
    const edge = {
      brand: 'Microsoft Edge',
      version: '140',
      googleChrome: false,
      source: 'ua-ch',
    } as const;
    expect(
      unsupportedReasons({ ...base, model: 'no-api', browser: edge, chromeMajor: 140 }),
    ).toEqual(['reason.notChrome', 'reason.noApi']);
    // UA string only (Chrome or Chromium unknown): judge by the version
    const ua = {
      brand: 'Chrome / Chromium',
      version: '140',
      googleChrome: null,
      source: 'ua',
    } as const;
    expect(unsupportedReasons({ ...base, model: 'no-api', browser: ua, chromeMajor: 140 })).toEqual(
      ['reason.oldChrome', 'reason.noApi'],
    );
  });
  it('on phones, explains the device instead of asking for (another) Chrome', () => {
    const ios = {
      brand: 'Chrome for iOS',
      version: '148',
      googleChrome: false,
      source: 'ua',
    } as const;
    expect(
      unsupportedReasons({
        ...base,
        model: 'no-api',
        browser: ios,
        chromeMajor: 148,
        mobile: true,
      }),
    ).toEqual(['reason.mobile', 'reason.noApi']);
  });
  it('points to device requirements when unavailable, and to the error otherwise', () => {
    expect(unsupportedReasons({ ...base, model: 'unavailable' })).toEqual(['reason.device']);
    expect(unsupportedReasons({ ...base, model: 'error' })).toEqual(['reason.error']);
  });
});
