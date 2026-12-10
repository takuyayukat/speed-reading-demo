// Where each question's evidence is in the passage, for highlighting on the result screen
// (design-speed-reading.md §5). DOM-free.
import { normalizeForMatch } from '../shared/text/normalize';
import { splitSentences } from '../shared/text/segment';
import { diceCoefficient } from '../shared/text/similarity';

export interface EvidenceLocation {
  paragraph: number;
  /** UTF-16 offsets in the paragraph */
  start: number;
  end: number;
}

/** A sentence this similar to the evidence is highlighted when there is no exact quote. */
export const LOCATE_THRESHOLD = 0.6;

/**
 * The evidence as quoted in the passage, or else the most similar sentence (Dice >= threshold).
 * The checks (core/verify) already accepted the evidence, so a close sentence normally exists.
 */
export function locateEvidence(
  paragraphs: readonly string[],
  evidence: string,
  lang: string,
  threshold = LOCATE_THRESHOLD,
): EvidenceLocation | null {
  const quote = evidence.trim();
  if (quote.length === 0) return null;
  for (const [i, p] of paragraphs.entries()) {
    const at = p.indexOf(quote);
    if (at >= 0) return { paragraph: i, start: at, end: at + quote.length };
  }
  const ev = normalizeForMatch(quote);
  let best: EvidenceLocation | null = null;
  let bestScore = threshold;
  for (const [i, p] of paragraphs.entries()) {
    let from = 0;
    for (const sentence of splitSentences(p, lang)) {
      const at = p.indexOf(sentence, from);
      if (at < 0) continue;
      from = at + sentence.length;
      const score = diceCoefficient(ev, normalizeForMatch(sentence));
      if (score >= bestScore) {
        bestScore = score;
        best = { paragraph: i, start: at, end: at + sentence.length };
      }
    }
  }
  return best;
}

export interface Segment {
  text: string;
  /** indexes of the questions whose evidence covers this text */
  marks: number[];
  /** questions whose evidence ends here: the "Q1" label is shown once, after the evidence */
  labels: number[];
}

/** Each paragraph cut into plain and highlighted parts (evidence[i] belongs to question i). */
export function highlightSegments(
  paragraphs: readonly string[],
  evidence: readonly string[],
  lang: string,
): Segment[][] {
  const ranges = evidence
    .map((e, q) => ({ q, loc: locateEvidence(paragraphs, e, lang) }))
    .filter((r): r is { q: number; loc: EvidenceLocation } => r.loc !== null);
  return paragraphs.map((text, p) => {
    const mine = ranges.filter((r) => r.loc.paragraph === p);
    const cuts = new Set([0, text.length]);
    for (const r of mine) {
      cuts.add(r.loc.start);
      cuts.add(r.loc.end);
    }
    const points = [...cuts].sort((a, b) => a - b);
    const out: Segment[] = [];
    for (let k = 0; k < points.length - 1; k += 1) {
      const a = points[k] ?? 0;
      const b = points[k + 1] ?? 0;
      if (b <= a) continue;
      const covering = mine.filter((r) => r.loc.start <= a && r.loc.end >= b);
      const byQuestion = (x: number, y: number) => x - y;
      out.push({
        text: text.slice(a, b),
        marks: covering.map((r) => r.q).sort(byQuestion),
        labels: covering
          .filter((r) => r.loc.end === b)
          .map((r) => r.q)
          .sort(byQuestion),
      });
    }
    return out;
  });
}
