import type { IndexHtmlTransformContext, ResolvedConfig } from 'vite';
import { describe, expect, it } from 'vitest';
import {
  buildHeadTags,
  htmlHeadPlugin,
  normalizeBase,
  PRODUCTION_CSP,
  parseOriginTrialTokens,
} from './html-plugin';

/** Runs the plugin hooks the way Vite does for `vite` (serve) or `vite build`. */
function transformWith(command: ResolvedConfig['command'], tokens: string[]) {
  const plugin = htmlHeadPlugin(tokens);
  const { configResolved, transformIndexHtml } = plugin;
  if (typeof configResolved !== 'function' || typeof transformIndexHtml !== 'function') {
    throw new Error('htmlHeadPlugin hooks are expected to be plain functions');
  }
  configResolved.call({} as never, { command } as ResolvedConfig);
  return transformIndexHtml.call({} as never, '', {} as IndexHtmlTransformContext);
}

describe('normalizeBase', () => {
  it.each([
    [undefined, '/speed-reading-demo/'],
    ['', '/speed-reading-demo/'],
    ['/', '/'],
    ['/speed-reading-demo/', '/speed-reading-demo/'],
    ['speed-reading-demo', '/speed-reading-demo/'],
    ['/foo', '/foo/'],
    ['  /bar/ ', '/bar/'],
    ['./', './'],
  ])('%s -> %s', (input, expected) => {
    expect(normalizeBase(input)).toBe(expected);
  });

  it.each(['https://x.example/a/', 'http://localhost/', '//cdn.example/a/'])(
    'rejects the URL %s',
    (input) => {
      expect(() => normalizeBase(input)).toThrow(/not a URL/);
    },
  );
});

describe('parseOriginTrialTokens', () => {
  it('returns [] for empty input', () => {
    expect(parseOriginTrialTokens(undefined)).toEqual([]);
    expect(parseOriginTrialTokens('')).toEqual([]);
    expect(parseOriginTrialTokens(' , ')).toEqual([]);
  });
  it('splits and trims comma separated tokens', () => {
    expect(parseOriginTrialTokens('abc, def ,,ghi')).toEqual(['abc', 'def', 'ghi']);
  });
});

describe('buildHeadTags', () => {
  it('adds CSP only in production', () => {
    expect(buildHeadTags({ tokens: [], production: false })).toEqual([]);
    const tags = buildHeadTags({ tokens: [], production: true });
    expect(tags).toHaveLength(1);
    expect(tags[0]?.attrs).toEqual({
      'http-equiv': 'Content-Security-Policy',
      content: PRODUCTION_CSP,
    });
  });
  it('prepends CSP to <head> so it precedes every script tag', () => {
    const [csp] = buildHeadTags({ tokens: ['t1'], production: true });
    expect(csp).toMatchObject({ tag: 'meta', injectTo: 'head-prepend' });
  });
  it('emits one origin-trial meta per token', () => {
    const tags = buildHeadTags({ tokens: ['t1', 't2'], production: false });
    expect(tags.map((t) => t.attrs)).toEqual([
      { 'http-equiv': 'origin-trial', content: 't1' },
      { 'http-equiv': 'origin-trial', content: 't2' },
    ]);
  });
  it('CSP blocks HTML-string sinks via Trusted Types', () => {
    expect(PRODUCTION_CSP).toContain("require-trusted-types-for 'script'");
    expect(PRODUCTION_CSP).toContain("object-src 'none'");
  });
});

describe('htmlHeadPlugin', () => {
  const originTrial = { tag: 'meta', attrs: { 'http-equiv': 'origin-trial', content: 't1' } };

  it('omits CSP on the dev server', () => {
    expect(transformWith('serve', ['t1'])).toEqual([expect.objectContaining(originTrial)]);
  });
  it('adds CSP first on build', () => {
    expect(transformWith('build', ['t1'])).toEqual([
      expect.objectContaining({
        attrs: { 'http-equiv': 'Content-Security-Policy', content: PRODUCTION_CSP },
        injectTo: 'head-prepend',
      }),
      expect.objectContaining(originTrial),
    ]);
  });
});
