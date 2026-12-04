export interface Summary {
  count: number;
  min: number;
  max: number;
  mean: number;
  p50: number;
  p95: number;
}

const round1 = (n: number): number => Math.round(n * 10) / 10;

/** Nearest-rank percentile on a sorted array. */
export function percentile(sorted: number[], p: number): number {
  if (sorted.length === 0) return 0;
  const rank = Math.ceil((p / 100) * sorted.length);
  return sorted[Math.min(sorted.length, Math.max(1, rank)) - 1] ?? 0;
}

export function summarize(values: number[]): Summary {
  if (values.length === 0) return { count: 0, min: 0, max: 0, mean: 0, p50: 0, p95: 0 };
  const sorted = [...values].sort((a, b) => a - b);
  const sum = sorted.reduce((a, b) => a + b, 0);
  return {
    count: sorted.length,
    min: round1(sorted[0] ?? 0),
    max: round1(sorted[sorted.length - 1] ?? 0),
    mean: round1(sum / sorted.length),
    p50: round1(percentile(sorted, 50)),
    p95: round1(percentile(sorted, 95)),
  };
}

export interface FrameStats extends Summary {
  /** frames slower than 2x a 60 Hz frame */
  over33ms: number;
  over50ms: number;
  over100ms: number;
}

/** Summarizes requestAnimationFrame intervals (ms). */
export function frameStats(intervals: number[]): FrameStats {
  return {
    ...summarize(intervals),
    over33ms: intervals.filter((v) => v > 33.4).length,
    over50ms: intervals.filter((v) => v > 50).length,
    over100ms: intervals.filter((v) => v > 100).length,
  };
}

/** Converts timestamps into consecutive intervals. */
export function intervalsOf(timestamps: number[]): number[] {
  const out: number[] = [];
  for (let i = 1; i < timestamps.length; i += 1) {
    out.push((timestamps[i] ?? 0) - (timestamps[i - 1] ?? 0));
  }
  return out;
}

export type RafFn = (cb: (t: number) => void) => number;
export type CancelRafFn = (id: number) => void;

export interface RecordedFrameStats extends FrameStats {
  /** intervals dropped because the tab was hidden in between (rAF pauses while hidden) */
  excludedHidden: number;
  hiddenDuringRun: boolean;
}

export interface FrameRecorder {
  /** Call when the tab becomes hidden; the next interval is excluded from the stats. */
  markHidden(): void;
  stop(): RecordedFrameStats;
}

/** Records requestAnimationFrame intervals until stop() is called. */
export function startFrameRecorder(
  raf: RafFn,
  cancel: CancelRafFn,
  onFrame?: (t: number) => void,
): FrameRecorder {
  const intervals: number[] = [];
  let last: number | null = null;
  let hiddenPending = false;
  let excludedHidden = 0;
  let hiddenDuringRun = false;
  let id = 0;
  let running = true;
  const loop = (t: number): void => {
    if (!running) return;
    if (last !== null) {
      if (hiddenPending) excludedHidden += 1;
      else intervals.push(t - last);
    }
    hiddenPending = false;
    last = t;
    onFrame?.(t);
    id = raf(loop);
  };
  id = raf(loop);
  return {
    markHidden() {
      hiddenPending = true;
      hiddenDuringRun = true;
    },
    stop: () => {
      running = false;
      cancel(id);
      return { ...frameStats(intervals), excludedHidden, hiddenDuringRun };
    },
  };
}
