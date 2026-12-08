// speechSynthesis helpers (design.md §9 shared/speech/synthesis).
import { type Clock, defaultClock, round } from '../util';

export interface VoiceInfo {
  name: string;
  lang: string;
  localService: boolean;
  default: boolean;
}

/** Waits for voiceschanged (voices load asynchronously) with a timeout. */
export async function loadVoices(
  synth: SpeechSynthesis,
  timeoutMs = 3000,
): Promise<SpeechSynthesisVoice[]> {
  const first = synth.getVoices();
  if (first.length > 0) return first;
  await new Promise<void>((resolve) => {
    const t = setTimeout(resolve, timeoutMs);
    synth.addEventListener(
      'voiceschanged',
      () => {
        clearTimeout(t);
        resolve();
      },
      { once: true },
    );
  });
  return synth.getVoices();
}

export interface VoiceGroup {
  lang: string;
  total: number;
  local: number;
  locales: string[];
}

/** Groups voices by primary language (en-US / en-GB -> en). */
export function groupVoices(voices: readonly VoiceInfo[]): VoiceGroup[] {
  const groups = new Map<string, VoiceGroup>();
  for (const v of voices) {
    let lang: string;
    try {
      lang = new Intl.Locale(v.lang.replace('_', '-')).language;
    } catch {
      lang = v.lang || '?';
    }
    const g = groups.get(lang) ?? { lang, total: 0, local: 0, locales: [] };
    g.total += 1;
    if (v.localService) g.local += 1;
    if (!g.locales.includes(v.lang)) g.locales.push(v.lang);
    groups.set(lang, g);
  }
  return [...groups.values()].sort((a, b) => a.lang.localeCompare(b.lang));
}

export interface SpeakOutcome {
  lang: string;
  voice: string | null;
  ok: boolean;
  error?: string;
  ms: number;
}

/**
 * Speaks one utterance with a voice of exactly `lang` (or the first voice of the same primary
 * language). Without such a voice nothing is spoken (the default voice would mangle the text).
 * Resolves on end / error / timeout / abort; abort cancels speech immediately.
 */
export function speakOnce(
  synth: SpeechSynthesis,
  text: string,
  lang: string,
  opts: { now?: Clock; timeoutMs?: number; signal?: AbortSignal } = {},
): Promise<SpeakOutcome> {
  const now = opts.now ?? defaultClock;
  const start = now();
  const voices = synth.getVoices();
  const norm = (l: string): string => l.replace('_', '-');
  const primary = lang.split('-')[0];
  const voice =
    voices.find((v) => norm(v.lang) === lang) ??
    voices.find((v) => norm(v.lang).split('-')[0] === primary) ??
    null;
  if (!voice) return Promise.resolve({ lang, voice: null, ok: false, error: 'no voice', ms: 0 });
  return new Promise((resolve) => {
    const u = new SpeechSynthesisUtterance(text);
    u.lang = norm(voice.lang);
    u.voice = voice;
    let settled = false;
    const done = (ok: boolean, error?: string): void => {
      if (settled) return;
      settled = true;
      clearTimeout(t);
      opts.signal?.removeEventListener('abort', onAbort);
      resolve({ lang, voice: voice.name, ok, error, ms: round(now() - start) });
    };
    const onAbort = (): void => {
      synth.cancel();
      done(false, 'aborted');
    };
    const t = setTimeout(() => {
      synth.cancel();
      done(false, 'timeout');
    }, opts.timeoutMs ?? 15000);
    opts.signal?.addEventListener('abort', onAbort);
    u.onend = () => done(true);
    u.onerror = (e) => done(false, e.error);
    synth.speak(u);
  });
}
