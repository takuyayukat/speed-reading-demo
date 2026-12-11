// Playback engine (design-speed-reading.md §4.3 / §7 core/player). DOM-free: placements listen
// to the "unit" event. Each unit has an absolute deadline (sum of durations), checked on every
// animation frame, so frame or timer delays never accumulate.
import type { DisplayUnit } from './segment';
import { clampSpeed, durationOf, pauseScale } from './timing';

/** requestAnimationFrame-like clock; inject a fake one in tests. */
export interface FrameClock {
  now(): number;
  requestFrame(cb: (time: number) => void): number;
  cancelFrame(id: number): void;
}

export const rafClock: FrameClock = {
  now: () => performance.now(),
  requestFrame: (cb) => requestAnimationFrame(cb),
  cancelFrame: (id) => cancelAnimationFrame(id),
};

/**
 * A gap between frames longer than this (hidden tab, suspended device) is treated as frozen
 * time: the current unit keeps its remaining time and the gap is not counted as reading time.
 */
export const MAX_FRAME_GAP_MS = 250;
/** adjustSpeed step (§4.3: ↑↓ ±10%). */
export const SPEED_STEP = 0.1;

export type PlayerState = 'idle' | 'playing' | 'paused' | 'finished';

export interface PlayerEvents {
  unit: { unit: DisplayUnit; index: number };
  state: { state: PlayerState };
  speed: { speed: number };
  /** Reading time without pauses. */
  end: { elapsedMs: number };
}

export interface Timing {
  lang: string;
  /** WPM or CPM (speedUnitOf(lang)); clamped. */
  speed: number;
}

export interface Player {
  readonly state: PlayerState;
  /** Index of the unit shown (or to be shown first). */
  readonly index: number;
  readonly speed: number;
  play(): void;
  pause(): void;
  toggle(): void;
  /** To the start of the current sentence; at its first unit, to the previous sentence. */
  back(): void;
  setSpeed(speed: number): void;
  /**
   * Replaces the units (e.g. "1 line" units laid out again after a resize) and moves to `index`
   * (clamped). Playing or paused: that unit is shown and gets its full time from now; the
   * reading time so far is kept. Idle: only the start position changes.
   */
  setUnits(units: readonly DisplayUnit[], index: number): void;
  /** +1: speed x 1.1, -1: speed x 0.9 (rounded, clamped). */
  adjustSpeed(direction: 1 | -1): void;
  /** Playing time so far, without pauses. */
  elapsedMs(): number;
  /**
   * Units passed over within a single frame (due, but replaced before they were painted), e.g.
   * after a jank shorter than MAX_FRAME_GAP_MS. For the tuning stats (?debug).
   */
  skippedUnits(): number;
  on<K extends keyof PlayerEvents>(event: K, fn: (e: PlayerEvents[K]) => void): () => void;
  destroy(): void;
}

