// Reading units of the speed reading demo (design-speed-reading.md §4.1 / §4.2 / §7 core/segment).
// Japanese RSVP units are BudouX phrases (confirmed by PoC-4 on 2026-12-08). BudouX is a
// dependency of this demo only, so it lives here and is passed to the shared segmenter.
import { jaModel, Parser } from 'budoux';
import { usesSpaces } from '../shared/text/script';
import { type PhraseParser, segmentPhrases, splitSentences } from '../shared/text/segment';

/**
 * Only the Japanese model (~9 KB gzip) is bundled. BudouX also has zh / th models (~60 KB gzip
 * together), but the Prompt API supports none of those languages yet (PoC 2026-12-08), so they
 * fall back to Intl.Segmenter. Add the loader here when a zh / th language becomes supported.
 */
const PARSER_LOADERS: Record<string, () => PhraseParser> = {
  // the plain Parser: loadDefaultJapaneseParser() returns the HTML-processing one, whose HTML
  // parsing (DOMParser.parseFromString) the demo never uses
  Jpan: () => new Parser(jaModel),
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

/**
 * What one display unit holds (§4.1). "N words" means N words / phrases (no-space languages:
 * BudouX phrases or Intl.Segmenter words); "N chars" means at least N characters, extended to
 * the next word / phrase boundary. "line" needs the rendered layout: the words are laid out and
 * joined per rendered line with toLineUnits.
 */
export type UnitSpec =
  | { kind: 'words'; n: number }
  | { kind: 'chars'; n: number }
  | { kind: 'line' };

export interface DisplayUnit {
  text: string;
  /** Multiplier of the display time (PAUSE). */
  pauseFactor: number;
  paragraphIndex: number;
  /** Sentence index across the whole passage (not per paragraph); "back" jumps by it. */
  sentenceIndex: number;
  /** Words (space-separated languages: whitespace words with a letter or digit; others: Intl.Segmenter word-like segments). */
  wordCount: number;
  /** Graphemes without punctuation, symbols and spaces. */
  charCount: number;
  /** Set for "line" units (toLineUnits). */
  lineIndex?: number;
}

/** Line starts sorted, without duplicates or indices out of [1, count); 0 first. [] if count 0. */
export function validLineStarts(starts: readonly number[], count: number): number[] {
  if (count <= 0) return [];
  const inner = starts.filter((s) => Number.isInteger(s) && s > 0 && s < count);
  return [...new Set([0, ...inner])].sort((a, b) => a - b);
}

/**
 * "1 line" units (§4.1 / §4.3): the 1-word units `words` joined per rendered line. `starts` are
 * the index of the first word of each line (from the layout, ui/placement/lines); invalid or
 * duplicate starts are ignored and the first line always starts at 0. A line takes the pause of
 * its last word and the sentence / paragraph of its first word ("back" goes by them).
 */
export function toLineUnits(
  words: readonly DisplayUnit[],
  starts: readonly number[],
  lang: string,
): DisplayUnit[] {
  const sep = usesSpaces(safeLang(lang)) ? ' ' : '';
  const valid = validLineStarts(starts, words.length);
  return valid.map((start, lineIndex) => {
    const part = words.slice(start, valid[lineIndex + 1] ?? words.length);
    const first = part[0] as DisplayUnit;
    const last = part.at(-1) as DisplayUnit;
    return {
      text: part.map((w) => w.text).join(sep),
      pauseFactor: last.pauseFactor,
      paragraphIndex: first.paragraphIndex,
      sentenceIndex: first.sentenceIndex,
      wordCount: part.reduce((s, w) => s + w.wordCount, 0),
      charCount: part.reduce((s, w) => s + w.charCount, 0),
      lineIndex,
    };
  });
}

/** Pause multipliers (§4.2). The punctuation factors do not stack; the long-word one multiplies. */
export const PAUSE = { comma: 1.5, sentence: 2.0, paragraph: 2.5, longWord: 1.3 } as const;
/** A word of a space-separated language longer than this (letters) is a long word. */
export const LONG_WORD_LETTERS = 8;
/** A word / phrase of a no-space language longer than this (graphemes) is split (§4.2). */
export const MAX_UNIT_GRAPHEMES = 12;

const COMMA_END = /[,、，;；:：][\p{Pe}\p{Pf}"'’”]*$/u;
const NOT_COUNTED = /^[\p{P}\p{S}\s]+$/u;
const LETTER = /[\p{L}\p{N}\p{M}]/u;

/** A tag Intl accepts: the canonical form of `lang`, or "und" (generic rules) if malformed. */
function safeLang(lang: string): string {
  try {
    return Intl.getCanonicalLocales(lang)[0] ?? 'und';
  } catch {
    return 'und';
  }
}

const GRAPHEMES = new Intl.Segmenter('und', { granularity: 'grapheme' });
const graphemesOf = (text: string): string[] =>
  Array.from(GRAPHEMES.segment(text), (s) => s.segment);

const charCountOf = (text: string): number =>
  graphemesOf(text).filter((g) => !NOT_COUNTED.test(g)).length;

const letterCountOf = (word: string): number =>
  graphemesOf(word).filter((g) => LETTER.test(g)).length;

/** Splits text into ceil(len / max) graphemes chunks of nearly equal size. */
function splitLong(text: string, max: number): string[] {
  const g = graphemesOf(text);
  if (g.length <= max) return [text];
  const parts = Math.ceil(g.length / max);
  const base = Math.floor(g.length / parts);
  const extra = g.length % parts;
  const out: string[] = [];
  let pos = 0;
  for (let i = 0; i < parts; i += 1) {
    const size = base + (i < extra ? 1 : 0);
    out.push(g.slice(pos, pos + size).join(''));
    pos += size;
  }
  return out;
}

function wordCountOf(atoms: readonly string[], lang: string, spaces: boolean): number {
  if (spaces) return atoms.filter((a) => LETTER.test(a)).length;
  let count = 0;
  const seg = new Intl.Segmenter(lang, { granularity: 'word' });
  for (const s of seg.segment(atoms.join(''))) if (s.isWordLike) count += 1;
  return count;
}

/** Groups a sentence's atoms (words / phrases) into units of N atoms or >= N characters. */
function group(atoms: readonly string[], spec: Exclude<UnitSpec, { kind: 'line' }>): string[][] {
  const groups: string[][] = [];
  let current: string[] = [];
  let chars = 0;
  for (const atom of atoms) {
    current.push(atom);
    chars += charCountOf(atom);
    const full = spec.kind === 'words' ? current.length >= spec.n : chars >= spec.n;
    if (full) {
      groups.push(current);
      current = [];
      chars = 0;
    }
  }
  if (current.length > 0) groups.push(current);
  return groups;
}

function paragraphsOf(input: string | readonly string[]): string[] {
  const list = typeof input === 'string' ? input.replace(/\r\n?/gu, '\n').split(/\n\s*\n/u) : input;
  return list.map((p) => p.trim()).filter((p) => p.length > 0);
}

const round2 = (n: number): number => Math.round(n * 100) / 100;

/**
 * Passage (text with blank-line separated paragraphs, or the paragraphs) → display units (§4.1).
 * Units never cross a sentence; each sentence is split into words / phrases (readingUnits; for
 * no-space languages a phrase over MAX_UNIT_GRAPHEMES is split into even grapheme chunks),
 * which are then grouped by `unit`. Unknown or malformed language codes use generic rules.
 */
export function toDisplayUnits(
  input: string | readonly string[],
  lang: string,
  unit: UnitSpec,
): DisplayUnit[] {
  if (unit.kind === 'line') {
    throw new Error('The "line" unit needs the rendered layout (use toLineUnits)');
  }
  if (!Number.isInteger(unit.n) || unit.n < 1) {
    throw new RangeError(`N must be a positive integer: ${unit.n}`);
  }
  const tag = safeLang(lang);
  const spaces = usesSpaces(tag);
  const out: DisplayUnit[] = [];
  let sentenceIndex = 0;
  paragraphsOf(input).forEach((paragraph, paragraphIndex) => {
    const sentences = splitSentences(paragraph, tag);
    sentences.forEach((sentence, si) => {
      const words = readingUnits(sentence, tag);
      const atoms = spaces ? words : words.flatMap((w) => splitLong(w, MAX_UNIT_GRAPHEMES));
      const groups = group(atoms, unit);
      groups.forEach((g, gi) => {
        const text = g.join(spaces ? ' ' : '');
        let pause = 1;
        if (gi === groups.length - 1) {
          pause = si === sentences.length - 1 ? PAUSE.paragraph : PAUSE.sentence;
        } else if (COMMA_END.test(text)) {
          pause = PAUSE.comma;
        }
        if (spaces && g.some((w) => letterCountOf(w) > LONG_WORD_LETTERS)) pause *= PAUSE.longWord;
        out.push({
          text,
          pauseFactor: round2(pause),
          paragraphIndex,
          sentenceIndex,
          wordCount: wordCountOf(g, tag, spaces),
          charCount: charCountOf(text),
        });
      });
      sentenceIndex += 1;
    });
  });
  return out;
}
