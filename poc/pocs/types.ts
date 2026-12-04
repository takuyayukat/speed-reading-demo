import type { Clock, LMStatic } from '../lib/ai';
import type { PocId } from '../lib/report';
import type { SpeechRecognitionCtor } from '../lib/speech';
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

export function splitList(value: string | undefined): string[] {
  return (value ?? '')
    .split(',')
    .map((s) => s.trim())
    .filter((s) => s.length > 0);
}
