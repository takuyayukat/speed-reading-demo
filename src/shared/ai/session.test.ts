import { describe, expect, it } from 'vitest';
import { createMockLM, steppingClock } from '../testing/mock-lm';
import type { Validation } from './json';
import type { LMSession } from './lm';
import {
  createIfAvailable,
  GenerationError,
  generateJson,
  ModelNotReadyError,
  prepareModel,
  streamPrompt,
  withSession,
} from './session';

const never = <T>() => new Promise<T>(() => {});

describe('streamPrompt', () => {
  it('concatenates delta chunks and records first-chunk time', async () => {
    const session = await createMockLM({ respond: () => 'hello world' }).create();
    const seen: string[] = [];
    const r = await streamPrompt(session, 'hi', {}, steppingClock(10), (t) => seen.push(t));
    expect(r.text).toBe('hello world');
    expect(r.chunks).toBe(2);
    expect(r.firstChunkMs).toBe(10);
    expect(seen).toEqual(['hello ', 'hello world']);
  });

  it('cancels the stream on abort so the read loop and onChunk stop', async () => {
    let cancelled: unknown = null;
    const pending: ReadableStreamDefaultController<string>[] = [];
    const session = {
      prompt: async () => '',
      destroy() {},
      promptStreaming: () =>
        new ReadableStream<string>({
          start(c) {
            c.enqueue('a');
            pending.push(c);
          },
          cancel(reason) {
            cancelled = reason;
          },
        }),
    };
    const ac = new AbortController();
    const seen: string[] = [];
    const p = streamPrompt(session, 'x', { signal: ac.signal }, steppingClock(1), (t) => {
      seen.push(t);
      ac.abort(new DOMException('stop', 'AbortError'));
    });
    await expect(p).rejects.toMatchObject({ name: 'AbortError' });
    expect(cancelled).toMatchObject({ name: 'AbortError' });
    expect(seen).toEqual(['a']);
  });

  it('appends a delta that happens to start with the text so far', async () => {
    const session = await createMockLM({
      respond: () => 'ははい',
      chunk: () => ['は', 'はい'],
    }).create();
    expect((await streamPrompt(session, 'x', {})).text).toBe('ははい');
  });
});

describe('createIfAvailable', () => {
  it('does not call create() unless available', async () => {
    const lm = createMockLM({ availability: () => 'downloadable' });
    const r = await createIfAvailable(lm, { initialPrompts: [{ role: 'system', content: 's' }] });
    expect(r).toEqual({ session: null, availability: 'downloadable' });
    expect(lm.calls.create).toHaveLength(0);
  });
  it('creates when available', async () => {
    const lm = createMockLM();
    const r = await createIfAvailable(lm, {});
    expect(r.session).not.toBeNull();
    expect(lm.calls.create).toHaveLength(1);
  });
  it('does not even check availability with an already aborted signal', async () => {
    const ac = new AbortController();
    ac.abort(new DOMException('stop', 'AbortError'));
    const lm = createMockLM();
    await expect(createIfAvailable(lm, { signal: ac.signal })).rejects.toMatchObject({
      name: 'AbortError',
    });
    expect(lm.calls.availability).toBe(0);
  });
});

describe('prepareModel', () => {
  it('creates once with a monitor, reports progress and availability before/after', async () => {
    let n = 0;
    const lm = createMockLM({
      availability: () => (n++ === 0 ? 'downloadable' : 'available'),
      downloadProgress: [0, 0.5, 1],
    });
    const progress: number[] = [];
    const r = await prepareModel(lm, {}, (p) => progress.push(p));
    expect(r).toEqual({ availabilityBefore: 'downloadable', availabilityAfter: 'available' });
    expect(progress).toEqual([0, 0.5, 1]);
    expect(lm.calls.destroy).toBe(1);
  });

  it('does not check or create with an already aborted signal', async () => {
    const ac = new AbortController();
    ac.abort();
    const lm = createMockLM({ availability: () => 'downloadable' });
    await expect(prepareModel(lm, {}, () => {}, ac.signal)).rejects.toMatchObject({
      name: 'AbortError',
    });
    expect(lm.calls.availability).toBe(0);
    expect(lm.calls.create).toHaveLength(0);
  });

  it('never calls create() when cancelled while availability() is pending', async () => {
    let answer: (a: Availability) => void = () => {};
    const lm = createMockLM({
      availability: () =>
        new Promise<Availability>((r) => {
          answer = r;
        }),
    });
    const ac = new AbortController();
    const p = prepareModel(lm, {}, () => {}, ac.signal);
    await Promise.resolve();
    ac.abort(new DOMException('cancelled', 'AbortError'));
    await expect(p).rejects.toMatchObject({ name: 'AbortError' });
    // availability() answers only after the cancel: create() must still not run
    answer('downloadable');
    await new Promise((r) => setTimeout(r, 0));
    expect(lm.calls.create).toHaveLength(0);
  });

  it('bounds a hanging availability() with a timeout', async () => {
    const lm = createMockLM({ availability: () => never<Availability>() });
    await expect(prepareModel(lm, {}, () => {}, undefined, 10)).rejects.toMatchObject({
      name: 'TimeoutError',
    });
    expect(lm.calls.create).toHaveLength(0);
  });

  it('settles on cancel even if create() never settles, and destroys a late session', async () => {
    const base = createMockLM({ availability: () => 'downloadable' });
    let finish: (s: LMSession) => void = () => {};
    let destroyed = 0;
    const lm = {
      ...base,
      create: () =>
        new Promise<LMSession>((r) => {
          finish = r;
        }),
    };
    const ac = new AbortController();
    const p = prepareModel(lm, {}, () => {}, ac.signal);
    await new Promise((r) => setTimeout(r, 0));
    ac.abort(new DOMException('cancelled', 'AbortError'));
    await expect(p).rejects.toMatchObject({ name: 'AbortError' });
    finish({
      prompt: async () => '',
      promptStreaming: () => new ReadableStream(),
      destroy: () => {
        destroyed += 1;
      },
    });
    await new Promise((r) => setTimeout(r, 0));
    expect(destroyed).toBe(1);
    // no availability() after a cancelled create()
    expect(base.calls.availability).toBe(1);
  });

  it('stops reporting progress after the cancel', async () => {
    const ac = new AbortController();
    const progress: number[] = [];
    const lm = createMockLM({ availability: () => 'downloadable', downloadProgress: [0.1, 0.2] });
    const p = prepareModel(
      lm,
      {},
      (x) => {
        progress.push(x);
        ac.abort(new DOMException('cancelled', 'AbortError'));
      },
      ac.signal,
    );
    await expect(p).rejects.toMatchObject({ name: 'AbortError' });
    expect(progress).toEqual([0.1]);
  });
});

