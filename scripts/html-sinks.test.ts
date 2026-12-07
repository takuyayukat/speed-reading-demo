import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { findHtmlSinks, scanDirs } from './html-sinks.mjs';

const tempDirs: string[] = [];

function makeTempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'sinks-'));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

describe('findHtmlSinks', () => {
  it.each([
    ['el.innerHTML = x;', 'innerHTML'],
    ['el.outerHTML = x;', 'outerHTML'],
    ["el.insertAdjacentHTML('beforeend', x);", 'insertAdjacentHTML'],
    ['document.write(x);', 'document.write('],
    ['document.writeln(x);', 'document.writeln('],
    ['el.setHTMLUnsafe(x);', 'setHTMLUnsafe'],
    ['range.createContextualFragment(x);', 'createContextualFragment'],
  ])('detects %s', (source, match) => {
    expect(findHtmlSinks(source)).toEqual([{ line: 1, match }]);
  });

  it('allows textContent and reports line numbers', () => {
    const src = 'el.textContent = a;\nconst b = 1;\nel.innerHTML = c;';
    expect(findHtmlSinks(src)).toEqual([{ line: 3, match: 'innerHTML' }]);
  });

  it('does not flag similar identifiers', () => {
    expect(findHtmlSinks('const myinnerHTMLish = 1; writer.write(x);')).toEqual([]);
  });
});

describe('scanDirs', () => {
  it('scans nested source files and skips test files', () => {
    const root = makeTempDir();
    mkdirSync(join(root, 'nested'));
    writeFileSync(join(root, 'ok.ts'), 'el.textContent = x;');
    writeFileSync(join(root, 'nested', 'bad.ts'), 'el.innerHTML = x;');
    writeFileSync(join(root, 'nested', 'bad.test.ts'), 'el.innerHTML = x;');
    writeFileSync(join(root, 'notes.md'), 'innerHTML');
    const result = scanDirs([root]);
    expect(result).toHaveLength(1);
    expect(result[0]?.file).toBe(join(root, 'nested', 'bad.ts'));
  });

  it('accepts individual files (e.g. index.html)', () => {
    const root = makeTempDir();
    const html = join(root, 'index.html');
    writeFileSync(html, '<script>document.write("x")</script>');
    expect(scanDirs([html])).toEqual([{ file: html, line: 1, match: 'document.write(' }]);
  });
});
