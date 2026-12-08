// Script-aware segmentation (design.md §9 shared/text/segment). Japanese RSVP units are BudouX
// phrases (design-speed-reading.md §4.2, confirmed by PoC-4 on 2026-12-08).
import { loadDefaultJapaneseParser } from 'budoux';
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

type PhraseParser = { parse(text: string): string[] };

/**
 * Only the Japanese model (~9 KB gzip) is bundled. BudouX also has zh / th models (~60 KB gzip
 * together), but the Prompt API supports none of those languages yet (PoC 2026-12-08), so they
 * fall back to Intl.Segmenter. Add the loader here when a zh / th language becomes supported.
 */
const PARSER_LOADERS: Record<string, () => PhraseParser> = {
  Jpan: loadDefaultJapaneseParser,
};
const parsers = new Map<string, PhraseParser>();

function phraseParser(lang: string): PhraseParser | null {
  let script: string | undefined;
  try {
    script = new Intl.Locale(lang).maximize().script;
  } catch {
    return null;
  }
  const load = script ? PARSER_LOADERS[script] : undefined;
  if (!script || !load) return null;
  let p = parsers.get(script);
  if (!p) {
    p = load();
    parsers.set(script, p);
  }
  return p;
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

/**
 * Smallest natural reading units: words (split on whitespace, punctuation kept) for
 * space-separated languages, BudouX phrases for ja, Intl.Segmenter words (punctuation attached)
 * for other no-space languages.
 */
export function segmentPhrases(text: string, lang: string): string[] {
  if (usesSpaces(lang)) return text.split(/\s+/u).filter((s) => s.length > 0);
  const parser = phraseParser(lang);
  if (parser) return parser.parse(text).filter((s) => s.trim().length > 0);
  return segmenterUnits(text, lang);
}
