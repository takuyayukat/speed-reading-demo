// Small helpers shared by every module (errors, clocks, timing). No DOM or demo-specific logic.

export interface ErrorInfo {
  name: string;
  message: string;
}

/** Plain { name, message } of any thrown value (DOMException, Error, string ...). */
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
