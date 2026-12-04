// PoC-4: Japanese segmentation granularity (BudouX vs Intl.Segmenter) for RSVP units.
import { loadDefaultJapaneseParser } from 'budoux';
import { summarize } from '../lib/stats';
import type { PocContext, PocDefinition } from './types';

export const SAMPLE_JA = [
  '私たちの町には、百年以上続く小さなパン屋があります。毎朝五時になると、店主の田中さんは静かに窯に火を入れます。',
  '二〇二三年の春、研究チームは深海に住む新しい種類のクラゲを発見したと発表した。その体は青く光り、暗い海の中でもはっきりと見えるという。',
  '電車が遅れたので、会議には十分ほど遅刻してしまったが、上司は特に気にしていない様子だった。',
];

export const LONG_UNIT_CHARS = 12;

const graphemeLength = (s: string): number =>
  Array.from(new Intl.Segmenter('ja', { granularity: 'grapheme' }).segment(s)).length;

const PUNCT_ONLY = /^[\p{P}\p{S}\s]+$/u;

/** Unit statistics. `singleChar` does not count punctuation-only units. */
export function segmentStats(units: string[]): Record<string, unknown> {
  const lengths = units.map(graphemeLength);
  return {
    count: units.length,
    length: summarize(lengths),
    overLimit: lengths.filter((l) => l > LONG_UNIT_CHARS).length,
    singleChar: units.filter((u, i) => lengths[i] === 1 && !PUNCT_ONLY.test(u)).length,
    punctuationOnly: units.filter((u) => PUNCT_ONLY.test(u)).length,
  };
}

/** Appends punctuation-only units to the previous unit (as BudouX does). */
export function attachPunctuation(units: string[]): string[] {
  const out: string[] = [];
  for (const u of units) {
    if (PUNCT_ONLY.test(u) && out.length > 0) out[out.length - 1] += u;
    else out.push(u);
  }
  return out;
}

export function segmentJapanese(text: string): Record<string, unknown> {
  const parser = loadDefaultJapaneseParser();
  const budoux = parser.parse(text).filter((s) => s.trim().length > 0);
  const intl = Array.from(new Intl.Segmenter('ja', { granularity: 'word' }).segment(text));
  const words = intl.map((s) => s.segment).filter((s) => s.trim().length > 0);
  const wordLike = intl.filter((s) => s.isWordLike).map((s) => s.segment);
  const attached = attachPunctuation(words);
  return {
    text,
    budoux: { ...segmentStats(budoux), segments: budoux.join(' | ') },
    // raw Intl output (punctuation counted as its own unit)
    intlWord: { ...segmentStats(words), segments: words.join(' | ') },
    // fair comparisons with BudouX: word-like only / punctuation attached to the previous unit
    intlWordLike: { ...segmentStats(wordLike), segments: wordLike.join(' | ') },
    intlWordAttached: { ...segmentStats(attached), segments: attached.join(' | ') },
  };
}

export async function runPoc4(ctx: PocContext): Promise<Record<string, unknown>> {
  const custom = (ctx.options.text ?? '').trim();
  const generated = ctx.shared.passages.filter((p) => p.lang === 'ja').map((p) => p.text);
  const texts = [...SAMPLE_JA, ...(custom ? [custom] : []), ...generated];
  ctx.log(`${texts.length} 件の文章を分割中…`);
  const start = ctx.now();
  const results = texts.map(segmentJapanese);
  return {
    sources: { samples: SAMPLE_JA.length, custom: custom ? 1 : 0, fromPoc2: generated.length },
    longUnitThresholdChars: LONG_UNIT_CHARS,
    ms: Math.round(ctx.now() - start),
    results,
    reviewNote:
      'Check the "segments" strings by eye: is each BudouX phrase a comfortable unit for one RSVP flash?',
  };
}

export const poc4: PocDefinition = {
  id: 'poc4',
  title: 'PoC-4 日本語の分割（BudouX / Intl.Segmenter）',
  summary:
    '日本語の文章を BudouX の文節と Intl.Segmenter の単語に分割し、単位の長さの分布と分割結果を記録します。PoC-2 を先に実行すると、生成された日本語の文章も対象になります。',
  options: [{ key: 'text', label: '追加で試す日本語の文章（任意）', defaultValue: '' }],
  run: runPoc4,
};
