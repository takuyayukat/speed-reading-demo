import { describe, expect, it } from 'vitest';
import { createMockLM } from '../testing/mock-lm';
import {
  availabilityWithin,
  boundedAvailability,
  getLanguageModel,
  textLanguageOptions,
} from './lm';

const never = <T>() => new Promise<T>(() => {});

describe('getLanguageModel', () => {
  it('returns undefined when the API is missing', () => {
    expect(getLanguageModel({})).toBeUndefined();
  });
  it('returns the global when present', () => {
    const lm = createMockLM();
    expect(getLanguageModel({ LanguageModel: lm })).toBe(lm);
  });
});

describe('textLanguageOptions', () => {
  it('removes duplicate languages', () => {
    expect(textLanguageOptions(['en', 'ja', 'en'], ['ja', 'ja'])).toEqual({
      expectedInputs: [{ type: 'text', languages: ['en', 'ja'] }],
      expectedOutputs: [{ type: 'text', languages: ['ja'] }],
    });
  });
});

describe('boundedAvailability / availabilityWithin', () => {
  it('boundedAvailability rejects on timeout or abort and passes create() through', async () => {
    const hanging = createMockLM({ availability: () => never<Availability>() });
    await expect(
      boundedAvailability(hanging, new AbortController().signal, 10).availability({}),
    ).rejects.toMatchObject({ name: 'TimeoutError' });
    const ac = new AbortController();
    const p = boundedAvailability(hanging, ac.signal, 10_000).availability({});
    ac.abort(new DOMException('stop', 'AbortError'));
    await expect(p).rejects.toMatchObject({ name: 'AbortError' });
    const ok = createMockLM();
    const b = boundedAvailability(ok, new AbortController().signal);
    expect(await b.availability({})).toBe('available');
    await b.create({});
    expect(ok.calls.create).toHaveLength(1);
  });
  it('availabilityWithin gives up on a hanging availability()', async () => {
    const lm = createMockLM({ availability: () => never<Availability>() });
    expect(await availabilityWithin(lm, {}, 10)).toBe('error: TimeoutError');
    expect(await availabilityWithin(createMockLM(), {}, 1000)).toBe('available');
  });
});
