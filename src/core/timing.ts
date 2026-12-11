// Display time of a unit (design-speed-reading.md §4.2 / §4.3 / §7 core/timing).
// Space-separated languages are timed in words per minute, the others in characters per minute.
import { usesSpaces } from '../shared/text/script';

export type SpeedUnit = 'wpm' | 'cpm';

/** Speed limits (design §4.3: about 1000 WPM / 2000 CPM) and defaults. */
export const MAX_SPEED: Readonly<Record<SpeedUnit, number>> = { wpm: 1000, cpm: 2000 };
export const MIN_SPEED: Readonly<Record<SpeedUnit, number>> = { wpm: 50, cpm: 100 };
export const DEFAULT_SPEED: Readonly<Record<SpeedUnit, number>> = { wpm: 250, cpm: 500 };

/** The part of a DisplayUnit that timing needs. */
export interface TimedUnit {
  wordCount: number;
  charCount: number;
  pauseFactor: number;
}

export function speedUnitOf(lang: string): SpeedUnit {
  return usesSpaces(lang) ? 'wpm' : 'cpm';
}

/** Speed limited to [MIN_SPEED, MAX_SPEED] of the language's unit; NaN gives the default. */
export function clampSpeed(speed: number, lang: string): number {
  const u = speedUnitOf(lang);
  if (Number.isNaN(speed)) return DEFAULT_SPEED[u];
  return Math.min(MAX_SPEED[u], Math.max(MIN_SPEED[u], speed));
}

export type CountedUnit = Pick<TimedUnit, 'wordCount' | 'charCount'>;

/** Words (WPM languages) or characters (CPM languages) of one unit. */
function amountOf(unit: CountedUnit, u: SpeedUnit): number {
  return u === 'wpm' ? unit.wordCount : unit.charCount;
}

/** Total words or characters of the units, the amount used for reading speed. */
export function unitAmount(units: readonly CountedUnit[], lang: string): number {
  const u = speedUnitOf(lang);
  return units.reduce((sum, unit) => sum + amountOf(unit, u), 0);
}

/** Amount used for timing: a unit without any word / character counts as one. */
const timedAmountOf = (unit: CountedUnit, u: SpeedUnit): number => Math.max(1, amountOf(unit, u));

/**
 * Scale of the pause factors so the whole passage takes its amount / the set speed (§4.2, user
 * decision 2026-12-11): Σamount / Σ(amount x pauseFactor). The pauses keep their ratio but no
 * longer add time (they lowered the measured speed: ja 1572 → 767 CPM, en 1000 → 727 WPM).
 */
export function pauseScale(units: readonly TimedUnit[], lang: string): number {
  const u = speedUnitOf(lang);
  let amount = 0;
  let weighted = 0;
  for (const unit of units) {
    const a = timedAmountOf(unit, u);
    amount += a;
    weighted += a * unit.pauseFactor;
  }
  return amount > 0 && weighted > 0 ? amount / weighted : 1;
}

/**
 * ms to show a unit: (words or characters) / speed x pauseFactor x scale (pauseScale of all the
 * units; 1 = pauses add time). A unit without any word or character (punctuation only, e.g. a
 * lone dash) is shown as long as one word / character.
 */
export function durationOf(unit: TimedUnit, speed: number, lang: string, scale = 1): number {
  const amount = timedAmountOf(unit, speedUnitOf(lang));
  return ((amount * 60000) / clampSpeed(speed, lang)) * unit.pauseFactor * scale;
}
