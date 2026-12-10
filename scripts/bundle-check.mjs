// Strings that must never be in the built page JS (run after `vite build`, see check-bundle.mjs).
// - linkedom: a DOM for Node that budoux pulls in unless its browser mapping is applied
//   (build/budoux-browser.ts); it would add ~150 KB gzip.
// - parseFromString: an HTML parser sink (Trusted Types); the app never parses HTML.
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';

export const FORBIDDEN_IN_BUNDLE = ['linkedom', 'parseFromString'];

function listJs(dir) {
  const out = [];
  for (const name of readdirSync(dir).sort()) {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) out.push(...listJs(path));
    else if (name.endsWith('.js')) out.push(path);
  }
  return out;
}

/** Every forbidden string found in the .js files under `dir`. */
export function findBundleProblems(dir) {
  const problems = [];
  for (const file of listJs(dir)) {
    const text = readFileSync(file, 'utf8');
    for (const match of FORBIDDEN_IN_BUNDLE) {
      if (text.includes(match)) problems.push({ file, match });
    }
  }
  return problems;
}
