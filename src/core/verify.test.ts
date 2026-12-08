import { describe, expect, it } from 'vitest';
import { hasDuplicateChoices, matchEvidence } from './verify';

describe('matchEvidence', () => {
  const passage = 'Mia visited Oslo in 2019. She bought a red bicycle there. It cost 300 euros.';
  it('accepts an exact quote with punctuation/width differences', () => {
    expect(matchEvidence(passage, 'she bought a red bicycle there', 'en')).toEqual({
      kind: 'exact',
      score: 1,
    });
  });
  it('accepts a near quote above the threshold', () => {
    const m = matchEvidence(passage, 'She bought a red bicycle here.', 'en');
    expect(m.kind).toBe('similar');
    expect(m.score).toBeGreaterThanOrEqual(0.8);
  });
  it('rejects an unrelated sentence', () => {
    expect(matchEvidence(passage, 'Tom likes swimming in summer.', 'en').kind).toBe('none');
  });
  it('rejects empty evidence', () => {
    expect(matchEvidence(passage, '  。 ', 'en')).toEqual({ kind: 'none', score: 0 });
  });
  it('works for Japanese', () => {
    const ja = '花子は二〇一九年に京都を訪れた。そこで赤い自転車を買った。';
    expect(matchEvidence(ja, '「そこで赤い自転車を買った」', 'ja').kind).toBe('exact');
  });
});

describe('hasDuplicateChoices', () => {
  it('detects duplicates after normalization', () => {
    expect(hasDuplicateChoices(['Oslo', 'oslo.', 'Bergen', 'Paris'])).toBe(true);
    expect(hasDuplicateChoices(['Oslo', 'Rome', 'Bergen', 'Paris'])).toBe(false);
  });
});
