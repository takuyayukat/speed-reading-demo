import { describe, expect, it } from 'vitest';
import { lineStarts, scrollTarget } from './lines';

describe('lineStarts', () => {
  it('starts a line where the top moves down or the paragraph changes', () => {
    expect(
      lineStarts([
        { top: 10, paragraph: 0 },
        { top: 10.4, paragraph: 0 }, // sub-pixel difference: same line
        { top: 40, paragraph: 0 },
        { top: 40, paragraph: 0 },
        { top: 100, paragraph: 1 },
        { top: 100, paragraph: 2 }, // a new paragraph is a new line even at the same top
      ]),
    ).toEqual([0, 2, 4, 5]);
  });

  it('keeps a unit without a box (null top) on the current line', () => {
    expect(
      lineStarts([
        { top: null, paragraph: 0 },
        { top: 10, paragraph: 0 },
        { top: null, paragraph: 0 },
        { top: 30, paragraph: 0 },
      ]),
    ).toEqual([0, 3]);
    expect(lineStarts([])).toEqual([]);
  });
});

describe('scrollTarget', () => {
  it('puts the line about a third from the top of the viewport', () => {
    // element 900 px below the viewport top, page scrolled by 200, viewport 600 high
    expect(scrollTarget({ top: 900, scrollY: 200, viewport: 600 })).toBe(900);
  });

  it('never scrolls above the page top', () => {
    expect(scrollTarget({ top: 50, scrollY: 0, viewport: 600 })).toBe(0);
  });
});
