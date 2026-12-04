#!/usr/bin/env node
import { scanDirs } from './html-sinks.mjs';

const dirs = process.argv.slice(2);
if (dirs.length === 0) {
  console.error('usage: check-no-html-sinks.mjs <dir-or-file>...');
  process.exit(2);
}

const violations = scanDirs(dirs);
if (violations.length > 0) {
  for (const v of violations) {
    console.error(`${v.file}:${v.line}: forbidden HTML sink "${v.match}" (use textContent)`);
  }
  process.exit(1);
}
console.log(`check-no-html-sinks: OK (${dirs.join(', ')})`);
