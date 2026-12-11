// Layout helpers of the in-place placement (design-speed-reading.md §4.3). DOM-free: the
// placement measures the spans (getClientRects) and passes the numbers here.

/** Where a unit's span starts on screen. `top` is null when it has no box (e.g. empty). */
export interface UnitBox {
  top: number | null;
  paragraph: number;
}

/** Tops closer than this (px) are the same line (sub-pixel rounding of inline boxes). */
const SAME_LINE_PX = 2;

/**
 * Index of the first unit of each rendered line: a new line starts where the top moves by more
 * than SAME_LINE_PX or the paragraph changes. A unit without a box stays on the current line.
 */
export function lineStarts(boxes: readonly UnitBox[]): number[] {
  const starts: number[] = [];
  let top: number | null = null;
  let paragraph = -1;
  boxes.forEach((box, i) => {
    const moved = box.top !== null && (top === null || Math.abs(box.top - top) > SAME_LINE_PX);
    if (i === 0 || box.paragraph !== paragraph || (moved && top !== null)) starts.push(i);
    if (box.top !== null) top = box.top;
    paragraph = box.paragraph;
  });
  return starts;
}

/** The current line is kept about this far down the viewport (§4.3: about 1/3 from the top). */
export const SCROLL_ANCHOR = 1 / 3;

/**
 * Window scroll position that puts an element whose top is `top` (viewport coordinates) at
 * SCROLL_ANCHOR of the viewport height.
 */
export function scrollTarget(p: { top: number; scrollY: number; viewport: number }): number {
  return Math.max(0, Math.round(p.scrollY + p.top - p.viewport * SCROLL_ANCHOR));
}
