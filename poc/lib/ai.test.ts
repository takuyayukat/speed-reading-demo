import { describe, expect, it } from 'vitest';
import { streamPrompt } from '../../src/shared/ai/session';
import { createMockLM, steppingClock } from '../../src/shared/testing/mock-lm';
import { runInSession, skipReason } from './ai';

const never = <T>() => new Promise<T>(() => {});

describe('skipReason', () => {
  it('gives a reason per availability state', () => {
    expect(skipReason('unavailable')).toMatch(/not supported/);
    expect(skipReason('downloadable')).toMatch(/AI を準備する/);
    expect(skipReason('downloading')).toMatch(/in progress/);
  });
});

describe('runInSession', () => {
  it('settles on timeout and destroys the session when prompt() ignores its signal', async () => {
    const lm = createMockLM({ respond: () => never<string>(), ignoreSignal: true });
    const signal = AbortSignal.timeout(20);
    const started = Date.now();
    await expect(
      runInSession(lm, {}, signal, steppingClock(1), (s) => s.prompt('x', { signal })),
    ).rejects.toMatchObject({ name: 'TimeoutError' });
    expect(Date.now() - started).toBeLessThan(1000);
    expect(lm.calls.destroy).toBe(1);
  });
  it('stops a streaming prompt that ignores its signal', async () => {
    const lm = createMockLM({ respond: () => never<string>(), ignoreSignal: true });
    const signal = AbortSignal.timeout(20);
    await expect(
      runInSession(lm, {}, signal, steppingClock(1), (s) => streamPrompt(s, 'x', { signal })),
    ).rejects.toMatchObject({ name: 'TimeoutError' });
    expect(lm.calls.destroy).toBe(1);
  });
  it('returns value and session info, destroying the session once', async () => {
    const lm = createMockLM({ respond: () => 'hi' });
    const r = await runInSession(lm, {}, new AbortController().signal, steppingClock(1), (s) =>
      s.prompt('x'),
    );
    expect(r).toMatchObject({ value: 'hi', contextWindow: 4096, contextUsage: 10 });
    expect(lm.calls.destroy).toBe(1);
  });
  it('destroys a session whose create() finishes after the timeout', async () => {
    let finishCreate: () => void = () => {};
    // a create() that ignores its signal and still returns a session later
    const base = createMockLM({ ignoreSignal: true });
    const lm: typeof base = {
      ...base,
      create: (o) =>
        new Promise((resolve) => {
          finishCreate = () => resolve(base.create(o));
        }),
    };
    const signal = AbortSignal.timeout(10);
    await expect(
      runInSession(lm, {}, signal, steppingClock(1), (s) => s.prompt('x')),
    ).rejects.toMatchObject({ name: 'TimeoutError' });
    expect(base.calls.destroy).toBe(0);
    finishCreate(); // the slow create() completes later
    await new Promise((r) => setTimeout(r, 0));
    expect(base.calls.create).toHaveLength(1);
    expect(base.calls.destroy).toBe(1);
    expect(base.calls.prompts).toHaveLength(0);
  });

  it('does not call create() when aborted while availability() was pending (S3)', async () => {
    const ac = new AbortController();
    const lm = createMockLM({
      availability: async (): Promise<Availability> => {
        ac.abort(new DOMException('stop', 'AbortError'));
        return 'available';
      },
    });
    await expect(
      runInSession(lm, {}, ac.signal, steppingClock(1), (s) => s.prompt('x')),
    ).rejects.toMatchObject({ name: 'AbortError' });
    await new Promise((r) => setTimeout(r, 0));
    expect(lm.calls.create).toHaveLength(0);
  });

  it('skips without create() when not available', async () => {
    const lm = createMockLM({ availability: () => 'downloadable' });
    const r = await runInSession(lm, {}, new AbortController().signal, steppingClock(1), (s) =>
      s.prompt('x'),
    );
    expect(r).toMatchObject({ availability: 'downloadable' });
    expect(lm.calls.create).toHaveLength(0);
  });
});
