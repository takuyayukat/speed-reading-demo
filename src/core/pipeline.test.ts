import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createMockLM, promptText } from '../shared/testing/mock-lm';
import type { RawQuestion } from './generate';
import { createExercise, type ExerciseOptions, type StageEvent } from './pipeline';
import { mulberry32, schemaKind } from './test-helpers';

const never = <T>() => new Promise<T>(() => {});
const tick = (ms = 5) => new Promise((r) => setTimeout(r, ms));

const PASSAGE = {
  title: 'Lanterns',
  paragraphs: [
    'Mia sold 12 lanterns on Monday. Tom bought 3 red lamps on Friday.',
    'The shop in Varnholt opened in 1890.',
  ],
};

type Spec = 'good' | 'bad-evidence' | 'bad-answer' | 'foreign' | 'dup' | 'schema' | 'reworded';
type Round = Spec[] | 'hang' | 'broken';

let serial = 0;
let lastGood: RawQuestion | null = null;
function makeQuestion(spec: Spec): unknown {
  if (spec === 'reworded' && lastGood) {
    // the last good question asked again in other words (same answer)
    return { ...lastGood, question: lastGood.question.replace('?', ' again?') };
  }
  serial += 1;
  const k = serial;
  const q: RawQuestion = {
    question: `Question number ${k}?`,
    correct: `RIGHT ${k}`,
    distractors: [`wrong a${k}`, `wrong b${k}`, `wrong c${k}`],
    evidence: 'Mia sold 12 lanterns on Monday.',
  };
  switch (spec) {
    case 'bad-evidence':
      return { ...q, evidence: 'A completely unrelated invented sentence about whales.' };
    case 'bad-answer':
      return { ...q, question: `BADANS ${k}?` };
    case 'foreign':
      return { ...q, question: `질문 ${k}?` };
    case 'dup':
      return { ...q, distractors: [`RIGHT ${k}`, `wrong b${k}`, `wrong c${k}`] };
    case 'schema':
      return { ...q, distractors: ['only one'] };
    default:
      lastGood = q;
      return q;
  }
}

/** Answers like a perfect reader, except for questions marked BADANS. */
function solve(text: string): number[] {
  const blocks = text.split(/^Q\d+\. /m).slice(1);
  return blocks.map((b) => {
    const lines = b.split('\n');
    const choices = lines
      .map((l) => /^\s*(\d)\) (.*)$/.exec(l))
      .filter((m): m is RegExpExecArray => m !== null)
      .map((m) => m[2] ?? '');
    const right = choices.findIndex((c) => c.startsWith('RIGHT'));
    return lines[0]?.startsWith('BADANS') ? (right + 1) % 4 : right;
  });
}

function scripted(rounds: (round: number) => Round, passage: unknown = PASSAGE) {
  const log = { requested: [] as number[], solved: [] as number[] };
  let round = 0;
  const lm = createMockLM({
    respond: (input, options) => {
      const kind = schemaKind(options);
      if (kind === 'passage') return JSON.stringify(passage);
      if (kind === 'questions') {
        round += 1;
        const schema = options?.responseConstraint as {
          properties: { questions: { minItems: number } };
        };
        log.requested.push(schema.properties.questions.minItems);
        const r = rounds(round);
        if (r === 'hang') return never<string>();
        if (r === 'broken') return 'not json';
        return JSON.stringify({ questions: r.map(makeQuestion) });
      }
      if (kind === 'answers') {
        const answers = solve(promptText(input));
        log.solved.push(answers.length);
        return JSON.stringify({ answers });
      }
      throw new Error(`unexpected prompt ${kind}`);
    },
  });
  return { lm, log };
}

const base: ExerciseOptions = { lang: 'en', category: 'story', length: 'short' };
const good5: Spec[] = ['good', 'good', 'good', 'good', 'good'];

