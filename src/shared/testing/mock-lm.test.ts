import { describe, expect, it } from 'vitest';
import { createMockLM } from './mock-lm';

describe('createMockLM.create', () => {
  it('honours the create() AbortSignal like Chrome does', async () => {
    const ac = new AbortController();
    ac.abort(new DOMException('cancelled', 'AbortError'));
    const lm = createMockLM();
    await expect(lm.create({ signal: ac.signal })).rejects.toMatchObject({ name: 'AbortError' });
    expect(lm.calls.create).toHaveLength(1);
  });

  it('rejects when the signal aborts during the download progress', async () => {
    const ac = new AbortController();
    const lm = createMockLM({ downloadProgress: [0.5] });
    const p = lm.create({
      signal: ac.signal,
      monitor(m) {
        m.addEventListener('downloadprogress', () => ac.abort(new DOMException('x', 'AbortError')));
      },
    });
    await expect(p).rejects.toMatchObject({ name: 'AbortError' });
  });

  it('ignores the signal with ignoreSignal (a create() that keeps going)', async () => {
    const ac = new AbortController();
    ac.abort();
    const lm = createMockLM({ ignoreSignal: true });
    await expect(lm.create({ signal: ac.signal })).resolves.toBeDefined();
  });
});
