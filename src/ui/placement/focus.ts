// Focus letter of a word for the centered RSVP display (design-speed-reading.md §4.3): the letter
// about 35% from the left is coloured and kept at the same x position. DOM-free.

/** Index of the focus letter in a word of `letters` letters. */
export function focusIndex(letters: number): number {
  if (letters <= 1) return 0;
  return Math.min(letters - 1, Math.floor(letters * 0.35));
}

export interface FocusParts {
  left: string;
  focus: string;
  right: string;
}

const LETTER = /[\p{L}\p{N}]/u;

/**
 * Splits a word (with its punctuation) at the focus letter. Graphemes stay whole; leading and
 * trailing punctuation does not count. A word without letters is all focus.
 */
export function splitAtFocus(word: string): FocusParts {
  const graphemes = Array.from(
    new Intl.Segmenter(undefined, { granularity: 'grapheme' }).segment(word),
    (s) => s.segment,
  );
  const first = graphemes.findIndex((g) => LETTER.test(g));
  if (first < 0) return { left: '', focus: word, right: '' };
  let last = graphemes.length - 1;
  while (last > first && !LETTER.test(graphemes[last] ?? '')) last -= 1;
  const at = first + focusIndex(last - first + 1);
  return {
    left: graphemes.slice(0, at).join(''),
    focus: graphemes[at] ?? '',
    right: graphemes.slice(at + 1).join(''),
  };
}
