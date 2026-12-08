// PoC-7 only: compare a transcript with the sentence and its reading. The `reading` field was
// dropped from the design on 2026-12-08 (design-language-learning.md §3), so this stays in the PoC.
import { normalizeJa } from '../../src/shared/text/normalize';
import { charMatchRate } from '../../src/shared/text/similarity';

export interface JaComparison {
  kind: 'exact' | 'reading' | 'mismatch';
  /** char match rate against the written form */
  textRate: number;
  /** char match rate against the reading */
  readingRate: number;
}

/** PoC-7: compare a transcript with the sentence and its reading. */
export function compareJa(sentence: string, reading: string, transcript: string): JaComparison {
  const t = normalizeJa(transcript);
  const s = normalizeJa(sentence);
  const r = normalizeJa(reading);
  const textRate = charMatchRate(s, t);
  const readingRate = charMatchRate(r, t);
  if (t === s) return { kind: 'exact', textRate, readingRate };
  if (t === r) return { kind: 'reading', textRate, readingRate };
  return { kind: 'mismatch', textRate, readingRate };
}
