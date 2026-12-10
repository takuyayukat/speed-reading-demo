// Dynamic detection of the languages the Prompt API supports (design.md §3.3). The PoC
// (2026-12-08) measured en / ja / es / de / fr, but nothing here hard-codes that list.
import { type Clock, defaultClock, type ErrorInfo, errorInfo, round } from '../util';
import { type LMStatic, textLanguageOptions } from './lm';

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

/** The subset of Storage used for the cache (localStorage in the app, a Map-backed stub in tests). */
export type KeyValueStore = Pick<Storage, 'getItem' | 'setItem'>;

interface LanguageCache {
  languages: string[];
  checkedAt: string;
}

/**
 * Previous detection result, shown at once while detection runs again in the background.
 * Returns null when missing or broken. The cache has no expiry: detection runs on every start.
 */
export function getCachedLanguages(store: KeyValueStore | undefined, key: string): string[] | null {
  try {
    const raw = store?.getItem(key);
    if (!raw) return null;
    const v = JSON.parse(raw) as Partial<LanguageCache>;
    if (!Array.isArray(v.languages) || !v.languages.every((l) => typeof l === 'string'))
      return null;
    return v.languages;
  } catch {
    return null;
  }
}

export interface DetectOptions {
  /** languages to try; default: CANDIDATE_LANGUAGES + navigator.languages */
  candidates?: readonly string[];
  store?: KeyValueStore;
  /** cache key with the app prefix, e.g. "sr:langs" */
  key?: string;
  now?: Clock;
  date?: () => Date;
  /** a superseded detection: rejects with the reason and leaves the cache alone */
  signal?: AbortSignal;
}

interface GlobalLike {
  navigator?: { languages?: readonly string[] };
  speechSynthesis?: { getVoices(): readonly { lang: string }[] };
}

/** Languages of the installed speech synthesis voices (may be empty until voices load). */
function voiceLanguages(g: GlobalLike): string[] {
  try {
    return (g.speechSynthesis?.getVoices() ?? []).map((v) => v.lang).filter((l) => l !== '');
  } catch {
    return [];
  }
}

/**
 * Default candidates (design.md §3.3): the fixed list, the user's browser languages and the
 * languages of the speech synthesis voices, as primary subtags.
 */
export function defaultCandidates(g: object = globalThis): string[] {
  const glob = g as GlobalLike;
  return buildCandidates(
    CANDIDATE_LANGUAGES,
    glob.navigator?.languages ?? [],
    voiceLanguages(glob),
  );
}

/**
 * Probes every candidate (in parallel) and saves the supported list to the cache.
 * Pass an LMStatic wrapped with boundedAvailability() so a hanging probe cannot block.
 * The cache is kept when every probe failed (a temporary error must not erase a good result).
 */
export async function detectSupportedLanguages(
  lm: LMStatic,
  opts: DetectOptions = {},
): Promise<string[]> {
  opts.signal?.throwIfAborted();
  const candidates = opts.candidates ?? defaultCandidates();
  const { probes } = await probeLanguages(lm, candidates, opts.now);
  opts.signal?.throwIfAborted();
  const languages = supportedFrom(probes);
  const answered = probes.some((p) => p.result !== undefined);
  if (opts.store && opts.key && answered) {
    const cache: LanguageCache = {
      languages,
      checkedAt: (opts.date?.() ?? new Date()).toISOString(),
    };
    try {
      opts.store.setItem(opts.key, JSON.stringify(cache));
    } catch {
      // storage full / blocked: the cache is only a convenience
    }
  }
  return languages;
}

/**
 * Checks a demo-specific combination (e.g. language learning: inputs [en, explain, learn] /
 * outputs [learn, explain]) with the same options create() will use. Errors count as unsupported.
 */
export async function isComboSupported(
  lm: LMStatic,
  inputs: readonly string[],
  outputs: readonly string[],
): Promise<boolean> {
  try {
    return (await lm.availability(textLanguageOptions(inputs, outputs))) !== 'unavailable';
  } catch {
    return false;
  }
}

/** Language name in the UI language (Intl.DisplayNames); falls back to the code itself. */
export function displayName(code: string, uiLang: string): string {
  try {
    return new Intl.DisplayNames([uiLang], { type: 'language' }).of(code) ?? code;
  } catch {
    return code;
  }
}
