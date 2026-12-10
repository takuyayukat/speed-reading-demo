import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { FORBIDDEN_IN_BUNDLE, findBundleProblems } from './bundle-check.mjs';

const tempDirs: string[] = [];

function makeDist(files: Record<string, string>): string {
  const dir = mkdtempSync(join(tmpdir(), 'bundle-'));
  tempDirs.push(dir);
  for (const [name, content] of Object.entries(files)) {
    mkdirSync(join(dir, name, '..'), { recursive: true });
    writeFileSync(join(dir, name), content);
  }
  return dir;
}

afterEach(() => {
  for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe('findBundleProblems', () => {
  it('lists the forbidden strings found in the built JS', () => {
    const dist = makeDist({
      'assets/index.js': 'const a = 1; /* linkedom */ x.parseFromString(s, "text/html");',
      'assets/ok.js': 'console.log(1);',
      'index.html': 'linkedom in html is not scanned',
    });
    expect(findBundleProblems(dist)).toEqual([
      { file: join(dist, 'assets/index.js'), match: 'linkedom' },
      { file: join(dist, 'assets/index.js'), match: 'parseFromString' },
    ]);
  });

  it('passes a clean bundle', () => {
    expect(findBundleProblems(makeDist({ 'assets/index.js': 'let x = 2;' }))).toEqual([]);
  });

  it('forbids linkedom (a Node DOM pulled in by budoux) and the HTML parser sink', () => {
    expect(FORBIDDEN_IN_BUNDLE).toEqual(['linkedom', 'parseFromString']);
  });
});