describe('withSession', () => {
  it('returns the value and destroys the session once', async () => {
    const lm = createMockLM({ respond: () => 'hi' });
    expect(await withSession(lm, {}, new AbortController().signal, (s) => s.prompt('x'))).toBe(
      'hi',
    );
    expect(lm.calls.destroy).toBe(1);
  });
  it('throws ModelNotReadyError without create() when not available', async () => {
    const lm = createMockLM({ availability: () => 'downloadable' });
    const p = withSession(lm, {}, new AbortController().signal, (s) => s.prompt('x'));
    await expect(p).rejects.toBeInstanceOf(ModelNotReadyError);
    await expect(p).rejects.toMatchObject({ availability: 'downloadable' });
    expect(lm.calls.create).toHaveLength(0);
  });
  it('settles on timeout and destroys the session when prompt() ignores its signal', async () => {
    const lm = createMockLM({ respond: () => never<string>(), ignoreSignal: true });
    const signal = AbortSignal.timeout(20);
    await expect(withSession(lm, {}, signal, (s) => s.prompt('x'))).rejects.toMatchObject({
      name: 'TimeoutError',
    });
    expect(lm.calls.destroy).toBe(1);
  });
  it('destroys a session whose create() finishes after the abort', async () => {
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
    await expect(
      withSession(lm, {}, AbortSignal.timeout(10), (s) => s.prompt('x')),
    ).rejects.toMatchObject({ name: 'TimeoutError' });
    finishCreate();
    await new Promise((r) => setTimeout(r, 0));
    expect(base.calls.destroy).toBe(1);
    expect(base.calls.prompts).toHaveLength(0);
  });
});

interface Item {
  word: string;
}
const validateItem = (v: unknown): Validation<Item> =>
  typeof v === 'object' && v !== null && typeof (v as Item).word === 'string'
    ? { ok: true, value: v as Item, errors: [] }
    : { ok: false, errors: ['word must be a string'] };
const schema = { type: 'object', properties: { word: { type: 'string' } } };

describe('generateJson', () => {
  it('passes the schema as responseConstraint and returns the validated value', async () => {
    let constraint: unknown;
    const lm = createMockLM({
      respond: (_i, o) => {
        constraint = o?.responseConstraint;
        return '{"word":"hi"}';
      },
    });
    const v = await generateJson(lm, { create: {}, prompt: 'x', schema, validate: validateItem });
    expect(v).toEqual({ word: 'hi' });
    expect(constraint).toBe(schema);
    expect(lm.calls.create).toHaveLength(1);
  });

  it('retries invalid JSON and failed validation in a new session', async () => {
    const outputs = ['not json', '{"word":1}', '{"word":"ok"}'];
    const lm = createMockLM({ respond: () => outputs.shift() ?? '' });
    const retried: string[] = [];
    const v = await generateJson(lm, {
      create: {},
      prompt: 'x',
      schema,
      validate: validateItem,
      retries: 2,
      onRetry: (f) => retried.push(f.error.name),
    });
    expect(v).toEqual({ word: 'ok' });
    expect(retried).toEqual(['InvalidOutputError', 'InvalidOutputError']);
    expect(lm.calls.create).toHaveLength(3);
    expect(lm.calls.destroy).toBe(3);
  });

  it('retries a timed-out attempt and then gives up with GenerationError', async () => {
    const lm = createMockLM({ respond: () => never<string>(), ignoreSignal: true });
    const p = generateJson(lm, {
      create: {},
      prompt: 'x',
      schema,
      validate: validateItem,
      timeoutMs: 10,
      retries: 1,
    });
    await expect(p).rejects.toBeInstanceOf(GenerationError);
    const err = (await p.catch((e) => e)) as GenerationError;
    expect(err.failures.map((f) => f.error.name)).toEqual(['TimeoutError', 'TimeoutError']);
    expect(lm.calls.destroy).toBe(2);
  });

  it('does not retry the user abort', async () => {
    const ac = new AbortController();
    const lm = createMockLM({
      respond: () => {
        ac.abort(new DOMException('stop', 'AbortError'));
        return never<string>();
      },
    });
    await expect(
      generateJson(lm, {
        create: {},
        prompt: 'x',
        schema,
        validate: validateItem,
        signal: ac.signal,
        retries: 3,
      }),
    ).rejects.toMatchObject({ name: 'AbortError' });
    expect(lm.calls.create).toHaveLength(1);
  });

  it('does not retry when the model is not ready', async () => {
    const lm = createMockLM({ availability: () => 'downloadable' });
    await expect(
      generateJson(lm, { create: {}, prompt: 'x', schema, validate: validateItem, retries: 3 }),
    ).rejects.toBeInstanceOf(ModelNotReadyError);
    expect(lm.calls.availability).toBe(1);
  });
});
