import { describe, expect, it } from 'vitest';
import { detectApis, majorVersion, parseChromeVersion } from '../../src/shared/ai/env-info';
import { groupVoices } from '../../src/shared/speech/synthesis';
import { buildReport, SUMMARY_MAX_CHARS, summarizeReport, toJson, toPocResult } from './report';

describe('buildReport', () => {
  it('orders results by PoC id and lists PoCs that did not run', () => {
    const r = buildReport({
      appVersion: '0.0.1',
      generatedAt: new Date('2026-12-04T00:00:00Z'),
      environment: { chromeVersion: '148.0.1' },
      results: {
        poc3: { status: 'skipped', startedAt: 'x', durationMs: 0 },
        poc1: { status: 'ok', startedAt: 'y', durationMs: 5, data: { a: 1 } },
      },
    });
    expect(r.schema).toBe('chrome-ai-poc-report');
    expect(r.generatedAt).toBe('2026-12-04T00:00:00.000Z');
    expect(Object.keys(r.results)).toEqual(['poc1', 'poc3']);
    expect(r.notRun).toEqual(['poc2', 'poc4', 'poc5', 'poc6', 'poc7']);
    expect(r.declarations).toEqual({});
    expect(r.modelAvailability).toBeNull();
  });

  it('includes declarations and model availability', () => {
    const r = buildReport({
      appVersion: '0.0.1',
      generatedAt: new Date(0),
      environment: null,
      results: {},
      declarations: { noChromeFlagsChanged: true },
      modelAvailability: { text: 'available', audio: 'unavailable' },
    });
    expect(r.declarations.noChromeFlagsChanged).toBe(true);
    expect(r.modelAvailability).toEqual({ text: 'available', audio: 'unavailable' });
  });
});

describe('toJson', () => {
  it('serializes errors, bigint, Map, Set, non-finite numbers and real cycles', () => {
    const cyc: Record<string, unknown> = { a: 1 };
    cyc.self = cyc;
    const json = toJson(
      {
        e: new RangeError('r'),
        b: 10n,
        m: new Map([['k', 1]]),
        s: new Set([1, 2]),
        n: Number.NaN,
        u: undefined,
        cyc,
      },
      0,
    );
    expect(JSON.parse(json)).toEqual({
      e: { name: 'RangeError', message: 'r' },
      b: '10',
      m: { k: 1 },
      s: [1, 2],
      n: null,
      cyc: { a: 1, self: '[circular]' },
    });
  });

  it('serializes an object referenced from two places twice (not as "[circular]")', () => {
    const x = { v: 1 };
    expect(JSON.parse(toJson({ a: x, b: x, list: [x, x] }))).toEqual({
      a: { v: 1 },
      b: { v: 1 },
      list: [{ v: 1 }, { v: 1 }],
    });
  });

  it('keeps PoC-5 style shared arrays intact', () => {
    const groups = groupVoices([{ name: 'A', lang: 'en-US', localService: true, default: true }]);
    const coverage = [{ lang: 'en', locales: groups[0]?.locales ?? [] }];
    const parsed = JSON.parse(toJson({ coverage, groups }));
    expect(parsed.groups[0].locales).toEqual(['en-US']);
    expect(parsed.coverage[0].locales).toEqual(['en-US']);
  });

  it('uses toJSON when present', () => {
    expect(JSON.parse(toJson({ d: new Date('2026-01-01T00:00:00Z') }))).toEqual({
      d: '2026-01-01T00:00:00.000Z',
    });
  });
});

