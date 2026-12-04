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

/** Language options in the shape used by both availability() and create() (design.md §3.3). */
export function textLanguageOptions(
  inputs: string[],
  outputs: string[],
): LanguageModelCreateCoreOptions {
  return {
    expectedInputs: [{ type: 'text', languages: inputs }],
    expectedOutputs: [{ type: 'text', languages: outputs }],
  };
}

export interface StreamResult {
  text: string;
  firstChunkMs: number | null;
  totalMs: number;
  chunks: number;
}

/**
 * Consumes promptStreaming(). Chrome emits deltas; if a chunk starts with the accumulated text
 * (older cumulative behaviour) it is treated as a replacement.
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
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    if (firstChunkMs === null) firstChunkMs = round(now() - start);
    chunks += 1;
    text = text.length > 0 && value.startsWith(text) ? value : text + value;
    onChunk?.(text);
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
  const { initialPrompts: _ip, monitor: _m, signal: _s, ...core } = options;
  const availability = await lm.availability(core);
  if (availability !== 'available') return { session: null, availability };
  return { session: await lm.create(options), availability };
}

export const NOT_DOWNLOADED_REASON =
  'model not available yet (press the "AI を準備する" button first; PoCs never start a download)';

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
