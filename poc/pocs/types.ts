import type { LMStatic } from '../../src/shared/ai/lm';
import type { SpeechRecognitionCtor } from '../../src/shared/speech/recognition';
import type { Clock } from '../../src/shared/util';
import { DEFAULT_PROMPT_TIMEOUT_MS } from '../lib/ai';
import type { PocId } from '../lib/report';
import type { CancelRafFn, RafFn } from '../lib/stats';

export interface PocContext {
  /** Progress message shown under the PoC card. */
  log(message: string): void;
  /**
   * Stores the data collected so far. If the PoC later throws or is aborted, this partial data
   * is kept in the result instead of being lost.
   */
  partial(data: Record<string, unknown>): void;
  /**
   * Shows an instruction and waits for the user to press "start" (true) or "skip" (false).
   * Used before anything that needs the user's voice, sound or a download.
   */
  waitForUser(message: string, startLabel?: string): Promise<boolean>;
  /**
   * Shows the sentence to read aloud (large), with a "recording" indicator, the remaining time
   * and a "finished" button, while recording / recognition runs. Optional (tests, headless).
   */
  showReading?(cue: ReadingCueOptions): ReadingCue;
  signal: AbortSignal;
  now: Clock;
  /** LanguageModel global (undefined when the API is missing). */
  lm: LMStatic | undefined;
  /** SpeechRecognition constructor (undefined when missing). */
  recognition: { ctor: SpeechRecognitionCtor; name: string } | undefined;
  /** Languages of installed speechSynthesis voices (PoC-1 adds them to the probe candidates). */
  voiceLanguages?: () => Promise<string[]>;
  /** Values from the PoC's option inputs. */
  options: Record<string, string>;
  /** Called on every animation frame while PoC-2 measures frame timing (fake RSVP display). */
  onFrame?: (t: number) => void;
  /** requestAnimationFrame implementation (tests inject a fake; default: the browser's). */
  frames?: { raf: RafFn; cancel: CancelRafFn };
  /** Data shared between PoCs in one page session (e.g. PoC-2 passages reused by PoC-4). */
  shared: { passages: { lang: string; text: string }[] };
}

export interface ReadingCueOptions {
  /** The sentence the user reads aloud. */
  text: string;
  /** BCP 47 tag of the sentence (sets lang on the display). */
  lang: string;
  /** Short note such as "端末内認識" / "クラウド認識" / "1 回目". */
  note?: string;
}

export interface ReadingCue {
  /** Aborts when the user presses "終了" (finished speaking). */
  readonly stopSignal: AbortSignal;
  /** The recognizer started listening; starts the remaining-time countdown. */
  listening(timeoutMs: number): void;
  /** Hides the display. */
  close(): void;
}

/**
 * Keeps the sentence on screen while `fn` records / recognizes, and wires the display's
 * "finished" button and countdown into recognizeOnce() options.
 */
export async function withReadingCue<T>(
  ctx: Pick<PocContext, 'showReading'>,
  cue: ReadingCueOptions,
  fn: (hooks: { stopSignal?: AbortSignal; onListening: (timeoutMs: number) => void }) => Promise<T>,
): Promise<T> {
  const shown = ctx.showReading?.(cue);
  try {
    return await fn({
      stopSignal: shown?.stopSignal,
      onListening: (ms) => shown?.listening(ms),
    });
  } finally {
    shown?.close();
  }
}

export interface PocOption {
  key: string;
  label: string;
  defaultValue: string;
  help?: string;
}

export interface PocDefinition {
  id: PocId;
  title: string;
  summary: string;
  /** Steps shown on screen (mic / sound / download). */
  instructions?: string[];
  /** true if the PoC needs a mic, speakers, or user speech. */
  interactive?: boolean;
  options?: PocOption[];
  run(ctx: PocContext): Promise<Record<string, unknown>>;
}

/** Throws if the run was aborted. */
export function throwIfAborted(signal: AbortSignal): void {
  if (signal.aborted) throw new DOMException('aborted by user', 'AbortError');
}

/**
 * Per-call generation timeout from a "seconds" option: at least 10 s; the default (180 s) only
 * when the value is not a number ('0' or '-5' become 10 s, not the default).
 */
export function timeoutFromOption(
  value: string | undefined,
  defaultMs: number = DEFAULT_PROMPT_TIMEOUT_MS,
): number {
  const n = Number.parseInt(value ?? '', 10);
  const sec = Number.isNaN(n) ? defaultMs / 1000 : n;
  return Math.max(10, sec) * 1000;
}

export function splitList(value: string | undefined): string[] {
  return (value ?? '')
    .split(',')
    .map((s) => s.trim())
    .filter((s) => s.length > 0);
}