export function createPlayer(
  initialUnits: readonly DisplayUnit[],
  timing: Timing,
  clock: FrameClock = rafClock,
): Player {
  const { lang } = timing;
  let units = initialUnits;
  // the whole passage takes its amount / speed; the pauses only shift time between units (§4.2)
  let scale = pauseScale(units, lang);
  let speed = clampSpeed(timing.speed, lang);
  let state: PlayerState = 'idle';
  let index = 0;
  /** While playing: absolute end time of the current unit. While paused: ms left of it. */
  let deadline = 0;
  let remaining: number | null = null;
  let elapsed = 0; // finished playing intervals
  let activeSince = 0; // start of the current playing interval
  let lastFrame = 0;
  let skipped = 0;
  let frameId: number | null = null;
  const listeners: { [K in keyof PlayerEvents]?: Set<(e: PlayerEvents[K]) => void> } = {};

  function emit<K extends keyof PlayerEvents>(event: K, e: PlayerEvents[K]): void {
    for (const fn of [...(listeners[event] ?? [])]) fn(e);
  }

  const durationAt = (i: number): number => {
    const u = units[i];
    return u ? durationOf(u, speed, lang, scale) : 0;
  };

  /** Reads the state without TypeScript narrowing (listeners can change it during emit). */
  const isPlaying = (): boolean => state === 'playing';

  function setState(next: PlayerState): void {
    state = next;
    emit('state', { state });
  }

  function show(i: number): void {
    index = i;
    const unit = units[i];
    if (unit) emit('unit', { unit, index: i });
  }

  function cancelFrame(): void {
    if (frameId !== null) clock.cancelFrame(frameId);
    frameId = null;
  }

  function requestFrame(): void {
    frameId = clock.requestFrame(tick);
  }

  function finish(at: number): void {
    cancelFrame();
    elapsed += at - activeSince;
    setState('finished');
    emit('end', { elapsedMs: elapsed });
  }

  function tick(): void {
    frameId = null;
    if (state !== 'playing') return;
    const now = clock.now();
    const gap = now - lastFrame;
    lastFrame = now;
    if (gap > MAX_FRAME_GAP_MS) {
      deadline += gap;
      activeSince += gap;
    }
    let advanced = 0;
    while (now >= deadline) {
      if (index >= units.length - 1) {
        finish(Math.min(now, deadline));
        return;
      }
      // the previous unit of this frame is replaced before it was painted
      if (advanced > 0) skipped += 1;
      advanced += 1;
      // set the deadline first: a "unit" listener may pause and read it
      deadline += durationAt(index + 1);
      show(index + 1);
      // a listener may have paused or destroyed the player
      if (!isPlaying()) return;
    }
    requestFrame();
  }

  function play(): void {
    if (state === 'playing' || state === 'finished') return;
    const now = clock.now();
    activeSince = now;
    lastFrame = now;
    if (units.length === 0) {
      finish(now);
      return;
    }
    const first = state === 'idle';
    deadline = now + (remaining ?? durationAt(index));
    remaining = null;
    setState('playing');
    if (first) show(index);
    // a listener may have paused or destroyed the player
    if (isPlaying()) requestFrame();
  }

  function pause(): void {
    if (state !== 'playing') return;
    const now = clock.now();
    cancelFrame();
    elapsed += now - activeSince;
    remaining = Math.max(0, deadline - now);
    setState('paused');
  }

  function jumpTo(i: number): void {
    if (state === 'playing') deadline = clock.now() + durationAt(i);
    else remaining = durationAt(i);
    show(i);
  }

  function back(): void {
    if (state === 'idle' || state === 'finished') return;
    const sentence = units[index]?.sentenceIndex ?? 0;
    const start = units.findIndex((u) => u.sentenceIndex === sentence);
    if (start < index) {
      jumpTo(start);
      return;
    }
    const prev = units.findIndex((u) => u.sentenceIndex === sentence - 1);
    jumpTo(prev >= 0 ? prev : start);
  }

  function setUnits(next: readonly DisplayUnit[], at: number): void {
    if (state === 'finished') return;
    units = next;
    scale = pauseScale(units, lang);
    const i = Math.max(0, Math.min(units.length - 1, Math.trunc(at)));
    if (state === 'idle') {
      index = i;
      return;
    }
    jumpTo(i);
  }

  function setSpeed(next: number): void {
    const clamped = clampSpeed(next, lang);
    if (clamped === speed) return;
    const ratio = speed / clamped;
    speed = clamped;
    if (state === 'playing') {
      const now = clock.now();
      deadline = now + Math.max(0, deadline - now) * ratio;
    } else if (remaining !== null) {
      remaining *= ratio;
    }
    emit('speed', { speed });
  }

  return {
    get state() {
      return state;
    },
    get index() {
      return index;
    },
    get speed() {
      return speed;
    },
    play,
    pause,
    toggle: () => (state === 'playing' ? pause() : play()),
    back,
    setSpeed,
    setUnits,
    adjustSpeed: (direction) => setSpeed(Math.round(speed * (1 + direction * SPEED_STEP))),
    elapsedMs: () => (state === 'playing' ? elapsed + clock.now() - activeSince : elapsed),
    skippedUnits: () => skipped,
    on(event, fn) {
      let set = listeners[event] as Set<typeof fn> | undefined;
      if (!set) {
        set = new Set();
        (listeners as Record<string, Set<typeof fn>>)[event] = set;
      }
      set.add(fn);
      return () => set.delete(fn);
    },
    destroy() {
      cancelFrame();
      if (state === 'playing') pause();
      for (const key of Object.keys(listeners)) delete listeners[key as keyof PlayerEvents];
    },
  };
}
