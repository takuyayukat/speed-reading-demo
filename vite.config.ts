import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { loadEnv } from 'vite';
import { defineConfig } from 'vitest/config';
// Explicit .ts extension: required by Vite's native config loader (planned default).
import { htmlHeadPlugin, normalizeBase, parseOriginTrialTokens } from './build/html-plugin.ts';

const pkg = JSON.parse(readFileSync(new URL('./package.json', import.meta.url), 'utf8')) as {
  version: string;
};

export default defineConfig(({ mode }) => {
  // loadEnv also picks up VITE_* variables from process.env (e.g. GitHub Actions variables).
  const env = loadEnv(mode, process.cwd(), 'VITE_');
  return {
    base: normalizeBase(env.VITE_BASE),
    define: {
      __APP_VERSION__: JSON.stringify(pkg.version),
    },
    plugins: [htmlHeadPlugin(parseOriginTrialTokens(env.VITE_OT_TOKENS))],
    resolve: {
      // keep linkedom (pulled in by budoux's HTML processor, unused here) out of the bundle
      alias: [
        {
          find: /^linkedom$/,
          replacement: fileURLToPath(new URL('./build/linkedom-browser.ts', import.meta.url)),
        },
      ],
    },
    build: {
      target: 'es2022',
      // The polyfill is unnecessary for Chrome and would add inline script handling.
      modulePreload: { polyfill: false },
    },
    test: {
      include: ['**/*.test.ts'],
      exclude: ['node_modules/**', 'dist/**', 'e2e/**'],
      environment: 'node',
    },
  };
});