describe('summarizeReport', () => {
  it('replaces bulky values and keeps the rest', () => {
    const s = summarizeReport({
      results: {
        poc2: {
          data: { summary: [{ key: 'en/short' }], runs: [{ text: 'long text '.repeat(30) }] },
        },
      },
      environment: { chromeVersion: '148', uaData: { highEntropy: { platformVersion: '15' } } },
      // biome-ignore lint/suspicious/noExplicitAny: deep access into free-form JSON in a test
    }) as Record<string, any>;
    expect(s.results.poc2.data.summary).toEqual([{ key: 'en/short' }]);
    expect(s.results.poc2.data.runs[0].text).toBe('[omitted: 300 chars]');
    expect(s.environment.uaData.highEntropy.platformVersion).toBe('15');
  });

  it('omits only long values; short values under bulky keys are kept', () => {
    const longText = 'x'.repeat(SUMMARY_MAX_CHARS + 1);
    const s = summarizeReport({
      modelAvailability: { text: 'available', audio: 'unavailable' },
      results: {
        poc1: {
          error: { name: 'QuotaExceededError', message: 'The response exceeded output limits.' },
          data: {
            languages: { supported: ['en', 'ja', 'es'], probes: [{ tag: 'en' }] },
            responseConstraint: [{ raw: longText, output: 'short output' }],
            conclusion: longText,
          },
        },
        poc5: { data: { voices: Array.from({ length: 50 }, (_, i) => ({ name: `Voice ${i}` })) } },
      },
      // biome-ignore lint/suspicious/noExplicitAny: deep access into free-form JSON in a test
    }) as Record<string, any>;
    expect(s.modelAvailability).toEqual({ text: 'available', audio: 'unavailable' });
    expect(s.results.poc1.error.name).toBe('QuotaExceededError');
    expect(s.results.poc1.data.languages.supported).toEqual(['en', 'ja', 'es']);
    expect(s.results.poc1.data.languages.probes).toEqual([{ tag: 'en' }]);
    expect(s.results.poc1.data.responseConstraint[0].output).toBe('short output');
    expect(s.results.poc1.data.responseConstraint[0].raw).toBe(
      `[omitted: ${SUMMARY_MAX_CHARS + 1} chars]`,
    );
    // a long string is omitted under any key
    expect(s.results.poc1.data.conclusion).toMatch(/^\[omitted: \d+ chars\]$/);
    expect(s.results.poc5.data.voices).toMatch(/^\[omitted: \d+ chars\]$/);
  });

  it('keeps exactly SUMMARY_MAX_CHARS, omits one more; long non-bulky objects are walked', () => {
    const atLimit = 'a'.repeat(SUMMARY_MAX_CHARS);
    const big = Object.fromEntries(Array.from({ length: 40 }, (_, i) => [`k${i}`, 'v'.repeat(10)]));
    const s = summarizeReport({
      atLimit,
      over: `${atLimit}b`,
      environment: big,
      // biome-ignore lint/suspicious/noExplicitAny: deep access into free-form JSON in a test
    }) as Record<string, any>;
    expect(s.atLimit).toBe(atLimit);
    expect(s.over).toBe(`[omitted: ${SUMMARY_MAX_CHARS + 1} chars]`);
    // not under a bulky key: kept field by field even though its JSON is long
    expect(s.environment).toEqual(big);
  });
});

describe('toPocResult', () => {
  const startedAt = new Date('2026-12-08T00:00:00Z');
  const base = { startedAt, durationMs: 7 };
  it('ok / skipped from returned data', () => {
    expect(toPocResult({ ...base, outcome: { data: { a: 1 } }, aborted: false })).toEqual({
      status: 'ok',
      startedAt: '2026-12-08T00:00:00.000Z',
      durationMs: 7,
      data: { a: 1 },
    });
    expect(
      toPocResult({ ...base, outcome: { data: { skipped: 'by user' } }, aborted: false }).status,
    ).toBe('skipped');
  });
  it('aborted when the signal fired even though run() returned, keeping the data', () => {
    const r = toPocResult({ ...base, outcome: { data: { skipped: 'by user' } }, aborted: true });
    expect(r.status).toBe('aborted');
    expect(r.data).toEqual({ skipped: 'by user' });
    expect(r.error?.name).toBe('AbortError');
  });
  it('error / aborted from a thrown error, keeping the partial data', () => {
    const quota = new DOMException('too long', 'QuotaExceededError');
    const e = toPocResult({
      ...base,
      outcome: { error: quota },
      aborted: false,
      partial: { p: 1 },
    });
    expect(e).toMatchObject({
      status: 'error',
      data: { p: 1 },
      error: { name: 'QuotaExceededError' },
    });
    const a = toPocResult({
      ...base,
      outcome: { error: new DOMException('x', 'AbortError') },
      aborted: false,
    });
    expect(a.status).toBe('aborted');
    expect(a.data).toBeUndefined();
    // an unrelated error raised while the user was aborting is still an abort
    expect(toPocResult({ ...base, outcome: { error: quota }, aborted: true }).status).toBe(
      'aborted',
    );
  });
});

describe('env helpers', () => {
  const ua =
    'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/148.0.0.0 Safari/537.36';
  it('prefers the Google Chrome brand from UA-CH', () => {
    const list = [
      { brand: 'Not.A/Brand', version: '99.0.0.0' },
      { brand: 'Chromium', version: '148.0.7200.10' },
      { brand: 'Google Chrome', version: '148.0.7200.11' },
    ];
    expect(parseChromeVersion(list, ua)).toEqual({
      brand: 'Google Chrome',
      version: '148.0.7200.11',
    });
  });
  it('reports Chromium for other Chromium browsers (e.g. Edge)', () => {
    const list = [
      { brand: 'Microsoft Edge', version: '148.0.1' },
      { brand: 'Chromium', version: '148.0.7200.10' },
    ];
    expect(parseChromeVersion(list, ua)?.brand).toBe('Chromium');
  });
  it('falls back to the UA string', () => {
    expect(parseChromeVersion(undefined, ua)?.version).toBe('148.0.0.0');
    expect(parseChromeVersion(undefined, 'Firefox/130')).toBeNull();
  });
  it('majorVersion', () => {
    expect(majorVersion('148.0.1')).toBe(148);
    expect(majorVersion(null)).toBeNull();
  });
  it('detectApis', () => {
    const apis = detectApis({ LanguageModel: 1, speechSynthesis: 1 });
    expect(apis.LanguageModel).toBe(true);
    expect(apis.speechSynthesis).toBe(true);
    expect(apis.SpeechRecognition).toBe(false);
  });
});
