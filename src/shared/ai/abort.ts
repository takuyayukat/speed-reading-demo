// Timeouts and abort handling for built-in AI calls (design.md §2.2: a generation can run away,
// PoC 2026-12-08 saw one stuck for 180 s, so every call must be bounded).

/** Combines the user's abort signal with a per-call timeout (rejects with TimeoutError). */
export function withTimeout(signal: AbortSignal, ms: number): AbortSignal {
  return AbortSignal.any([signal, AbortSignal.timeout(ms)]);
}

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

/** true for the user's abort (AbortError), false for timeouts and other failures. */
export function isAbortError(e: unknown): boolean {
  return typeof e === 'object' && e !== null && (e as { name?: unknown }).name === 'AbortError';
}

/** true for a timeout raised by AbortSignal.timeout(). */
export function isTimeoutError(e: unknown): boolean {
  return typeof e === 'object' && e !== null && (e as { name?: unknown }).name === 'TimeoutError';
}
