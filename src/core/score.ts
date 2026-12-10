// Scoring (design-speed-reading.md §5): effective speed = measured speed x accuracy.
import { type CountedUnit, type SpeedUnit, speedUnitOf, unitAmount } from './timing';

export interface ScoreInput {
  lang: string;
  /** Units that were read (DisplayUnit[]): their words / characters give the amount read. */
  units: readonly CountedUnit[];
  /** Reading time without pauses (Player elapsedMs). */
  elapsedMs: number;
  /** Chosen choice per question; null = not answered (counted as wrong). */
  answers: readonly (number | null)[];
  /** Correct choice per question. */
  answerKey: readonly number[];
}

export interface ScoreResult {
  speedUnit: SpeedUnit;
  /** Words or characters per minute, rounded. 0 when no time was measured. */
  measuredSpeed: number;
  correctCount: number;
  total: number;
  /** 0..1 (0 when there are no questions). */
  accuracy: number;
  /** measured speed x accuracy (from the unrounded speed), rounded. */
  effectiveSpeed: number;
}

export function score(input: ScoreInput): ScoreResult {
  const speedUnit = speedUnitOf(input.lang);
  const amount = unitAmount(input.units, input.lang);
  const speed = input.elapsedMs > 0 ? (amount * 60000) / input.elapsedMs : 0;
  const total = input.answerKey.length;
  const correctCount = input.answerKey.filter((key, i) => input.answers[i] === key).length;
  const accuracy = total > 0 ? correctCount / total : 0;
  return {
    speedUnit,
    measuredSpeed: Math.round(speed),
    correctCount,
    total,
    accuracy,
    effectiveSpeed: Math.round(speed * accuracy),
  };
}
