// Question checks specific to the speed reading demo (design-speed-reading.md §3.2 ③).
import { normalizeForMatch } from '../shared/text/normalize';
import { splitSentences } from '../shared/text/segment';
import { diceCoefficient } from '../shared/text/similarity';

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
