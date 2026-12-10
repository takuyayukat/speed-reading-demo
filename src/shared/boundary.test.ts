// src/shared/ is copied to the language learning demo as is (SOURCE.md), so it must not depend on
// demo-specific code or on runtime npm packages (review-p1a S4).
import { readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const ROOT = fileURLToPath(new URL('.', import.meta.url));

function tsFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const p = join(dir, e.name);
    if (e.isDirectory()) return tsFiles(p);
    return e.name.endsWith('.ts') && !e.name.endsWith('.test.ts') ? [p] : [];
  });
}

const IMPORT =
  /^\s*(?:import|export)\b[^'"]*?from\s+['"]([^'"]+)['"]|^\s*import\s+['"]([^'"]+)['"]/gm;

function importsOf(file: string): string[] {
  const src = readFileSync(file, 'utf8');
  return Array.from(src.matchAll(IMPORT), (m) => m[1] ?? m[2] ?? '');
}

describe('src/shared boundary', () => {
  const files = tsFiles(ROOT);

  it('finds the shared modules', () => {
    expect(files.length).toBeGreaterThan(10);
  });

  it('imports only relative modules inside src/shared (no npm runtime dependency)', () => {
    const bad: string[] = [];
    for (const file of files) {
      for (const spec of importsOf(file)) {
        const inside =
          spec.startsWith('.') && !relative(ROOT, join(file, '..', spec)).startsWith('..');
        if (!inside) bad.push(`${relative(ROOT, file)}: ${spec}`);
      }
    }
    expect(bad).toEqual([]);
  });
});
