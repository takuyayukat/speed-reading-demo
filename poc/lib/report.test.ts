import { describe, expect, it } from 'vitest';
import { detectApis, majorVersion, parseChromeVersion } from './env';
import { buildReport, toJson } from './report';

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
  });
});

describe('toJson', () => {
  it('serializes errors, bigint, Map, Set and cycles', () => {
    const cyc: Record<string, unknown> = { a: 1 };
    cyc.self = cyc;
    const json = toJson(
      { e: new RangeError('r'), b: 10n, m: new Map([['k', 1]]), s: new Set([1, 2]), cyc },
      0,
    );
    expect(JSON.parse(json)).toEqual({
      e: { name: 'RangeError', message: 'r' },
      b: '10',
      m: { k: 1 },
      s: [1, 2],
      cyc: { a: 1, self: '[circular]' },
    });
  });
});

describe('env helpers', () => {
  const ua =
    'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/148.0.0.0 Safari/537.36';
  it('prefers UA-CH full version', () => {
    const list = [
      { brand: 'Not.A/Brand', version: '99.0.0.0' },
      { brand: 'Chromium', version: '148.0.7200.10' },
      { brand: 'Google Chrome', version: '148.0.7200.10' },
    ];
    expect(parseChromeVersion(list, ua)).toBe('148.0.7200.10');
  });
  it('falls back to the UA string', () => {
    expect(parseChromeVersion(undefined, ua)).toBe('148.0.0.0');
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
