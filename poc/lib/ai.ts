// Minimal Prompt API helpers for the PoC page. Will be replaced by src/shared/ai/session in P1-a.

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

export interface ErrorInfo {
  name: string;
  message: string;
}

export function errorInfo(e: unknown): ErrorInfo {
  if (e instanceof Error || (typeof e === 'object' && e !== null && 'name' in e)) {
    const err = e as { name?: unknown; message?: unknown };
    return { name: String(err.name ?? 'Error'), message: String(err.message ?? '') };
  }
  return { name: 'Unknown', message: String(e) };
}

export type Clock = () => number;
export const defaultClock: Clock = () => performance.now();

export const round = (n: number): number => Math.round(n);

/** Runs fn and measures elapsed ms; errors are captured instead of thrown. */
export async function timed<T>(
  fn: () => Promise<T>,
  now: Clock = defaultClock,
): Promise<{ ok: true; value: T; ms: number } | { ok: false; error: ErrorInfo; ms: number }> {
  const start = now();
  try {
    const value = await fn();
    return { ok: true, value, ms: round(now() - start) };
  } catch (e) {
    return { ok: false, error: errorInfo(e), ms: round(now() - start) };
  }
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

/** Combines the user's abort signal with a per-call timeout (rejects with TimeoutError). */
export function withTimeout(signal: AbortSignal, ms: number): AbortSignal {
  return AbortSignal.any([signal, AbortSignal.timeout(ms)]);
}

/** Default per-call timeout for generation (create + prompt). */
export const DEFAULT_PROMPT_TIMEOUT_MS = 180_000;

/**
 * Settles as soon as `signal` aborts, even when `work` ignores the signal (a prompt() that keeps
 * generating). `onAbort` runs once at that moment (e.g. session.destroy() to stop generation).
 * Rejects with the signal's reason (TimeoutError / AbortError).
 */
export function raceSignal<T>(
  work: Promise<T>,
  signal: AbortSignal,
  onAbort?: () => void,
): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const abort = (): void => {
      try {
        onAbort?.();
      } catch {
        // cleanup failures must not hide the timeout / abort itself
      }
      reject(signal.reason);
    };
    if (signal.aborted) {
      work.catch(() => undefined);
      abort();
      return;
    }
    signal.addEventListener('abort', abort, { once: true });
    work.then(
      (v) => {
        signal.removeEventListener('abort', abort);
        resolve(v);
      },
      (e) => {
        signal.removeEventListener('abort', abort);
        reject(e);
      },
    );
  });
}

/** availability() normally answers at once; this bounds a call that never returns. */
export const AVAILABILITY_CHECK_MS = 10_000;

/**
 * The same LanguageModel whose availability() rejects after `ms` (TimeoutError) or as soon as
 * `signal` aborts, so a hanging availability() cannot block a PoC or its "中断" button.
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

export interface StreamResult {
  text: string;
  firstChunkMs: number | null;
  totalMs: number;
  chunks: number;
}

/**
 * Consumes promptStreaming(). Chrome emits deltas, so chunks are always appended
 * (guessing "cumulative" chunks by prefix would drop text when a delta happens to start
 * with the text so far).
 */
export async function streamPrompt(
  session: LMSession,
  input: LanguageModelPrompt,
  options: LanguageModelPromptOptions,
  now: Clock = defaultClock,
  onChunk?: (text: string) => void,
): Promise<StreamResult> {
  const start = now();
  let firstChunkMs: number | null = null;
  let text = '';
  let chunks = 0;
  const reader = session.promptStreaming(input, options).getReader();
  const signal = options.signal;
  // also cancel the stream itself on abort (in addition to session.destroy()), so the read
  // loop and onChunk stop even if the stream does not error by itself
  const cancel = (): void => {
    reader.cancel(signal?.reason).catch(() => undefined);
  };
  signal?.addEventListener('abort', cancel, { once: true });
  if (signal?.aborted) cancel();
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      if (firstChunkMs === null) firstChunkMs = round(now() - start);
      chunks += 1;
      text += value;
      onChunk?.(text);
    }
    // a cancelled stream ends with done: report the abort instead of a truncated text
    signal?.throwIfAborted();
  } finally {
    signal?.removeEventListener('abort', cancel);
  }
  return { text, firstChunkMs, totalMs: round(now() - start), chunks };
}

