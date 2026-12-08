import { describe, expect, it } from 'vitest';
import { steppingClock } from './testing/mock-lm';
import { errorInfo, timed } from './util';

describe('errorInfo / timed', () => {
  it('extracts DOMException-like errors', () => {
    expect(errorInfo(new DOMException('nope', 'NotSupportedError'))).toEqual({
      name: 'NotSupportedError',
      message: 'nope',
    });
    expect(errorInfo('x')).toEqual({ name: 'Unknown', message: 'x' });
  });
  it('captures errors and elapsed time', async () => {
    const r = await timed(async () => {
      throw new TypeError('bad');
    }, steppingClock(5));
    expect(r).toEqual({ ok: false, error: { name: 'TypeError', message: 'bad' }, ms: 5 });
  });
});
