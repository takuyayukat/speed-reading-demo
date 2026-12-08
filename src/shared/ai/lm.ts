// Access to the Prompt API (`LanguageModel`) through small structural types, so tests can inject
// mocks (design.md §9 shared/ai). Availability checks are bounded by a timeout.
import { errorInfo } from '../util';
import { raceSignal, withTimeout } from './abort';

/** Structural subset of a LanguageModel session (lets tests inject mocks). */
export interface LMSession {
  prompt(input: LanguageModelPrompt, options?: LanguageModelPromptOptions): Promise<string>;
  promptStreaming(
    input: LanguageModelPrompt,
    options?: LanguageModelPromptOptions,
  ): ReadableStream<string>;
  destroy(): void;
  readonly contextWindow?: number;
  readonly contextUsage?: number;
}

/** Structural subset of the LanguageModel class. */
export interface LMStatic {
  availability(options?: LanguageModelCreateCoreOptions): Promise<Availability>;
  create(options?: LanguageModelCreateOptions): Promise<LMSession>;
}

export function getLanguageModel(g: object = globalThis): LMStatic | undefined {
  const lm = (g as { LanguageModel?: LMStatic }).LanguageModel;
  return lm && typeof lm.availability === 'function' ? lm : undefined;
}

const unique = (xs: readonly string[]): string[] => [...new Set(xs)];

/**
 * Language options in the shape used by both availability() and create() (design.md §3.3).
 * Duplicates are removed (e.g. learn=en / explain=ja -> ['en', 'ja'], not ['en', 'ja', 'en']).
 */
export function textLanguageOptions(
  inputs: readonly string[],
  outputs: readonly string[],
): LanguageModelCreateCoreOptions {
  return {
    expectedInputs: [{ type: 'text', languages: unique(inputs) }],
    expectedOutputs: [{ type: 'text', languages: unique(outputs) }],
  };
}

/** Audio input options. The same object is used for availability() and create() (design.md §3.1). */
export const AUDIO_INPUT_OPTIONS: LanguageModelCreateCoreOptions = {
  expectedInputs: [{ type: 'audio' }, { type: 'text', languages: ['en'] }],
  expectedOutputs: [{ type: 'text', languages: ['en'] }],
};

/** availability() normally answers at once; this bounds a call that never returns. */
export const AVAILABILITY_CHECK_MS = 10_000;

/**
 * The same LanguageModel whose availability() rejects after `ms` (TimeoutError) or as soon as
 * `signal` aborts, so a hanging availability() cannot block the caller or its cancel button.
 */
export function boundedAvailability(
  lm: LMStatic,
  signal: AbortSignal,
  ms: number = AVAILABILITY_CHECK_MS,
): LMStatic {
  return {
    availability: (options) => raceSignal(lm.availability(options), withTimeout(signal, ms)),
    create: (options) => lm.create(options),
  };
}

/** Runs availability() but gives up after `ms` (returns "error: TimeoutError"); never throws. */
export async function availabilityWithin(
  lm: LMStatic,
  options: LanguageModelCreateCoreOptions,
  ms: number,
): Promise<string> {
  try {
    return await raceSignal(lm.availability(options), AbortSignal.timeout(ms));
  } catch (e) {
    return `error: ${errorInfo(e).name}`;
  }
}
