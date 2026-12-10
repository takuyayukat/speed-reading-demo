import { describe, expect, it } from 'vitest';
import { score } from './score';

const unit = (wordCount: number, charCount: number) => ({ wordCount, charCount });

describe('score', () => {
  it('measured WPM x accuracy = effective speed (space-separated languages)', () => {
    const units = Array.from({ length: 300 }, () => unit(1, 5));
    expect(
      score({
        lang: 'en',
        units,
        elapsedMs: 60000,
        answers: [0, 1, 2, 3, 0],
        answerKey: [0, 1, 2, 3, 1],
      }),
    ).toEqual({
      speedUnit: 'wpm',
      measuredSpeed: 300,
      correctCount: 4,
      total: 5,
      accuracy: 0.8,
      effectiveSpeed: 240,
    });
  });

  it('uses CPM for no-space languages', () => {
    const units = Array.from({ length: 100 }, () => unit(2, 6)); // 600 chars
    const r = score({ lang: 'ja', units, elapsedMs: 30000, answers: [1, 2], answerKey: [1, 0] });
    expect(r).toMatchObject({ speedUnit: 'cpm', measuredSpeed: 1200, accuracy: 0.5 });
    expect(r.effectiveSpeed).toBe(600);
  });

  it('counts unanswered questions as wrong', () => {
    const r = score({
      lang: 'en',
      units: [unit(10, 50)],
      elapsedMs: 6000,
      answers: [null, 2],
      answerKey: [1, 2],
    });
    expect(r).toMatchObject({ measuredSpeed: 100, correctCount: 1, accuracy: 0.5 });
  });

  it('returns 0 instead of Infinity / NaN for no time or no questions', () => {
    const r = score({
      lang: 'en',
      units: [unit(10, 50)],
      elapsedMs: 0,
      answers: [],
      answerKey: [],
    });
    expect(r).toMatchObject({ measuredSpeed: 0, accuracy: 0, effectiveSpeed: 0, total: 0 });
  });

  it('rounds speeds to integers', () => {
    const r = score({
      lang: 'en',
      units: [unit(100, 500)],
      elapsedMs: 21000,
      answers: [0, 0, 1],
      answerKey: [0, 0, 0],
    });
    expect(r.measuredSpeed).toBe(286); // 285.71...
    expect(r.effectiveSpeed).toBe(190); // 285.71 * 2/3 = 190.47
    expect(r.accuracy).toBeCloseTo(2 / 3);
  });
});
