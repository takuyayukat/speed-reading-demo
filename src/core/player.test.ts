import { describe, expect, it } from 'vitest';
import { createPlayer, type FrameClock, MAX_FRAME_GAP_MS } from './player';
import type { DisplayUnit } from './segment';

/** Fake requestAnimationFrame clock: frames run only when the test advances time. */
function fakeClock() {
  let t = 0;
  let nextId = 0;
  const pending = new Map<number, (t: number) => void>();
  const clock: FrameClock & { advance(ms: number, step?: number): void; time(): number } = {
    now: () => t,
    requestFrame(cb) {
      nextId += 1;
      pending.set(nextId, cb);
      return nextId;
    },
    cancelFrame(id) {
      pending.delete(id);
    },
    advance(ms, step = 1) {
      const end = t + ms;
      while (t < end) {
        t = Math.min(t + step, end);
        const cbs = [...pending.values()];
        pending.clear();
        for (const cb of cbs) cb(t);
      }
    },
    time: () => t,
  };
  return clock;
}

/** 1-word en units; 300 WPM = 200 ms per word. `s` = sentence index per unit. */
function units(sentences: number[], pause: number[] = []): DisplayUnit[] {
  return sentences.map((s, i) => ({
    text: `w${i}`,
    pauseFactor: pause[i] ?? 1,
    paragraphIndex: 0,
    sentenceIndex: s,
    wordCount: 1,
    charCount: 2,
  }));
}

function record(player: ReturnType<typeof createPlayer>, clock: ReturnType<typeof fakeClock>) {
  const shown: [number, number][] = [];
  const ends: number[] = [];
  player.on('unit', ({ index }) => shown.push([index, clock.time()]));
  player.on('end', ({ elapsedMs }) => ends.push(elapsedMs));
  return { shown, ends };
}

const EN = { lang: 'en', speed: 300 };