describe('createExercise', () => {
  it('notifies the passage first and generates questions in the background', async () => {
    const { lm } = scripted(() => good5);
    const events: string[] = [];
    const ex = createExercise(base, {
      lm,
      rng: mulberry32(1),
      onStage: (e: StageEvent) => events.push(e.stage),
    });
    const passage = await ex.passage;
    expect(passage).toEqual(PASSAGE);
    expect(events).toContain('passage-ready');
    expect(events).not.toContain('questions-ready');
    const qs = await ex.questions;
    expect(qs.status).toBe('ready');
    expect(qs.questions).toHaveLength(5);
    for (const q of qs.questions) expect(q.choices[q.answerIndex]).toMatch(/^RIGHT/);
    expect(events.indexOf('passage-ready')).toBeLessThan(events.indexOf('questions-ready'));
    expect(events[0]).toBe('passage');
    expect(lm.calls.destroy).toBe(lm.calls.create.length);
  });

  it('regenerates only the rejected questions', async () => {
    const { lm, log } = scripted((r) =>
      r === 1 ? ['good', 'bad-evidence', 'good', 'bad-answer', 'good'] : ['good', 'good'],
    );
    const ex = createExercise(base, { lm, rng: mulberry32(2) });
    const qs = await ex.questions;
    expect(qs.status).toBe('ready');
    expect(qs.questions).toHaveLength(5);
    expect(log.requested).toEqual([5, 2]);
    // the question with a bad quote is not sent to the independent solve
    expect(log.solved).toEqual([4, 2]);
    expect(qs.stats).toMatchObject({
      lang: 'en',
      category: 'story',
      length: 'short',
      attempts: 2,
      passed: 5,
      finalCount: 5,
      aborted: false,
      status: 'ready',
    });
    expect(qs.stats.rejected).toEqual(
      expect.arrayContaining([
        { reason: 'evidence', count: 1 },
        { reason: 'answer', count: 1 },
      ]),
    );
    expect(qs.stats.rejected).toHaveLength(2);
  });

  it('passes the already accepted questions as questions to avoid', async () => {
    const texts: string[] = [];
    const { lm } = scripted((r) => (r === 1 ? ['good', 'bad-answer'] : ['good']));
    const inner = lm.create.bind(lm);
    lm.create = async (o) => {
      const s = await inner(o);
      const prompt = s.prompt.bind(s);
      s.prompt = (input, opts) => {
        if (schemaKind(opts) === 'questions') texts.push(promptText(input));
        return prompt(input, opts);
      };
      return s;
    };
    await createExercise({ ...base, questionCount: 2 }, { lm, rng: mulberry32(3) }).questions;
    // round 1 made questions serial-2 (accepted) and serial-1 (rejected); round 2 made serial
    expect(texts[1]).toContain(`Question number ${serial - 2}?`);
  });

  it('keeps refilling until the required number is reached', async () => {
    const { lm, log } = scripted(() => ['good', 'foreign', 'dup', 'schema', 'bad-answer']);
    const qs = await createExercise(base, { lm, rng: mulberry32(4) }).questions;
    expect(qs.status).toBe('ready');
    expect(qs.questions).toHaveLength(5);
    expect(log.requested).toEqual([5, 4, 3, 2, 1]);
    expect(qs.stats.attempts).toBe(5);
    const reasons = Object.fromEntries(qs.stats.rejected.map((r) => [r.reason, r.count]));
    expect(reasons.foreign).toBeGreaterThan(0);
    expect(reasons.duplicate).toBeGreaterThan(0);
    expect(reasons.schema).toBeGreaterThan(0);
    expect(reasons.answer).toBeGreaterThan(0);
  });

  it('stops after the refill limit and reports insufficient below 3 questions', async () => {
    const { lm, log } = scripted((r) => (r === 1 ? ['good', 'good', 'bad-answer'] : 'broken'));
    const ex = createExercise({ ...base, questionCount: 3 }, { lm, rng: mulberry32(5) });
    const qs = await ex.questions;
    // first round + 6 refills; each broken refill is one call + one retry
    expect(log.requested.length).toBe(1 + 6 * 2);
    expect(qs.status).toBe('insufficient');
    expect(qs.questions).toHaveLength(2);
    expect(qs.stats.attempts).toBe(7);
    expect(qs.stats.errors).toBe(6);
    expect(lm.calls.destroy).toBe(lm.calls.create.length);
  });

  it('accepts 3 or more questions at the refill limit', async () => {
    const { lm } = scripted((r) =>
      r === 1 ? ['good', 'good', 'good', 'bad-answer', 'bad-answer'] : ['bad-answer'],
    );
    const qs = await createExercise(base, { lm, rng: mulberry32(6), limits: { maxRefills: 2 } })
      .questions;
    expect(qs.status).toBe('ready');
    expect(qs.questions).toHaveLength(3);
    expect(qs.stats.attempts).toBe(3);
  });

  describe('time limit (fake timers)', () => {
    beforeEach(() => {
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    });
    afterEach(() => {
      vi.useRealTimers();
    });

    it('stops refilling at reading done + the time limit', async () => {
      const { lm } = scripted((r) =>
        r === 1 ? ['good', 'good', 'good', 'bad-answer', 'good'] : 'hang',
      );
      const ex = createExercise(base, {
        lm,
        rng: mulberry32(7),
        limits: { afterReadMs: 60_000 },
      });
      await ex.passage;
      let settled = false;
      void ex.questions.then(() => {
        settled = true;
      });
      await vi.advanceTimersByTimeAsync(10 * 60_000);
      expect(settled).toBe(false); // no deadline before the reader finishes
      ex.readingDone();
      await vi.advanceTimersByTimeAsync(59_999);
      expect(settled).toBe(false);
      await vi.advanceTimersByTimeAsync(1);
      const qs = await ex.questions;
      expect(qs.status).toBe('ready');
      expect(qs.questions).toHaveLength(4);
      expect(qs.stats.timedOut).toBe(true);
      expect(lm.calls.destroy).toBe(lm.calls.create.length);
    });

    it('reports insufficient at the time limit with fewer than 3 questions', async () => {
      const { lm } = scripted((r) => (r === 1 ? ['good', 'bad-answer'] : 'hang'));
      const ex = createExercise(
        { ...base, questionCount: 2 },
        { lm, rng: mulberry32(8), limits: { afterReadMs: 60_000 } },
      );
      ex.readingDone();
      await vi.advanceTimersByTimeAsync(60_000);
      const qs = await ex.questions;
      expect(qs.status).toBe('insufficient');
      expect(qs.questions).toHaveLength(1);
    });

    it('generate-all-first starts the time limit when the passage is ready', async () => {
      const { lm } = scripted((r) => (r === 1 ? ['good', 'good', 'good'] : 'hang'));
      const ex = createExercise(
        { ...base, mode: 'generate-all-first' },
        { lm, rng: mulberry32(12), limits: { afterReadMs: 60_000 } },
      );
      let settled = false;
      void ex.questions.then(() => {
        settled = true;
      });
      await vi.advanceTimersByTimeAsync(59_999);
      expect(settled).toBe(false);
      await vi.advanceTimersByTimeAsync(1);
      const qs = await ex.questions;
      expect(qs.status).toBe('ready');
      expect(qs.questions).toHaveLength(3);
    });
  });

  it('rejects a question that repeats an accepted one in other words (review S9)', async () => {
    const { lm, log } = scripted((r) =>
      r === 1 ? ['good', 'good', 'good', 'good', 'reworded'] : ['good'],
    );
    const ex = createExercise(base, { lm, rng: mulberry32(21) });
    const qs = await ex.questions;
    expect(qs.status).toBe('ready');
    expect(qs.questions).toHaveLength(5);
    expect(log.requested).toEqual([5, 1]);
    expect(qs.stats.rejected).toContainEqual({ reason: 'duplicate', count: 1 });
    const texts = qs.questions.map((q) => q.question);
    expect(texts.some((t) => t.includes('again'))).toBe(false);
  });

  it('regenerateQuestions cancels a running question set; nothing of it leaks (review S10)', async () => {
    const { lm } = scripted((r) => (r === 1 ? 'hang' : good5));
    const events: StageEvent[] = [];
    const ex = createExercise(base, { lm, rng: mulberry32(22), onStage: (e) => events.push(e) });
    await ex.passage;
    await tick();
    const first = ex.questions;
    const firstDone = first.then(
      () => 'resolved',
      (e: unknown) => (e as Error).name,
    );
    const mark = events.length;
    const second = await ex.regenerateQuestions();
    expect(await firstDone).toBe('AbortError');
    expect(second.status).toBe('ready');
    expect(second.stats.run).toBe(2);
    const after = events.slice(mark);
    const ready = after.filter((e) => e.stage === 'questions-ready');
    expect(ready).toHaveLength(1);
    // only the new run reported progress: 5 valid in one round, never the old run's 0
    const progress = after.flatMap((e) => (e.stage === 'questions-progress' ? [e.valid] : []));
    expect(progress).toEqual([5]);
    expect(await ex.questions).toBe(second);
    expect(lm.calls.destroy).toBe(lm.calls.create.length);
  });

  it('retries an AI call that timed out', async () => {
    const { lm } = scripted((r) => (r === 1 ? 'hang' : good5));
    const ex = createExercise(base, { lm, rng: mulberry32(9), timeoutMs: 30 });
    const qs = await ex.questions;
    expect(qs.status).toBe('ready');
    expect(qs.stats.retries).toBe(1);
    expect(qs.stats.attempts).toBe(1);
  });

  it('destroys every session and rejects on abort during question generation', async () => {
    const { lm } = scripted(() => 'hang');
    const ac = new AbortController();
    const ex = createExercise(base, { lm, rng: mulberry32(10), signal: ac.signal });
    await ex.passage;
    await tick();
    ac.abort(new DOMException('stop', 'AbortError'));
    await expect(ex.questions).rejects.toMatchObject({ name: 'AbortError' });
    expect(lm.calls.destroy).toBe(lm.calls.create.length);
    expect(ex.stats()).toMatchObject({ aborted: true, status: 'aborted' });
  });

  it('rejects both promises on abort during the passage', async () => {
    const lm = createMockLM({ respond: () => never<string>() });
    const ac = new AbortController();
    const ex = createExercise(base, { lm, signal: ac.signal });
    await tick();
    ac.abort(new DOMException('stop', 'AbortError'));
    await expect(ex.passage).rejects.toMatchObject({ name: 'AbortError' });
    await expect(ex.questions).rejects.toMatchObject({ name: 'AbortError' });
    expect(lm.calls.destroy).toBe(lm.calls.create.length);
  });

  it('rejects the questions when the passage fails', async () => {
    const lm = createMockLM({ respond: () => 'broken' });
    const ex = createExercise(base, { lm });
    await expect(ex.passage).rejects.toMatchObject({ name: 'GenerationError' });
    await expect(ex.questions).rejects.toMatchObject({ name: 'GenerationError' });
    expect(ex.stats().status).toBe('error');
  });

  it('generate-all-first resolves the passage only after the questions', async () => {
    const { lm } = scripted(() => good5);
    const order: string[] = [];
    const ex = createExercise({ ...base, mode: 'generate-all-first' }, { lm, rng: mulberry32(11) });
    void ex.questions.then(() => order.push('questions'));
    await ex.passage.then(() => order.push('passage'));
    expect(order).toEqual(['questions', 'passage']);
  });

  it('regenerateQuestions makes a new question set for the same passage', async () => {
    const { lm, log } = scripted((r) => (r <= 3 ? ['bad-answer'] : good5));
    const ex = createExercise(base, { lm, rng: mulberry32(13), limits: { maxRefills: 2 } });
    const first = await ex.questions;
    expect(first.status).toBe('insufficient');
    const passageCalls = lm.calls.create.length;
    const second = await ex.regenerateQuestions();
    expect(second.status).toBe('ready');
    expect(second.questions).toHaveLength(5);
    expect(second.stats.attempts).toBe(1);
    expect(log.requested.at(-1)).toBe(5);
    // only question + solve sessions, no new passage
    expect(lm.calls.create.length).toBe(passageCalls + 2);
    expect(await ex.questions).toBe(second);
  });

  it('records timings and the chosen subtopic in the stats', async () => {
    const { lm } = scripted(() => good5);
    const ex = createExercise(base, { lm, rng: mulberry32(14) });
    const qs = await ex.questions;
    expect(qs.stats.subtopic.length).toBeGreaterThan(0);
    expect(qs.stats.timings).toEqual({
      passage: expect.any(Number),
      questions: expect.any(Number),
      verify: expect.any(Number),
      total: expect.any(Number),
    });
    expect(JSON.parse(JSON.stringify(ex.stats()))).toEqual(ex.stats());
  });

  it('reports ja continuations in the stats', async () => {
    const sentence = '花子は森の小道を歩いた。';
    const ja = { title: '森', paragraphs: [sentence] };
    const lm = createMockLM({
      respond: (input, options) => {
        const kind = schemaKind(options);
        if (kind === 'passage') return JSON.stringify(ja);
        if (kind === 'continuation') return JSON.stringify({ paragraphs: [sentence.repeat(40)] });
        if (kind === 'questions') return never<string>();
        return promptText(input);
      },
    });
    const ac = new AbortController();
    const ex = createExercise({ ...base, lang: 'ja' }, { lm, signal: ac.signal });
    const p = await ex.passage;
    expect(p.paragraphs).toHaveLength(2);
    expect(ex.stats().continuations).toBe(1);
    ac.abort(new DOMException('stop', 'AbortError'));
    await expect(ex.questions).rejects.toMatchObject({ name: 'AbortError' });
  });
});
