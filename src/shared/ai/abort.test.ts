import { describe, expect, it } from 'vitest';
import { isAbortError, isTimeoutError, raceSignal, withTimeout } from './abort';

const never = <T>() => new Promise<T>(() => {});

describe('withTimeout', () => {
  it('aborts with TimeoutError after the timeout, or with the user reason', async () => {
    const s = withTimeout(new AbortController().signal, 10);
    await new Promise((r) => setTimeout(r, 30));
    expect(s.aborted).toBe(true);
    expect((s.reason as Error).name).toBe('TimeoutError');
    expect(isTimeoutError(s.reason)).toBe(true);
    const ac = new AbortController();
    const u = withTimeout(ac.signal, 10000);
    ac.abort(new DOMException('stop', 'AbortError'));
    expect((u.reason as Error).name).toBe('AbortError');
    expect(isAbortError(u.reason)).toBe(true);
    expect(isAbortError(new Error('x'))).toBe(false);
  });
});

describe('raceSignal', () => {
  it('rejects with the signal reason and runs onAbort even if the work never settles', async () => {
    let cleaned = 0;
    const p = raceSignal(never<string>(), AbortSignal.timeout(10), () => {
      cleaned += 1;
    });
    await expect(p).rejects.toMatchObject({ name: 'TimeoutError' });
    expect(cleaned).toBe(1);
  });
  it('passes through the value or error when the work settles first', async () => {
    const s = new AbortController().signal;
    await expect(raceSignal(Promise.resolve(1), s)).resolves.toBe(1);
    await expect(raceSignal(Promise.reject(new TypeError('x')), s)).rejects.toThrow('x');
  });
  it('rejects immediately on an already aborted signal', async () => {
    const ac = new AbortController();
    ac.abort(new DOMException('stop', 'AbortError'));
    await expect(raceSignal(Promise.resolve(1), ac.signal)).rejects.toMatchObject({
      name: 'AbortError',
    });
  });
});