describe('createPlayer', () => {
  it('shows units in order for their durations (pauseFactor applied) and ends', () => {
    const clock = fakeClock();
    const player = createPlayer(units([0, 0, 1], [1, 2, 1]), EN, clock);
    const { shown, ends } = record(player, clock);
    expect(player.state).toBe('idle');
    player.play();
    clock.advance(2000);
    expect(shown).toEqual([
      [0, 0],
      [1, 200],
      [2, 600],
    ]);
    expect(ends).toEqual([800]);
    expect(player.state).toBe('finished');
    expect(player.elapsedMs()).toBe(800);
  });

  it('does not accumulate frame delays (deadlines are absolute)', () => {
    const clock = fakeClock();
    const player = createPlayer(units(Array(50).fill(0)), EN, clock);
    const { shown, ends } = record(player, clock);
    player.play();
    clock.advance(20000, 30); // 30 ms frames never line up with 200 ms units
    expect(shown).toHaveLength(50);
    for (const [index, t] of shown) {
      expect(t).toBeGreaterThanOrEqual(index * 200);
      expect(t).toBeLessThan(index * 200 + 30);
    }
    expect(ends[0]).toBeLessThan(50 * 200 + 30);
  });

  it('pause / resume keeps the remaining time and excludes paused time', () => {
    const clock = fakeClock();
    const player = createPlayer(units([0, 0]), EN, clock);
    const { shown, ends } = record(player, clock);
    const states: string[] = [];
    player.on('state', ({ state }) => states.push(state));
    player.play();
    clock.advance(150);
    player.pause();
    expect(player.state).toBe('paused');
    clock.advance(5000);
    expect(shown).toHaveLength(1);
    expect(player.elapsedMs()).toBe(150);
    player.play();
    clock.advance(49);
    expect(shown).toHaveLength(1);
    clock.advance(1);
    expect(shown.at(-1)).toEqual([1, 5200]);
    clock.advance(1000);
    expect(ends).toEqual([400]);
    expect(states).toEqual(['playing', 'paused', 'playing', 'finished']);
  });

  it('toggle switches between playing and paused', () => {
    const clock = fakeClock();
    const player = createPlayer(units([0]), EN, clock);
    player.toggle();
    expect(player.state).toBe('playing');
    player.toggle();
    expect(player.state).toBe('paused');
  });

  it('back: to the start of the current sentence, or the previous one at its start', () => {
    const clock = fakeClock();
    const player = createPlayer(units([0, 0, 1, 1, 1]), EN, clock);
    const { shown } = record(player, clock);
    player.play();
    clock.advance(800); // unit 4 (sentence 1) since t=800
    expect(player.index).toBe(4);
    player.back();
    expect(player.index).toBe(2);
    expect(shown.at(-1)).toEqual([2, 800]);
    player.back();
    expect(player.index).toBe(0);
    player.back();
    expect(player.index).toBe(0);
    // the jumped-to unit gets its full duration from now
    clock.advance(199);
    expect(player.index).toBe(0);
    clock.advance(1);
    expect(player.index).toBe(1);
  });

  it('back while paused shows the unit and stays paused', () => {
    const clock = fakeClock();
    const player = createPlayer(units([0, 1]), EN, clock);
    const { shown } = record(player, clock);
    player.play();
    clock.advance(250);
    player.pause();
    expect(player.index).toBe(1); // first unit of sentence 1 -> back goes to sentence 0
    player.back();
    expect(player.state).toBe('paused');
    expect(shown.at(-1)).toEqual([0, 250]);
    player.back();
    expect(shown).toHaveLength(4);
    clock.advance(1000);
    expect(player.index).toBe(0);
    player.play();
    clock.advance(200);
    expect(player.index).toBe(1);
  });

  it('setSpeed rescales the remaining time of the current unit and later units', () => {
    const clock = fakeClock();
    const player = createPlayer(units([0, 0, 0]), EN, clock);
    const { shown } = record(player, clock);
    const speeds: number[] = [];
    player.on('speed', ({ speed }) => speeds.push(speed));
    player.play();
    clock.advance(100); // 100 ms left at 300 WPM
    player.setSpeed(600); // -> 50 ms left, then 100 ms per word
    clock.advance(500);
    expect(shown).toEqual([
      [0, 0],
      [1, 150],
      [2, 250],
    ]);
    expect(speeds).toEqual([600]);
  });

  it('adjustSpeed changes the speed by ±10% and clamps it', () => {
    const clock = fakeClock();
    const player = createPlayer(units([0]), EN, clock);
    player.adjustSpeed(1);
    expect(player.speed).toBe(330);
    player.adjustSpeed(-1);
    expect(player.speed).toBe(297);
    player.setSpeed(5000);
    expect(player.speed).toBe(1000);
    player.adjustSpeed(1);
    expect(player.speed).toBe(1000);
    const ja = createPlayer(units([0]), { lang: 'ja', speed: 5000 }, clock);
    expect(ja.speed).toBe(2000);
  });

  it(`treats a frame gap over ${MAX_FRAME_GAP_MS} ms (hidden tab) as frozen time`, () => {
    const clock = fakeClock();
    const player = createPlayer(units([0, 0, 0]), EN, clock);
    const { shown, ends } = record(player, clock);
    player.play();
    clock.advance(100);
    clock.advance(10000, 10000); // one frame after a 10 s stall
    expect(shown).toHaveLength(1);
    clock.advance(1000);
    expect(ends).toHaveLength(1);
    expect(ends[0]).toBeLessThan(700);
  });

  it('ignores controls after finishing; play on empty units ends immediately', () => {
    const clock = fakeClock();
    const player = createPlayer(units([0]), EN, clock);
    const { shown, ends } = record(player, clock);
    player.play();
    clock.advance(300);
    player.play();
    player.back();
    clock.advance(300);
    expect(shown).toHaveLength(1);
    expect(ends).toEqual([200]);

    const empty = createPlayer([], EN, clock);
    const r = record(empty, clock);
    empty.play();
    expect(r.ends).toEqual([0]);
    expect(empty.state).toBe('finished');
  });

  it('a listener that pauses on a unit keeps that unit’s full time for the resume', () => {
    const clock = fakeClock();
    const player = createPlayer(units([0, 0, 1]), EN, clock);
    const { shown } = record(player, clock);
    player.on('unit', ({ index }) => {
      if (index === 1 || index === 0) player.pause();
    });
    player.play();
    expect(player.state).toBe('paused');
    player.play();
    clock.advance(200);
    expect(player.state).toBe('paused');
    expect(shown.at(-1)).toEqual([1, 200]);
    player.play();
    clock.advance(199);
    expect(player.index).toBe(1);
    clock.advance(1);
    expect(player.index).toBe(2);
  });

  it('on() returns an unsubscribe function; destroy stops frames', () => {
    const clock = fakeClock();
    const player = createPlayer(units([0, 0, 0]), EN, clock);
    const seen: number[] = [];
    const off = player.on('unit', ({ index }) => seen.push(index));
    player.play();
    clock.advance(200);
    off();
    clock.advance(200);
    expect(seen).toEqual([0, 1]);
    player.destroy();
    const at = player.index;
    clock.advance(1000);
    expect(player.index).toBe(at);
  });

  it('counts the units passed over within one frame (never painted) for tuning (review nit)', () => {
    const clock = fakeClock();
    // 1000 WPM = 60 ms per word
    const player = createPlayer(units([0, 0, 0, 0, 0]), { lang: 'en', speed: 1000 }, clock);
    player.play();
    expect(player.skippedUnits()).toBe(0);
    // one 200 ms frame (a jank under MAX_FRAME_GAP_MS): units 1, 2 and 3 are due; 1 and 2 are
    // never painted
    clock.advance(200, 200);
    expect(player.index).toBe(3);
    expect(player.skippedUnits()).toBe(2);
    clock.advance(1000, 10);
    expect(player.skippedUnits()).toBe(2);
  });
});
