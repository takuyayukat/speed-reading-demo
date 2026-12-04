// Text helpers for the PoC page. Will move to src/shared/text in P1-a.

const NO_SPACE_SCRIPTS = new Set([
  'Hani',
  'Hans',
  'Hant',
  'Jpan',
  'Hira',
  'Kana',
  'Thai',
  'Laoo',
  'Khmr',
  'Mymr',
  'Tibt',
]);

/** true if the language's main script separates words with spaces (design.md §3.3). */
export function usesSpaces(lang: string): boolean {
  try {
    const script = new Intl.Locale(lang).maximize().script;
    return script === undefined || !NO_SPACE_SCRIPTS.has(script);
  } catch {
    return true;
  }
}

/** Counts the length unit used for speed: words (space languages) or characters (others). */
export function countUnits(text: string, lang: string): { unit: 'words' | 'chars'; count: number } {
  if (usesSpaces(lang)) {
    const seg = new Intl.Segmenter(lang, { granularity: 'word' });
    let count = 0;
    for (const s of seg.segment(text)) if (s.isWordLike) count += 1;
    return { unit: 'words', count };
  }
  const seg = new Intl.Segmenter(lang, { granularity: 'grapheme' });
  let count = 0;
  for (const s of seg.segment(text)) if (!/^[\p{P}\p{S}\s]+$/u.test(s.segment)) count += 1;
  return { unit: 'chars', count };
}

/** Removes width / quote / punctuation / whitespace variation before comparing (design-speed-reading §3.2 ③-a). */
export function normalizeForMatch(text: string): string {
  return text
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[\p{P}\p{S}\s]/gu, '');
}

function bigrams(s: string): Map<string, number> {
  const chars = Array.from(s);
  const map = new Map<string, number>();
  for (let i = 0; i < chars.length - 1; i += 1) {
    const key = `${chars[i]}${chars[i + 1]}`;
    map.set(key, (map.get(key) ?? 0) + 1);
  }
  return map;
}

/** Dice coefficient over character bigrams (multiset). */
export function diceCoefficient(a: string, b: string): number {
  if (a === b) return 1;
  const ba = bigrams(a);
  const bb = bigrams(b);
  let total = 0;
  for (const n of ba.values()) total += n;
  for (const n of bb.values()) total += n;
  if (total === 0) return 0;
  let overlap = 0;
  for (const [k, n] of ba) overlap += Math.min(n, bb.get(k) ?? 0);
  return (2 * overlap) / total;
}

export function splitSentences(text: string, lang: string): string[] {
  const seg = new Intl.Segmenter(lang, { granularity: 'sentence' });
  return Array.from(seg.segment(text), (s) => s.segment.trim()).filter((s) => s.length > 0);
}

export interface EvidenceMatch {
  kind: 'exact' | 'similar' | 'none';
  score: number;
}

/** Checks that `evidence` is quoted from `passage` (exact after normalization, else Dice >= threshold). */
export function matchEvidence(
  passage: string,
  evidence: string,
  lang: string,
  threshold = 0.8,
): EvidenceMatch {
  const ev = normalizeForMatch(evidence);
  if (ev.length === 0) return { kind: 'none', score: 0 };
  if (normalizeForMatch(passage).includes(ev)) return { kind: 'exact', score: 1 };
  const sentences = splitSentences(passage, lang).map(normalizeForMatch);
  const windows = [...sentences];
  for (let i = 0; i < sentences.length - 1; i += 1)
    windows.push(`${sentences[i]}${sentences[i + 1]}`);
  let best = 0;
  for (const w of windows) best = Math.max(best, diceCoefficient(ev, w));
  return { kind: best >= threshold ? 'similar' : 'none', score: Math.round(best * 1000) / 1000 };
}

/** true if two choices become identical after normalization. */
export function hasDuplicateChoices(choices: string[]): boolean {
  const seen = new Set(choices.map(normalizeForMatch));
  return seen.size !== choices.length;
}

export function katakanaToHiragana(text: string): string {
  return text.replace(/[ァ-ヶ]/g, (c) => String.fromCharCode(c.charCodeAt(0) - 0x60));
}

/** Japanese comparison normalization: NFKC, katakana -> hiragana, drop punctuation/whitespace. */
export function normalizeJa(text: string): string {
  return katakanaToHiragana(text.normalize('NFKC')).replace(/[\p{P}\p{S}\s]/gu, '');
}

export function levenshtein(a: string, b: string): number {
  const x = Array.from(a);
  const y = Array.from(b);
  let prev = Array.from({ length: y.length + 1 }, (_, i) => i);
  for (let i = 1; i <= x.length; i += 1) {
    const cur = [i];
    for (let j = 1; j <= y.length; j += 1) {
      const cost = x[i - 1] === y[j - 1] ? 0 : 1;
      cur.push(Math.min((prev[j] ?? 0) + 1, (cur[j - 1] ?? 0) + 1, (prev[j - 1] ?? 0) + cost));
    }
    prev = cur;
  }
  return prev[y.length] ?? 0;
}

/** 1 - edit distance / expected length, clamped to [0, 1]. */
export function charMatchRate(expected: string, actual: string): number {
  const len = Array.from(expected).length;
  if (len === 0) return actual.length === 0 ? 1 : 0;
  const rate = 1 - levenshtein(expected, actual) / len;
  return Math.max(0, Math.round(rate * 1000) / 1000);
}

export interface JaComparison {
  kind: 'exact' | 'reading' | 'mismatch';
  /** char match rate against the written form */
  textRate: number;
  /** char match rate against the reading */
  readingRate: number;
}

/** PoC-7: compare a transcript with the sentence and its reading (design-language-learning §4.3). */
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
