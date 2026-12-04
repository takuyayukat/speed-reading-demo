import { describe, expect, it } from 'vitest';
import { frameStats, intervalsOf, percentile, startFrameRecorder, summarize } from './stats';

describe('summarize', () => {
  it('returns zeros for empty input', () => {
    expect(summarize([])).toEqual({ count: 0, min: 0, max: 0, mean: 0, p50: 0, p95: 0 });
  });
  it('computes min/max/mean/percentiles', () => {
    const values = Array.from({ length: 20 }, (_, i) => i + 1);
    expect(summarize(values)).toEqual({ count: 20, min: 1, max: 20, mean: 10.5, p50: 10, p95: 19 });
  });
  it('percentile handles single value', () => {
    expect(percentile([7], 95)).toBe(7);
  });
});

describe('frameStats', () => {
  it('counts slow frames', () => {
    const s = frameStats([16.7, 16.6, 40, 60, 120]);
    expect(s.over33ms).toBe(3);
    expect(s.over50ms).toBe(2);
    expect(s.over100ms).toBe(1);
  });
  it('intervalsOf', () => {
    expect(intervalsOf([0, 16, 40])).toEqual([16, 24]);
    expect(intervalsOf([5])).toEqual([]);
  });
});

describe('startFrameRecorder', () => {
  it('records frames from an injected raf until stopped', () => {
    const queue: ((t: number) => void)[] = [];
    const raf = (cb: (t: number) => void): number => queue.push(cb);
    const cancelled: number[] = [];
    const seen: number[] = [];
    const rec = startFrameRecorder(
      raf,
      (id) => cancelled.push(id),
      (t) => seen.push(t),
    );
    for (const t of [0, 16, 32, 100]) queue.shift()?.(t);
    const stats = rec.stop();
    expect(seen).toEqual([0, 16, 32, 100]);
    expect(stats.count).toBe(3);
    expect(stats.max).toBe(68);
    expect(cancelled).toHaveLength(1);
    expect(stats.excludedHidden).toBe(0);
    expect(stats.hiddenDuringRun).toBe(false);
  });

  it('drops the interval that spans a hidden period', () => {
    const queue: ((t: number) => void)[] = [];
    const rec = startFrameRecorder(
      (cb) => queue.push(cb),
      () => {},
    );
    queue.shift()?.(0);
    queue.shift()?.(16);
    rec.markHidden();
    queue.shift()?.(5000); // tab came back after 5 s
    queue.shift()?.(5016);
    const stats = rec.stop();
    expect(stats.count).toBe(2);
    expect(stats.max).toBe(16);
    expect(stats.over100ms).toBe(0);
    expect(stats.excludedHidden).toBe(1);
    expect(stats.hiddenDuringRun).toBe(true);
  });
});
