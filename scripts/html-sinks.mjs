// Detects HTML-string DOM sinks (design.md §10). AI output must be rendered with textContent only.
// Biome's noDangerouslySetInnerHtml only covers React, so this grep-style check runs in `npm run check`.

import { readdirSync, readFileSync, statSync } from 'node:fs';
import { extname, join } from 'node:path';

export const SINK_PATTERN =
  /\b(innerHTML|outerHTML|insertAdjacentHTML|setHTMLUnsafe|createContextualFragment)\b|\bdocument\s*\.\s*write(ln)?\s*\(/g;

const SCANNED_EXTENSIONS = new Set(['.ts', '.tsx', '.js', '.mjs', '.html']);

/**
 * @param {string} source
 * @returns {{ line: number, match: string }[]}
 */
export function findHtmlSinks(source) {
  const hits = [];
  const lines = source.split(/\r?\n/);
  lines.forEach((text, index) => {
    for (const m of text.matchAll(SINK_PATTERN)) {
      hits.push({ line: index + 1, match: m[0] });
    }
  });
  return hits;
}

/**
 * @param {string} dir
 * @returns {string[]}
 */
export function listSourceFiles(dir) {
  const out = [];
  for (const name of readdirSync(dir)) {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) {
      out.push(...listSourceFiles(path));
    } else if (SCANNED_EXTENSIONS.has(extname(name)) && !name.includes('.test.')) {
      out.push(path);
    }
  }
  return out;
}

/**
 * Scans directories (recursively) and individual files.
 * @param {string[]} paths
 * @returns {{ file: string, line: number, match: string }[]}
 */
export function scanDirs(paths) {
  const violations = [];
  for (const path of paths) {
    const files = statSync(path).isDirectory() ? listSourceFiles(path) : [path];
    for (const file of files) {
      for (const hit of findHtmlSinks(readFileSync(file, 'utf8'))) {
        violations.push({ file, ...hit });
      }
    }
  }
  return violations;
}
