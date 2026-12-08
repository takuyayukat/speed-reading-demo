// SpeechRecognition helpers (design.md §9 shared/speech/recognition). Own minimal types because
// lib.dom has no SpeechRecognition and the newer on-device API (processLocally / available /
// install) is not typed anywhere yet (design.md §5.2).
import { type Clock, defaultClock, type ErrorInfo, errorInfo, round } from '../util';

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
  /** Listening time after the recognizer has started (default 15 s). */
  timeoutMs?: number;
  /** Time allowed for start(): mic permission prompt, on-device model load (default 60 s). */
  startTimeoutMs?: number;
  track?: MediaStreamTrack;
  signal?: AbortSignal;
  /**
   * "Finished speaking" from the user: calls stop() (not abort()), so the recognizer still
   * delivers the result for what was said.
   */
  stopSignal?: AbortSignal;
  /** Called once when the recognizer starts listening (the listening timeout starts here). */
  onListening?: (timeoutMs: number) => void;
  /** After "finished speaking", how long to wait for the final result (default 5 s). */
  stopGraceMs?: number;
}

export interface RecognizeOutcome {
  lang: string;
  processLocally: boolean | 'unsupported';
  alternatives: RecAlternative[];
  error?: { error: string; message?: string } | ErrorInfo;
  /**
   * false, 'before-start' (never started: permission prompt / model load),
   * 'while-listening' (started but no final result: e.g. the user did not speak) or
   * 'after-stop' (the user pressed "finished" but no result arrived within stopGraceMs).
   */
  timedOut: false | 'before-start' | 'while-listening' | 'after-stop';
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
    let started = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const finish = (): void => {
      if (finished) return;
      finished = true;
      clearTimeout(timer);
      opts.signal?.removeEventListener('abort', onAbort);
      opts.stopSignal?.removeEventListener('abort', onStop);
      outcome.durationMs = round(now() - start);
      resolve(outcome);
    };
    const arm = (ms: number, kind: Exclude<RecognizeOutcome['timedOut'], false>): void => {
      clearTimeout(timer);
      timer = setTimeout(() => {
        outcome.timedOut = kind;
        rec.abort();
        finish();
      }, ms);
    };
    let stopRequested = false;
    /** stop() (keep the result) and wait a bounded time for the final result. */
    const stopListening = (): void => {
      if (finished) return;
      arm(opts.stopGraceMs ?? 5000, 'after-stop');
      try {
        rec.stop();
      } catch (e) {
        outcome.error = errorInfo(e);
        finish();
      }
    };
    // The listening timer only starts once the recognizer is running, so a slow permission
    // prompt or model load is reported separately from "the user did not speak".
    const onStarted = (): void => {
      if (started || finished) return;
      started = true;
      // "finished" was pressed before the recognizer started: stop as soon as it can
      if (stopRequested) {
        stopListening();
        return;
      }
      const listenMs = opts.timeoutMs ?? 15000;
      arm(listenMs, 'while-listening');
      opts.onListening?.(listenMs);
    };
    const onAbort = (): void => {
      outcome.error = { error: 'aborted', message: 'aborted by user' };
      rec.abort();
      finish();
    };
    const onStop = (): void => {
      if (stopRequested || finished) return;
      stopRequested = true;
      mark('user-stop');
      // before start, stop() may be ignored; it is sent once the recognizer has started
      if (started) stopListening();
    };
    if (opts.signal?.aborted) {
      // already aborted (e.g. "中断" right after "開始"): do not start the mic at all
      outcome.error = { error: 'aborted', message: 'aborted by user' };
      finish();
      return;
    }
    arm(opts.startTimeoutMs ?? 60000, 'before-start');
    opts.signal?.addEventListener('abort', onAbort);
    opts.stopSignal?.addEventListener('abort', onStop);
    if (opts.stopSignal?.aborted) onStop();
    rec.onstart = () => {
      mark('start');
      onStarted();
    };
    rec.onaudiostart = () => {
      mark('audiostart');
      onStarted();
    };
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
