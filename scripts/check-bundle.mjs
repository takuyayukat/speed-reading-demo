#!/usr/bin/env node
import { findBundleProblems } from './bundle-check.mjs';

const dir = process.argv[2] ?? 'dist';
const problems = findBundleProblems(dir);
if (problems.length > 0) {
  for (const p of problems) console.error(`${p.file}: "${p.match}" must not be in the bundle`);
  process.exit(1);
}
console.log(`check-bundle: OK (${dir})`);
