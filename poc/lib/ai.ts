// PoC-only Prompt API harness (measures create time, reports skips in the result JSON).
// The reusable parts live in src/shared/ai.
import { raceSignal } from '../../src/shared/ai/abort';
import type { LMSession, LMStatic } from '../../src/shared/ai/lm';
import { createIfAvailable } from '../../src/shared/ai/session';
import { type Clock, round } from '../../src/shared/util';

/** Default per-call timeout for PoC generation (create + prompt). */
export const DEFAULT_PROMPT_TIMEOUT_MS = 180_000;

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
