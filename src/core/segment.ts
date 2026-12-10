// Reading units of the speed reading demo (design-speed-reading.md §4.2 / §7 core/segment).
// Japanese RSVP units are BudouX phrases (confirmed by PoC-4 on 2026-12-08). BudouX is a
// dependency of this demo only, so it lives here and is passed to the shared segmenter.
import { loadDefaultJapaneseParser } from 'budoux';
import { type PhraseParser, segmentPhrases } from '../shared/text/segment';

/**
 * Only the Japanese model (~9 KB gzip) is bundled. BudouX also has zh / th models (~60 KB gzip
 * together), but the Prompt API supports none of those languages yet (PoC 2026-12-08), so they
 * fall back to Intl.Segmenter. Add the loader here when a zh / th language becomes supported.
 */
const PARSER_LOADERS: Record<string, () => PhraseParser> = {
  Jpan: loadDefaultJapaneseParser,
};
const parsers = new Map<string, PhraseParser>();

/** BudouX parser for the language's script, loaded once; null when none is bundled. */
export function budouxParser(lang: string): PhraseParser | null {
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

/** Units shown one at a time: words, BudouX phrases (ja) or Intl.Segmenter words. */
export function readingUnits(text: string, lang: string): string[] {
  return segmentPhrases(text, lang, { phraseParser: budouxParser });
}
