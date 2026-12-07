import { describe, expect, it } from 'vitest';
import type { Report } from './report';
import { createReportStore } from './report-store';

function setup() {
  const rendered: Report[] = [];
  let t = Date.parse('2026-12-07T18:45:57Z');
  const store = createReportStore({
    appVersion: '0.0.1',
    render: (r) => rendered.push(r),
    declarations: () => ({ noChromeFlagsChanged: true }),
    clock: () => {
      t += 1000;
      return new Date(t);
    },
  });
  return { store, rendered, last: () => rendered[rendered.length - 1] };
}

const ok = (startedAt: string) => ({ status: 'ok' as const, startedAt, durationMs: 5 });

describe('ReportStore', () => {
  it('re-renders with the result and a newer generatedAt as soon as a PoC finishes', () => {
    const { store, rendered, last } = setup();
    const before = store.refresh();
    expect(before.results).toEqual({});
    store.setResult('poc1', ok('2026-12-07T18:46:14Z'));
    expect(rendered).toHaveLength(2);
    expect(last()?.results.poc1?.status).toBe('ok');
    expect(last()?.notRun).not.toContain('poc1');
    expect(Date.parse(last()?.generatedAt ?? '')).toBeGreaterThan(Date.parse(before.generatedAt));
  });

  it('keeps every result across a run of several PoCs', () => {
    const { store, last } = setup();
    store.setResult('poc3', ok('2026-12-07T18:46:14Z'));
    store.setResult('poc2', { ...ok('2026-12-07T18:50:00Z'), status: 'aborted' });
    store.refresh(); // end of "run all"
    expect(Object.keys(last()?.results ?? {})).toEqual(['poc2', 'poc3']);
    expect(last()?.notRun).toEqual(['poc1', 'poc4', 'poc5', 'poc6', 'poc7']);
    expect(last()?.declarations).toEqual({ noChromeFlagsChanged: true });
  });

  it('re-renders on environment and model availability updates', () => {
    const { store, last } = setup();
    store.setEnvironment({ os: 'macOS' });
    store.setModelAvailability({ text: 'available' });
    expect(last()?.environment).toEqual({ os: 'macOS' });
    expect(last()?.modelAvailability).toEqual({ text: 'available' });
  });
});
