// Web Speech API helpers for the PoC page. Own minimal types because lib.dom has no
// SpeechRecognition and the newer on-device API (processLocally / available / install) is not typed
// anywhere yet (design.md §5.2). Will move to src/shared/speech + types.d.ts in P1-a.
import { type Clock, defaultClock, type ErrorInfo, errorInfo, round } from './ai';

export interface RecAlternative {
  transcript: string;
  confidence: number;
}

interface RecResultList {
  length: number;
  [index: number]: { isFinal: boolean; length: number; [index: number]: RecAlternative };
}

export interface SpeechRecognitionLike extends EventTarget {
  lang: string;
  continuous: boolean;
  interimResults: boolean;
  maxAlternatives: number;
  processLocally?: boolean;
  start(track?: MediaStreamTrack): void;
  stop(): void;
  abort(): void;
  onresult: ((ev: { results: RecResultList; resultIndex: number }) => void) | null;
  onerror: ((ev: { error: string; message?: string }) => void) | null;
  onend: (() => void) | null;
  onstart: (() => void) | null;
  onaudiostart: (() => void) | null;
  onspeechstart: (() => void) | null;
}

export type AvailabilityOptions = { langs: string[]; processLocally: boolean };

export interface SpeechRecognitionCtor {
  new (): SpeechRecognitionLike;
  available?: (options: AvailabilityOptions) => Promise<string>;
  install?: (options: AvailabilityOptions) => Promise<boolean>;
}

export function getRecognitionCtor(
  g: object = globalThis,
): { ctor: SpeechRecognitionCtor; name: string } | null {
  const w = g as {
    SpeechRecognition?: SpeechRecognitionCtor;
    webkitSpeechRecognition?: SpeechRecognitionCtor;
  };
  if (w.SpeechRecognition) return { ctor: w.SpeechRecognition, name: 'SpeechRecognition' };
  if (w.webkitSpeechRecognition)
    return { ctor: w.webkitSpeechRecognition, name: 'webkitSpeechRecognition' };
  return null;
}

export interface RecognizeOptions {
  lang: string;
  processLocally?: boolean;
  maxAlternatives?: number;
  timeoutMs?: number;
  track?: MediaStreamTrack;
  signal?: AbortSignal;
}

export interface RecognizeOutcome {
  lang: string;
  processLocally: boolean | 'unsupported';
  alternatives: RecAlternative[];
  error?: { error: string; message?: string } | ErrorInfo;
  timedOut: boolean;
  events: { type: string; ms: number }[];
  durationMs: number;
}

/** Records a single utterance. Resolves on end/error/timeout; never rejects. */
export function recognizeOnce(
  ctor: SpeechRecognitionCtor,
  opts: RecognizeOptions,
  now: Clock = defaultClock,
): Promise<RecognizeOutcome> {
  const start = now();
  const rec = new ctor();
  const events: RecognizeOutcome['events'] = [];
  const mark = (type: string): void => {
    events.push({ type, ms: round(now() - start) });
  };
  const outcome: RecognizeOutcome = {
    lang: opts.lang,
    processLocally: 'processLocally' in rec ? Boolean(opts.processLocally) : 'unsupported',
    alternatives: [],
    timedOut: false,
    events,
    durationMs: 0,
  };
  rec.lang = opts.lang;
  rec.continuous = false;
  rec.interimResults = false;
  rec.maxAlternatives = opts.maxAlternatives ?? 3;
  if ('processLocally' in rec) rec.processLocally = Boolean(opts.processLocally);

  return new Promise((resolve) => {
    let finished = false;
    const finish = (): void => {
      if (finished) return;
      finished = true;
      clearTimeout(timer);
      opts.signal?.removeEventListener('abort', onAbort);
      outcome.durationMs = round(now() - start);
      resolve(outcome);
    };
    const onAbort = (): void => {
      outcome.error = { error: 'aborted', message: 'aborted by user' };
      rec.abort();
      finish();
    };
    const timer = setTimeout(() => {
      outcome.timedOut = true;
      rec.abort();
      finish();
    }, opts.timeoutMs ?? 15000);
    opts.signal?.addEventListener('abort', onAbort);
    rec.onstart = () => mark('start');
    rec.onaudiostart = () => mark('audiostart');
    rec.onspeechstart = () => mark('speechstart');
    rec.onresult = (ev) => {
      mark('result');
      const result = ev.results[ev.resultIndex];
      if (!result) return;
      for (let i = 0; i < result.length; i += 1) {
        const alt = result[i];
        if (alt)
          outcome.alternatives.push({ transcript: alt.transcript, confidence: alt.confidence });
      }
    };
    rec.onerror = (ev) => {
      mark('error');
      outcome.error = { error: ev.error, message: ev.message };
    };
    rec.onend = () => {
      mark('end');
      finish();
    };
    try {
      if (opts.track) rec.start(opts.track);
      else rec.start();
    } catch (e) {
      outcome.error = errorInfo(e);
      finish();
    }
  });
}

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

/** Speaks one utterance; resolves when it ends or fails. */
export function speakOnce(
  synth: SpeechSynthesis,
  text: string,
  lang: string,
  now: Clock = defaultClock,
  timeoutMs = 15000,
): Promise<{ lang: string; voice: string | null; ok: boolean; error?: string; ms: number }> {
  const start = now();
  return new Promise((resolve) => {
    const u = new SpeechSynthesisUtterance(text);
    u.lang = lang;
    const voice = synth.getVoices().find((v) => v.lang.replace('_', '-') === lang) ?? null;
    if (voice) u.voice = voice;
    const done = (ok: boolean, error?: string): void => {
      clearTimeout(t);
      resolve({ lang, voice: voice?.name ?? null, ok, error, ms: round(now() - start) });
    };
    const t = setTimeout(() => {
      synth.cancel();
      done(false, 'timeout');
    }, timeoutMs);
    u.onend = () => done(true);
    u.onerror = (e) => done(false, e.error);
    synth.speak(u);
  });
}
