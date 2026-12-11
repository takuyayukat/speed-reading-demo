import { describe, expect, it } from 'vitest';
import {
  clampSpeed,
  DEFAULT_SPEED,
  durationOf,
  MAX_SPEED,
  MIN_SPEED,
  pauseScale,
  speedUnitOf,
  unitAmount,
} from './timing';

const unit = (wordCount: number, charCount: number, pauseFactor = 1) => ({
  wordCount,
  charCount,
  pauseFactor,
});

describe('speedUnitOf', () => {
  it('is WPM for space-separated languages and CPM otherwise', () => {
    expect(speedUnitOf('en')).toBe('wpm');
    expect(speedUnitOf('es')).toBe('wpm');
    expect(speedUnitOf('ja')).toBe('cpm');
    expect(speedUnitOf('zh')).toBe('cpm');
    expect(speedUnitOf('th')).toBe('cpm');
    expect(speedUnitOf('not a tag!')).toBe('wpm');
  });
});

describe('clampSpeed', () => {
  it('caps at 1000 WPM / 2000 CPM and floors at the minimum', () => {
    expect(MAX_SPEED).toEqual({ wpm: 1000, cpm: 2000 });
    expect(clampSpeed(5000, 'en')).toBe(1000);
    expect(clampSpeed(5000, 'ja')).toBe(2000);
    expect(clampSpeed(0, 'en')).toBe(MIN_SPEED.wpm);
    expect(clampSpeed(Number.NaN, 'ja')).toBe(DEFAULT_SPEED.cpm);
    expect(clampSpeed(300, 'en')).toBe(300);
  });
});

describe('durationOf', () => {
  it('WPM -> ms for space-separated languages (by word count)', () => {
    expect(durationOf(unit(1, 5), 300, 'en')).toBe(200);
    expect(durationOf(unit(3, 15), 300, 'en')).toBe(600);
  });

  it('CPM -> ms for no-space languages (by character count)', () => {
    expect(durationOf(unit(2, 5), 600, 'ja')).toBe(500);
  });

  it('applies pauseFactor', () => {
    expect(durationOf(unit(1, 5, 2), 300, 'en')).toBe(400);
    expect(durationOf(unit(1, 5, 1.95), 300, 'en')).toBeCloseTo(390);
    expect(durationOf(unit(2, 5, 2.5), 600, 'ja')).toBe(1250);
  });

  it('clamps the speed', () => {
    expect(durationOf(unit(1, 5), 99999, 'en')).toBe(60);
    expect(durationOf(unit(1, 1), 99999, 'ja')).toBe(30);
  });

  it('gives a unit without words (punctuation only) the time of one word', () => {
    expect(durationOf(unit(0, 0), 300, 'en')).toBe(200);
  });
});

describe('pauseScale', () => {
  it('is Σamount / Σ(amount x pauseFactor), so the pauses do not change the total time', () => {
    // amounts 1, 2, 1 with factors 1, 2, 1 -> 4 / 6
    expect(pauseScale([unit(1, 5), unit(2, 9, 2), unit(1, 3)], 'en')).toBeCloseTo(4 / 6);
    // ja counts characters: 5 x 1 + 5 x 2.5 = 17.5 for 10 characters
    expect(pauseScale([unit(1, 5), unit(1, 5, 2.5)], 'ja')).toBeCloseTo(10 / 17.5);
  });

  it('counts a unit without words as one (like durationOf) and is 1 without units', () => {
    expect(pauseScale([unit(0, 0, 2), unit(1, 3)], 'en')).toBeCloseTo(2 / 3);
    expect(pauseScale([], 'en')).toBe(1);
  });

  it('makes the durations add up to the amount at the set speed', () => {
    const units = [unit(1, 5), unit(1, 4, 1.5), unit(2, 9, 2), unit(1, 3, 2.5)];
    const scale = pauseScale(units, 'en');
    const total = units.reduce((sum, u) => sum + durationOf(u, 300, 'en', scale), 0);
    expect(total).toBeCloseTo((5 * 60000) / 300);
    // the ratio between the units stays
    expect(durationOf(units[3] ?? unit(1, 1), 300, 'en', scale)).toBeCloseTo(
      2.5 * durationOf(units[0] ?? unit(1, 1), 300, 'en', scale),
    );
  });
});

describe('unitAmount', () => {
  it('sums words (WPM languages) or characters (CPM languages)', () => {
    const units = [unit(1, 5), unit(2, 9)];
    expect(unitAmount(units, 'en')).toBe(3);
    expect(unitAmount(units, 'ja')).toBe(14);
  });
});
