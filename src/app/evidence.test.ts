import { describe, expect, it } from 'vitest';
import { highlightSegments, locateEvidence } from './evidence';

const PARAGRAPHS = [
  'Mia sold 12 lanterns on Monday. Tom bought 3 red lamps on Friday.',
  'The shop in Varnholt opened in 1890.',
];

describe('locateEvidence', () => {
  it('finds an exact quote', () => {
    expect(locateEvidence(PARAGRAPHS, 'Tom bought 3 red lamps on Friday.', 'en')).toEqual({
      paragraph: 0,
      start: 32,
      end: 65,
    });
  });

  it('finds the closest sentence when the quote differs slightly', () => {
    const loc = locateEvidence(PARAGRAPHS, 'The shop in Varnholt was opened in 1890', 'en');
    expect(loc).toEqual({ paragraph: 1, start: 0, end: PARAGRAPHS[1]?.length });
  });

  it('returns null when nothing is close', () => {
    expect(locateEvidence(PARAGRAPHS, 'Whales sing in the deep ocean at night.', 'en')).toBeNull();
    expect(locateEvidence(PARAGRAPHS, '', 'en')).toBeNull();
  });

  it('works for a language without spaces', () => {
    const ja = ['ミアは月曜日にランタンを十二個売った。トムは金曜日に赤いランプを買った。'];
    const loc = locateEvidence(ja, 'トムは金曜日に赤いランプを買った。', 'ja');
    expect(loc?.paragraph).toBe(0);
    expect(ja[0]?.slice(loc?.start, loc?.end)).toBe('トムは金曜日に赤いランプを買った。');
  });
});

describe('highlightSegments', () => {
  it('cuts each paragraph into plain and marked parts with the question numbers', () => {
    const segs = highlightSegments(
      PARAGRAPHS,
      ['Tom bought 3 red lamps on Friday.', 'Mia sold 12 lanterns on Monday.', 'nothing here'],
      'en',
    );
    expect(segs[0]).toEqual([
      { text: 'Mia sold 12 lanterns on Monday.', marks: [1], labels: [1] },
      { text: ' ', marks: [], labels: [] },
      { text: 'Tom bought 3 red lamps on Friday.', marks: [0], labels: [0] },
    ]);
    expect(segs[1]).toEqual([{ text: PARAGRAPHS[1], marks: [], labels: [] }]);
  });

  it('merges overlapping evidence; each label only at the end of its evidence (review nit)', () => {
    const segs = highlightSegments(
      PARAGRAPHS,
      ['Mia sold 12 lanterns on Monday.', 'Mia sold 12 lanterns'],
      'en',
    );
    expect(segs[0]?.slice(0, 2)).toEqual([
      { text: 'Mia sold 12 lanterns', marks: [0, 1], labels: [1] },
      { text: ' on Monday.', marks: [0], labels: [0] },
    ]);
  });
});
