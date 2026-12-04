import {
  type Clock,
  defaultClock,
  type ErrorInfo,
  errorInfo,
  type LMStatic,
  round,
  textLanguageOptions,
} from './ai';

/** Candidate languages to probe (design.md §3.3). Candidates are "things to try", not a support list. */
export const CANDIDATE_LANGUAGES = [
  'en',
  'ja',
  'es',
  'de',
  'fr',
  'zh',
  'ko',
  'pt',
  'it',
  'ru',
  'ar',
  'hi',
  'id',
  'vi',
  'th',
  'tr',
  'nl',
  'pl',
  'sv',
  'uk',
];

/** Normalizes tags to primary language subtags and de-duplicates (en-US and en -> en). */
export function toPrimaryLanguages(tags: readonly string[]): string[] {
  const out: string[] = [];
  for (const tag of tags) {
    try {
      const lang = new Intl.Locale(tag).language;
      if (!out.includes(lang)) out.push(lang);
    } catch {
      // invalid tag: skip
    }
  }
  return out;
}

export function buildCandidates(...sources: readonly (readonly string[])[]): string[] {
  return toPrimaryLanguages(sources.flat());
}

export interface LanguageProbe {
  lang: string;
  result?: Availability;
  error?: ErrorInfo;
  ms: number;
}

/**
 * Probes each language in parallel with the same option shape create() will use:
 * inputs ['en', L] (system prompt is always English), outputs [L].
 */
export async function probeLanguages(
  lm: LMStatic,
  langs: readonly string[],
  now: Clock = defaultClock,
): Promise<{ totalMs: number; probes: LanguageProbe[] }> {
  const start = now();
  const settled = await Promise.allSettled(
    langs.map(async (lang) => {
      const t = now();
      const inputs = lang === 'en' ? ['en'] : ['en', lang];
      const result = await lm.availability(textLanguageOptions(inputs, [lang]));
      return { lang, result, ms: round(now() - t) };
    }),
  );
  const probes = settled.map((s, i): LanguageProbe => {
    if (s.status === 'fulfilled') return s.value;
    return { lang: langs[i] ?? '?', error: errorInfo(s.reason), ms: 0 };
  });
  return { totalMs: round(now() - start), probes };
}

/** Languages considered usable (anything except 'unavailable' / errors). */
export function supportedFrom(probes: readonly LanguageProbe[]): string[] {
  return probes
    .filter((p) => p.result !== undefined && p.result !== 'unavailable')
    .map((p) => p.lang);
}
