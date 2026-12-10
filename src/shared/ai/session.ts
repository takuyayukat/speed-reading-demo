// Creating LanguageModel sessions, streaming, structured output with timeout + retry
// (design.md §9 shared/ai/session; timeouts and retries are required by the 2026-12-08 PoC results).
import { type Clock, defaultClock, type ErrorInfo, errorInfo, round } from '../util';
import { isAbortError, raceSignal, withTimeout } from './abort';
import type { Validation } from './json';
import { parseJson } from './json';
import { AVAILABILITY_CHECK_MS, boundedAvailability, type LMSession, type LMStatic } from './lm';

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
 * Creates a session only when the model is already downloaded, so generation never starts a
 * multi-GB download by itself (downloads happen only from the explicit "prepare" button).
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

/**
 * Explicit user action: download (if needed) and create a session, reporting progress 0..1.
 * Settles on its own when `signal` aborts, even if availability() / create() ignore it: create()
 * is never called after the abort, a session created late is destroyed, and progress stops.
 * availability() is bounded by `availabilityMs` (TimeoutError); the download itself is not.
 */
export async function prepareModel(
  lm: LMStatic,
  options: LanguageModelCreateCoreOptions,
  onProgress: (loaded: number) => void,
  signal: AbortSignal = new AbortController().signal,
  availabilityMs: number = AVAILABILITY_CHECK_MS,
): Promise<{ availabilityBefore: Availability; availabilityAfter: Availability }> {
  signal.throwIfAborted();
  const bounded = boundedAvailability(lm, signal, availabilityMs);
  const availabilityBefore = await bounded.availability(options);
  signal.throwIfAborted();
  const creating = lm.create({
    ...options,
    signal,
    monitor(m) {
      m.addEventListener('downloadprogress', (e) => {
        if (!signal.aborted) onProgress((e as ProgressEvent).loaded);
      });
    },
  });
  const session = await raceSignal(creating, signal, () => {
    // a create() that finishes after the abort must not leave a session behind
    creating.then(
      (s) => s.destroy(),
      () => undefined,
    );
  });
  session.destroy();
  signal.throwIfAborted();
  const availabilityAfter = await bounded.availability(options);
  return { availabilityBefore, availabilityAfter };
}

/** The model is not ready for this combination (needs download, or not supported). */
export class ModelNotReadyError extends Error {
  override readonly name = 'ModelNotReadyError';
  constructor(readonly availability: Availability) {
    super(`model not available: ${availability}`);
  }
}

/**
 * Creates a session (only if available), runs fn and always destroys the session. Both create()
 * and fn are bounded by `signal`: when it aborts (timeout or user), the session is destroyed to
 * stop generation and the call rejects with the signal's reason right away, even if prompt()
 * itself ignores the signal. Throws ModelNotReadyError when the model is not available.
 */
export async function withSession<T>(
  lm: LMStatic,
  options: LanguageModelCreateOptions,
  signal: AbortSignal,
  fn: (s: LMSession) => Promise<T>,
): Promise<T> {
  const creating = createIfAvailable(lm, { ...options, signal });
  const created = await raceSignal(creating, signal, () => {
    // a create() that finishes after the abort must not leave a session behind
    creating.then(
      (c) => c.session?.destroy(),
      () => undefined,
    );
  });
  if (!created.session) throw new ModelNotReadyError(created.availability);
  const s = created.session;
  let destroyed = false;
  const destroy = (): void => {
    if (destroyed) return;
    destroyed = true;
    s.destroy();
  };
  try {
    return await raceSignal(fn(s), signal, destroy);
  } finally {
    destroy();
  }
}

/**
 * Per-attempt timeout for one generation call. The PoC (2026-12-08) measured 8-35 s for passages
 * and 11-31 s for 5 questions, with one run-away of 180 s; the design asks for 60-90 s and the
 * final value is tuned on a real device in P1-b.
 */
export const DEFAULT_GENERATION_TIMEOUT_MS = 90_000;
/** Extra attempts after the first one (timeouts, invalid JSON, failed validation). */
export const DEFAULT_RETRIES = 1;

export interface AttemptFailure {
  attempt: number;
  error: ErrorInfo;
  /** validation messages when the output was JSON but did not pass `validate` */
  validation?: string[];
}

/** Every attempt failed (see `failures`). */
export class GenerationError extends Error {
  override readonly name = 'GenerationError';
  constructor(readonly failures: AttemptFailure[]) {
    super(
      `generation failed after ${failures.length} attempt(s): ${failures
        .map((f) => f.error.name)
        .join(', ')}`,
    );
  }
}

class InvalidOutputError extends Error {
  override readonly name = 'InvalidOutputError';
  constructor(readonly errors: string[]) {
    super(errors.join('; '));
  }
}

export interface GenerateJsonOptions<T> {
  /**
   * create() options: languages and the system prompt (initialPrompts). `signal` and `monitor`
   * are set by generateJson itself (per-attempt timeout; generation never downloads).
   */
  create: LanguageModelCreateOptions & { signal?: never; monitor?: never };
  prompt: LanguageModelPrompt;
  /** JSON Schema passed as responseConstraint. */
  schema: Record<string, unknown>;
  validate: (value: unknown) => Validation<T>;
  signal?: AbortSignal;
  timeoutMs?: number;
  retries?: number;
  /** called after each failed attempt that will be retried */
  onRetry?: (failure: AttemptFailure) => void;
}

/**
 * Structured output with validation, a per-attempt timeout and retries. Each attempt uses a new
 * session (no carried-over context). The user's abort and ModelNotReadyError are not retried.
 */
export async function generateJson<T>(lm: LMStatic, opts: GenerateJsonOptions<T>): Promise<T> {
  const userSignal = opts.signal ?? new AbortController().signal;
  const attempts = 1 + Math.max(0, opts.retries ?? DEFAULT_RETRIES);
  const failures: AttemptFailure[] = [];
  for (let attempt = 1; attempt <= attempts; attempt += 1) {
    userSignal.throwIfAborted();
    const signal = withTimeout(userSignal, opts.timeoutMs ?? DEFAULT_GENERATION_TIMEOUT_MS);
    try {
      return await withSession(lm, opts.create, signal, async (s) => {
        const text = await s.prompt(opts.prompt, { responseConstraint: opts.schema, signal });
        const parsed = parseJson(text);
        if (!parsed.ok) throw new InvalidOutputError(parsed.errors);
        const v = opts.validate(parsed.value);
        if (!v.ok || v.value === undefined) throw new InvalidOutputError(v.errors);
        return v.value;
      });
    } catch (e) {
      if (userSignal.aborted || isAbortError(e) || e instanceof ModelNotReadyError) throw e;
      const failure: AttemptFailure = { attempt, error: errorInfo(e) };
      if (e instanceof InvalidOutputError) failure.validation = e.errors;
      failures.push(failure);
      if (attempt < attempts) opts.onRetry?.(failure);
    }
  }
  throw new GenerationError(failures);
}