/**
 * Creates a session only when the model is already downloaded, so a PoC never starts a
 * multi-GB download by itself (task: download only from the explicit "prepare" button).
 */
export async function createIfAvailable(
  lm: LMStatic,
  options: LanguageModelCreateOptions,
): Promise<
  { session: LMSession; availability: Availability } | { session: null; availability: Availability }
> {
  const { initialPrompts: _ip, monitor: _m, signal, ...core } = options;
  signal?.throwIfAborted();
  const availability = await lm.availability(core);
  if (availability !== 'available') return { session: null, availability };
  // aborted / timed out while availability() was pending: do not start loading a session
  signal?.throwIfAborted();
  return { session: await lm.create(options), availability };
}

export type SessionResult<T> =
  | { skipped: string; availability: Availability }
  | { value: T; createMs: number; contextWindow?: number; contextUsage?: number };

/**
 * Creates a session only if available (createIfAvailable), runs fn and destroys the session.
 * Both create() and fn are bounded by `signal`: when it aborts (timeout or user), the session is
 * destroyed to stop generation and the call rejects with the signal's reason right away, even if
 * prompt() itself does not react to the signal.
 */
export async function runInSession<T>(
  lm: LMStatic,
  options: LanguageModelCreateOptions,
  signal: AbortSignal,
  now: Clock,
  fn: (s: LMSession) => Promise<T>,
): Promise<SessionResult<T>> {
  const t = now();
  const creating = createIfAvailable(lm, { ...options, signal });
  const created = await raceSignal(creating, signal, () => {
    // a create() that finishes after the abort must not leave a session behind
    creating.then(
      (c) => c.session?.destroy(),
      () => undefined,
    );
  });
  if (!created.session) {
    return { skipped: skipReason(created.availability), availability: created.availability };
  }
  const createMs = round(now() - t);
  const s = created.session;
  let destroyed = false;
  const destroy = (): void => {
    if (destroyed) return;
    destroyed = true;
    s.destroy();
  };
  try {
    const value = await raceSignal(fn(s), signal, destroy);
    return { value, createMs, contextWindow: s.contextWindow, contextUsage: s.contextUsage };
  } finally {
    destroy();
  }
}

export const NOT_DOWNLOADED_REASON =
  'model not available yet (press the "AI を準備する" button first; PoCs never start a download)';

/** Skip reason matching the availability state (unavailable != "press the prepare button"). */
export function skipReason(availability: Availability | string): string {
  switch (availability) {
    case 'unavailable':
      return 'unavailable: this combination (device / language / input type) is not supported';
    case 'downloadable':
      return `downloadable: ${NOT_DOWNLOADED_REASON}`;
    case 'downloading':
      return 'downloading: the model download is in progress; wait and run again';
    default:
      return `not available (${availability})`;
  }
}

/** Explicit user action: download (if needed) and create a session, reporting progress 0..1. */
export async function prepareModel(
  lm: LMStatic,
  options: LanguageModelCreateCoreOptions,
  onProgress: (loaded: number) => void,
  signal?: AbortSignal,
): Promise<{ availabilityBefore: Availability; availabilityAfter: Availability }> {
  const availabilityBefore = await lm.availability(options);
  const session = await lm.create({
    ...options,
    signal,
    monitor(m) {
      m.addEventListener('downloadprogress', (e) => onProgress((e as ProgressEvent).loaded));
    },
  });
  session.destroy();
  const availabilityAfter = await lm.availability(options);
  return { availabilityBefore, availabilityAfter };
}
