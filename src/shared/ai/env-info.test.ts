import { describe, expect, it } from 'vitest';
import { collectEnvironment, detectMobile, parseBrowser } from './env-info';

const DESKTOP_CHROME_UA =
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/148.0.0.0 Safari/537.36';
const GREASE = { brand: 'Not.A/Brand', version: '99' };

describe('parseBrowser (UA-CH brands)', () => {
  it('prefers the Google Chrome brand', () => {
    const list = [
      GREASE,
      { brand: 'Chromium', version: '148.0.7200.10' },
      { brand: 'Google Chrome', version: '148.0.7200.11' },
    ];
    expect(parseBrowser(list, DESKTOP_CHROME_UA)).toEqual({
      brand: 'Google Chrome',
      version: '148.0.7200.11',
      googleChrome: true,
      source: 'ua-ch',
    });
  });

  it.each([
    ['Microsoft Edge', '140.0.1'],
    ['Opera', '125'],
    ['Brave', '148'],
  ])(
    'names other Chromium browsers by their own brand (%s) and marks them as not Chrome',
    (brand, version) => {
      const list = [GREASE, { brand: 'Chromium', version: '148.0.7200.10' }, { brand, version }];
      expect(parseBrowser(list, DESKTOP_CHROME_UA)).toEqual({
        brand,
        version,
        googleChrome: false,
        source: 'ua-ch',
      });
    },
  );

  it('reports plain Chromium (and browsers that only expose "Chromium") as not Chrome', () => {
    const list = [GREASE, { brand: 'Chromium', version: '158.0.1' }];
    expect(parseBrowser(list, DESKTOP_CHROME_UA)).toMatchObject({
      brand: 'Chromium',
      googleChrome: false,
    });
  });
});

describe('parseBrowser (UA string fallback)', () => {
  it('cannot tell Google Chrome from Chromium by the UA string alone', () => {
    expect(parseBrowser(undefined, DESKTOP_CHROME_UA)).toEqual({
      brand: 'Chrome / Chromium',
      version: '148.0.0.0',
      googleChrome: null,
      source: 'ua',
    });
  });

  it.each([
    [
      'Microsoft Edge',
      'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36 Edg/140.0.3485.54',
      '140.0.3485.54',
    ],
    [
      'Opera',
      'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/139.0.0.0 Safari/537.36 OPR/123.0.0.0',
      '123.0.0.0',
    ],
    [
      'Samsung Internet',
      'Mozilla/5.0 (Linux; Android 14; SM-S911B) AppleWebKit/537.36 (KHTML, like Gecko) SamsungBrowser/28.0 Chrome/130.0.0.0 Mobile Safari/537.36',
      '28.0',
    ],
    [
      'Chrome for iOS',
      'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) CriOS/148.0.7200.10 Mobile/15E148 Safari/604.1',
      '148.0.7200.10',
    ],
  ])('detects %s from the UA string as not Chrome', (brand, ua, version) => {
    expect(parseBrowser(undefined, ua)).toEqual({
      brand,
      version,
      googleChrome: false,
      source: 'ua',
    });
  });

  it('returns null for non-Chromium browsers', () => {
    expect(parseBrowser(undefined, 'Mozilla/5.0 Gecko/20100101 Firefox/130.0')).toBeNull();
    expect(
      parseBrowser(
        undefined,
        'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Safari/605.1.15',
      ),
    ).toBeNull();
  });
});

describe('detectMobile', () => {
  it('uses userAgentData.mobile when present', () => {
    expect(detectMobile({ userAgentData: { mobile: true }, userAgent: DESKTOP_CHROME_UA })).toBe(
      true,
    );
    expect(detectMobile({ userAgentData: { mobile: false }, userAgent: 'iPhone' })).toBe(false);
  });

  it.each([
    'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1',
    'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) CriOS/148.0.7200.10 Mobile/15E148 Safari/604.1',
    'Mozilla/5.0 (iPad; CPU OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1',
    'Mozilla/5.0 (Android 14; Mobile; rv:130.0) Gecko/130.0 Firefox/130.0',
    'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/148.0.0.0 Safari/537.36',
  ])('falls back to the UA string without userAgentData: %s', (ua) => {
    expect(detectMobile({ userAgent: ua })).toBe(true);
  });

  it('treats an iPad that presents a desktop Mac UA as mobile (touch points)', () => {
    const ua =
      'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Safari/605.1.15';
    expect(detectMobile({ userAgent: ua, maxTouchPoints: 5 })).toBe(true);
    expect(detectMobile({ userAgent: ua, maxTouchPoints: 0 })).toBe(false);
  });

  it('is false for desktop UA strings and null without any information', () => {
    expect(detectMobile({ userAgent: DESKTOP_CHROME_UA })).toBe(false);
    expect(detectMobile({})).toBeNull();
  });
});

describe('collectEnvironment', () => {
  it('reads everything from the injected global object', async () => {
    const g = {
      navigator: {
        userAgent: DESKTOP_CHROME_UA,
        languages: ['ja-JP'],
        hardwareConcurrency: 8,
      },
      location: { origin: 'https://example.test', pathname: '/x/' },
      document: { querySelectorAll: () => ({ length: 2 }) },
      isSecureContext: true,
      crossOriginIsolated: false,
      LanguageModel: {},
    };
    const env = await collectEnvironment('1.2.3', g);
    expect(env).toMatchObject({
      appVersion: '1.2.3',
      page: { origin: 'https://example.test', pathname: '/x/' },
      originTrialMetaCount: 2,
      browser: { brand: 'Chrome / Chromium', version: '148.0.0.0', source: 'ua' },
      chromeMajor: 148,
      mobile: false,
      languages: ['ja-JP'],
      gpu: 'WebGPU not exposed',
      storage: null,
      isSecureContext: true,
    });
    expect((env.apis as Record<string, boolean>).LanguageModel).toBe(true);
  });
});
