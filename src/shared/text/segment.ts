// Script-aware segmentation (design.md §9 shared/text/segment). Phrase parsers (BudouX) are
// injected by the demo so src/shared/ stays free of npm runtime dependencies.
import { usesSpaces } from './script';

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

export function splitSentences(text: string, lang: string): string[] {
  const seg = new Intl.Segmenter(lang, { granularity: 'sentence' });
  return Array.from(seg.segment(text), (s) => s.segment.trim()).filter((s) => s.length > 0);
}

/** A phrase splitter such as a BudouX parser (`parse(text)` returns the phrases). */
export interface PhraseParser {
  parse(text: string): string[];
}

export interface SegmentOptions {
  /**
   * Phrase parser for a language, or null to use Intl.Segmenter. src/shared/ has no npm runtime
   * dependency, so a demo that wants BudouX passes it here (speed reading: src/core/segment.ts).
   */
  phraseParser?: (lang: string) => PhraseParser | null;
}

const PUNCT_ONLY = /^[\p{P}\p{S}]+$/u;

/** Intl.Segmenter words, with punctuation attached to the previous unit and spaces dropped. */
function segmenterUnits(text: string, lang: string): string[] {
  const out: string[] = [];
  for (const { segment } of new Intl.Segmenter(lang, { granularity: 'word' }).segment(text)) {
    if (segment.trim() === '') continue;
    const last = out.length - 1;
    if (last >= 0 && PUNCT_ONLY.test(segment)) out[last] += segment;
    else out.push(segment);
  }
  return out;
}

const words = (text: string): string[] => text.split(/\s+/u).filter((s) => s.length > 0);

/**
 * Smallest natural reading units: words (split on whitespace, punctuation kept) for
 * space-separated languages; for no-space languages, the phrases of `phraseParser` (e.g. BudouX
 * for ja) or Intl.Segmenter words (punctuation attached). Whitespace and line breaks always end
 * a unit and are never part of one.
 */
export function segmentPhrases(text: string, lang: string, opts: SegmentOptions = {}): string[] {
  if (usesSpaces(lang)) return words(text);
  const parser = opts.phraseParser?.(lang);
  if (parser) {
    return words(text).flatMap((piece) =>
      parser
        .parse(piece)
        .map((s) => s.trim())
        .filter((s) => s.length > 0),
    );
  }
  return segmenterUnits(text, lang);
}
