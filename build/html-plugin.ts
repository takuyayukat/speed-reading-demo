import type { HtmlTagDescriptor, Plugin } from 'vite';

/** Production-only Content Security Policy (design.md §10). */
export const PRODUCTION_CSP = [
  "default-src 'self'",
  "script-src 'self'",
  "object-src 'none'",
  "base-uri 'none'",
  "connect-src 'self'",
  "img-src 'self' data:",
  "require-trusted-types-for 'script'",
].join('; ');

/** Normalizes VITE_BASE so it always starts and ends with "/". Empty/undefined -> fallback. */
export function normalizeBase(
  value: string | undefined,
  fallback = '/speed-reading-demo/',
): string {
  const raw = (value ?? '').trim();
  if (raw === '') return fallback;
  if (raw === '/' || raw === './') return raw;
  let base = raw;
  if (!base.startsWith('/')) base = `/${base}`;
  if (!base.endsWith('/')) base = `${base}/`;
  return base;
}

/** Parses VITE_OT_TOKENS (comma separated). Blank entries are dropped. */
export function parseOriginTrialTokens(value: string | undefined): string[] {
  return (value ?? '')
    .split(',')
    .map((t) => t.trim())
    .filter((t) => t.length > 0);
}

export interface HeadTagOptions {
  tokens: string[];
  production: boolean;
}

/** Builds the <meta> tags injected into every HTML entry. */
export function buildHeadTags({ tokens, production }: HeadTagOptions): HtmlTagDescriptor[] {
  const tags: HtmlTagDescriptor[] = [];
  if (production) {
    tags.push({
      tag: 'meta',
      attrs: { 'http-equiv': 'Content-Security-Policy', content: PRODUCTION_CSP },
      injectTo: 'head-prepend',
    });
  }
  for (const token of tokens) {
    tags.push({
      tag: 'meta',
      attrs: { 'http-equiv': 'origin-trial', content: token },
      injectTo: 'head',
    });
  }
  return tags;
}

/** Vite plugin: CSP (build only) + origin trial tokens. */
export function htmlHeadPlugin(tokens: string[]): Plugin {
  let production = false;
  return {
    name: 'html-head-tags',
    configResolved(config) {
      production = config.command === 'build';
    },
    transformIndexHtml() {
      return buildHeadTags({ tokens, production });
    },
  };
}
