import { describe, expect, it } from 'vitest';
import { isObject, isString, parseJson } from './json';

describe('parseJson', () => {
  it('parses valid JSON and reports invalid JSON', () => {
    expect(parseJson('{"a":1}')).toEqual({ ok: true, value: { a: 1 }, errors: [] });
    const bad = parseJson('{oops');
    expect(bad.ok).toBe(false);
    expect(bad.errors[0]).toMatch(/invalid JSON/);
  });
});

describe('type guards', () => {
  it('isObject excludes arrays and null; isString checks strings', () => {
    expect(isObject({})).toBe(true);
    expect(isObject([])).toBe(false);
    expect(isObject(null)).toBe(false);
    expect(isString('a')).toBe(true);
    expect(isString(1)).toBe(false);
  });
});
