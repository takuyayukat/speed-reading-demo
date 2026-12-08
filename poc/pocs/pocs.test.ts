import { afterEach, describe, expect, it, vi } from 'vitest';
import { AUDIO_INPUT_OPTIONS, type LMStatic } from '../../src/shared/ai/lm';
import type {
  SpeechRecognitionCtor,
  SpeechRecognitionLike,
} from '../../src/shared/speech/recognition';
import { createMockLM, promptText, steppingClock } from '../../src/shared/testing/mock-lm';
import { orderForRunAll, RUN_ALL_ORDER } from './index';
import { constraintTrial, runPoc1 } from './poc1';
import {
  categoryFor,
  checkQuestions,
  runExamples,
  runExercise,
  runPoc2,
  summarizeExamples,
  summarizeRuns,
  targetLength,
} from './poc2';
import { localSkipReason, runPoc3 } from './poc3';
import { attachPunctuation, segmentJapanese, segmentStats } from './poc4';
import { recordWhile, runPoc6, trackInfo } from './poc6';
import { bestAlternative, JA_SENTENCES, runPoc7, tally } from './poc7';
import {
  type PocContext,
  type ReadingCue,
  type ReadingCueOptions,
  timeoutFromOption,
  withReadingCue,
} from './types';

/** PoC results are free-form JSON; tests read them by path. */
// biome-ignore lint/suspicious/noExplicitAny: deep access into free-form JSON results in tests
type Json = Record<string, any>;

afterEach(() => {
  vi.unstubAllGlobals();
});

function ctx(
  lm: LMStatic | undefined,
  options: Record<string, string> = {},
  extra: Partial<PocContext> = {},
): PocContext & { partials: Record<string, unknown>[] } {
  const partials: Record<string, unknown>[] = [];
  return {
    log: () => {},
    partial: (d) => partials.push(structuredClone(d)),
    partials,
    waitForUser: async () => true,
    signal: new AbortController().signal,
    now: steppingClock(1),
    lm,
    recognition: undefined,
    options,
    shared: { passages: [] },
    frames: { raf: () => 1, cancel: () => {} },
    ...extra,
  };
}

const PASSAGE = {
  title: 'Bakery',
  paragraphs: ['Mia opened a bakery in Bergen in 2019.', 'She sells 40 rolls every morning.'],
};
const QUESTIONS = (n: number) =>
  Array.from({ length: n }, (_, i) => ({
    question: `Q${i}`,
    choices: ['Bergen', 'Oslo', 'Paris', `Rome ${i}`],
    answerIndex: 0,
    evidence:
      i === 0 ? 'Mia opened a bakery in Bergen in 2019.' : 'She sells 40 rolls every morning.',
  }));

type Stage = 'passage' | 'questions' | 'solve' | 'examples' | 'other';
const stageOf = (options?: LanguageModelPromptOptions): Stage => {
  const schema = JSON.stringify(options?.responseConstraint ?? {});
  if (schema.includes('"paragraphs"')) return 'passage';
  if (schema.includes('"answers"')) return 'solve';
  if (schema.includes('"questions"')) return 'questions';
  if (schema.includes('"sentences"')) return 'examples';
  return 'other';
};

/** Mock that answers by stage; `override` can replace a stage's answer (string / throw / hang). */
function generatorLM(
  opts: {
    answers?: number[];
    availability?: Availability;
    audio?: Availability;
    override?: Partial<Record<Stage, () => string | Promise<string>>>;
  } = {},
) {
  return createMockLM({
    availability: (o) =>
      o?.expectedInputs?.some((x) => x.type !== 'text')
        ? (opts.audio ?? 'unavailable')
        : (opts.availability ?? 'available'),
    respond: (input, options) => {
      const stage = stageOf(options);
      const custom = opts.override?.[stage];
      if (custom) return custom();
      const text = promptText(input);
      switch (stage) {
        case 'passage':
          return JSON.stringify(PASSAGE);
        case 'solve':
          return JSON.stringify({ answers: opts.answers ?? [0, 0, 0, 0, 0] });
        case 'questions': {
          const schema = JSON.stringify(options?.responseConstraint);
          const n = text.includes('Create 2 ') ? 2 : schema.includes('"minItems":3') ? 3 : 5;
          return JSON.stringify({ questions: QUESTIONS(n) });
        }
        case 'examples':
          return JSON.stringify({
            sentences: Array.from({ length: 5 }, () => ({
              sentence: 's',
              reading: 'r',
              translation: 't',
            })),
          });
        default:
          return 'Katzen schlafen gern.\n猫は寝るのが好きです。';
      }
    },
  });
}

const never = () => new Promise<string>(() => {});
const signal = () => new AbortController().signal;
const opts = { timeoutMs: 1000 };

describe('PoC-1', () => {
  it('reports a missing API', async () => {
    const r = await runPoc1(ctx(undefined));
    expect(r.conclusion).toMatch(/not exposed/);
  });

  it('never calls create() when the model is only downloadable', async () => {
    const lm = generatorLM({ availability: 'downloadable', audio: 'downloadable' });
    const r = (await runPoc1(ctx(lm))) as Json;
    expect(lm.calls.create).toHaveLength(0);
    expect(r.englishSystemPromptCombo.value.skipped).toMatch(/^downloadable/);
    expect(r.audioInputPrompt.value.skipped).toMatch(/^downloadable/);
  });

  it('records language probing, combo create and constraint violations', async () => {
    const lm = generatorLM();
    const r = (await runPoc1(
      ctx(lm, { extraLangs: 'it' }, { voiceLanguages: async () => ['fi-FI', 'en-GB'] }),
    )) as Json;
    expect(r.languages.candidates).toContain('it');
    expect(r.languages.candidates).toContain('fi');
    expect(r.languages.voiceLanguages).toEqual(['fi-FI', 'en-GB']);
    expect(r.languages.base20.count).toBe(20);
    expect(r.languages.unsupportedProbe).toHaveLength(4);
    expect(r.englishSystemPromptCombo.ok).toBe(true);
    expect(r.englishSystemPromptCombo.value.output).toContain('Katzen');
    expect(lm.calls.create[0]?.expectedInputs).toEqual([
      { type: 'text', languages: ['en', 'ja', 'de'] },
    ]);
    const [consistent, contradicting] = r.responseConstraint;
    expect(consistent.value.schemaOk).toBe(true);
    // the mock ignores the schema when told to make 2 questions -> recorded as a violation
    expect(contradicting.value.schemaOk).toBe(false);
    expect(contradicting.value.violations[0]).toMatch(/expected 3 questions, got 2/);
    expect(r.audioInputPrompt.value.skipped).toMatch(/^unavailable/);
  });

  it('creates the audio session with exactly the options it checked', async () => {
    const checked: LanguageModelCreateCoreOptions[] = [];
    const base = generatorLM({ audio: 'available' });
    const lm: typeof base = {
      ...base,
      availability: (o) => {
        if (o?.expectedInputs?.some((x) => x.type === 'audio')) checked.push(o);
        return base.availability(o);
      },
    };
    const r = (await runPoc1(ctx(lm))) as Json;
    const audioCreate = base.calls.create.find((c) =>
      c.expectedInputs?.some((x) => x.type === 'audio'),
    );
    const { signal: _s, ...createCore } = audioCreate ?? {};
    expect(createCore).toEqual(AUDIO_INPUT_OPTIONS);
    expect(checked).toContainEqual(AUDIO_INPUT_OPTIONS);
    expect(r.availability.audioInputOptions).toEqual(AUDIO_INPUT_OPTIONS);
  });

  it('times out a generation that ignores its signal and records timeout + elapsed ms', async () => {
    const lm = createMockLM({ respond: () => never(), ignoreSignal: true });
    const r = (await constraintTrial(ctx(lm), 'contradicting', 'Create 2 questions.', 20)) as Json;
    expect(r.outcome).toBe('timeout');
    expect(r.ok).toBe(false);
    expect(r.error.name).toBe('TimeoutError');
    expect(typeof r.ms).toBe('number');
    expect(r.timeoutMs).toBe(20);
    expect(lm.calls.destroy).toBe(1);
  });

  it('records outcome ok / skipped for normal trials', async () => {
    const ok = (await constraintTrial(
      ctx(generatorLM()),
      'x',
      'Create 3 questions.',
      1000,
    )) as Json;
    expect(ok.outcome).toBe('ok');
    expect(typeof ok.value.createMs).toBe('number');
    const skipped = (await constraintTrial(
      ctx(generatorLM({ availability: 'downloadable' })),
      'x',
      'Create 3 questions.',
      1000,
    )) as Json;
    expect(skipped.outcome).toBe('skipped');
  });

  it('records a model error (e.g. QuotaExceededError) as outcome error', async () => {
    const lm = createMockLM({
      respond: () => {
        throw new DOMException('The response exceeded output limits.', 'QuotaExceededError');
      },
    });
    const r = (await constraintTrial(ctx(lm), 'x', 'Create 2 questions.', 1000)) as Json;
    expect(r.outcome).toBe('error');
    expect(r.error.name).toBe('QuotaExceededError');
    expect(lm.calls.destroy).toBe(1);
  });

  it('records a user abort during generation as outcome aborted', async () => {
    const ac = new AbortController();
    const lm = createMockLM({
      respond: () => {
        ac.abort(new DOMException('aborted by user', 'AbortError'));
        return never();
      },
      ignoreSignal: true,
    });
    const r = (await constraintTrial(
      ctx(lm, {}, { signal: ac.signal }),
      'x',
      'Create 2 questions.',
      10_000,
    )) as Json;
    expect(r.outcome).toBe('aborted');
    expect(r.error.name).toBe('AbortError');
    expect(lm.calls.destroy).toBe(1);
  });

  it('keeps completed stages via partial() when aborted in a later generation', async () => {
    const ac = new AbortController();
    const lm = generatorLM({
      override: {
        questions: () => {
          ac.abort(new DOMException('aborted by user', 'AbortError'));
          return never();
        },
      },
    });
    const c = ctx(lm, {}, { signal: ac.signal });
    await expect(runPoc1(c)).rejects.toMatchObject({ name: 'AbortError' });
    const last = c.partials.at(-1) as Json;
    expect(last.availability.textEn.result).toBe('available');
    expect(last.languages.supported).toContain('en');
    expect(last.englishSystemPromptCombo.outcome).toBe('ok');
    expect(last.responseConstraint[0].outcome).toBe('aborted');
  });

  it('a hanging availability() does not block PoC-1 (bounded) and abort still works', async () => {
    const ac = new AbortController();
    const lm = createMockLM({ availability: () => new Promise<Availability>(() => {}) });
    const run = runPoc1(ctx(lm, {}, { signal: ac.signal }));
    setTimeout(() => ac.abort(new DOMException('aborted by user', 'AbortError')), 20);
    await expect(run).rejects.toMatchObject({ name: 'AbortError' });
  });

  it('reads the timeout option (seconds, at least 10, default 180 only for non-numbers)', () => {
    expect(timeoutFromOption(undefined)).toBe(180_000);
    expect(timeoutFromOption('60')).toBe(60_000);
    expect(timeoutFromOption('1')).toBe(10_000);
    expect(timeoutFromOption('0')).toBe(10_000);
    expect(timeoutFromOption('-5')).toBe(10_000);
    expect(timeoutFromOption('abc')).toBe(180_000);
    expect(timeoutFromOption('', 60_000)).toBe(60_000);
  });
});

describe('PoC-2 runExercise', () => {
  it('targetLength follows the script table', () => {
    expect(targetLength('en', 'short')).toEqual({ count: 200, unit: 'words' });
    expect(targetLength('ja', 'long')).toEqual({ count: 1400, unit: 'characters' });
  });

  it('runs passage -> questions -> independent solve and records session details', async () => {
    const lm = generatorLM({ answers: [0, 0, 1, 0, 0] });
    const stages: string[] = [];
    const r = (await runExercise(lm, 'en', 'short', 'science', signal(), steppingClock(1), {
      timeoutMs: 1000,
      onStage: (s) => stages.push(s),
    })) as Json;
    expect(r.outcome).toBe('ok');
    expect(stages).toEqual(['passage', 'questions', 'solve']);
    expect(r.passage.title).toBe('Bakery');
    expect(r.passage.units).toEqual({ unit: 'words', count: 14 });
    expect(r.passage.createMs).toBeGreaterThan(0);
    expect(r.passage.contextWindow).toBe(4096);
    expect(r.questions.contextUsage).toBe(10);
    expect(r.questions.items).toHaveLength(5);
    expect(r.solve.ok).toBe(true);
    expect(r.passedCount).toBe(4);
    expect(r.atLeast3Passed).toBe(true);
    expect(lm.calls.create).toHaveLength(3);
    // ['en', 'en'] is deduplicated
    expect(lm.calls.create[0]?.expectedInputs).toEqual([{ type: 'text', languages: ['en'] }]);
  });

  it('keeps the raw text of an invalid passage', async () => {
    const lm = generatorLM({ override: { passage: () => '{"title": 1' } });
    const r = (await runExercise(lm, 'en', 'short', 'x', signal(), steppingClock(1), opts)) as Json;
    expect(r.outcome).toBe('invalid-passage');
    expect(r.passage.raw).toBe('{"title": 1');
  });

  it('keeps raw invalid questions and does not run the solve stage', async () => {
    const lm = generatorLM({ override: { questions: () => '{"questions":"nope"}' } });
    const r = (await runExercise(lm, 'en', 'short', 'x', signal(), steppingClock(1), opts)) as Json;
    expect(r.outcome).toBe('ok');
    expect(r.questions.valid).toBe(false);
    expect(r.questions.raw).toBe('{"questions":"nope"}');
    expect(r.solve).toBeUndefined();
    expect(r.passedCount).toBe(0);
  });

  it('separates a failed solve from low quality', async () => {
    const lm = generatorLM({ override: { solve: () => 'not json' } });
    const r = (await runExercise(lm, 'en', 'short', 'x', signal(), steppingClock(1), opts)) as Json;
    expect(r.solve.ok).toBe(false);
    expect(r.solve.raw).toBe('not json');
  });

  it('times out a hanging stage and records it instead of stopping', async () => {
    const lm = generatorLM({ override: { questions: never } });
    const r = (await runExercise(lm, 'en', 'short', 'x', signal(), steppingClock(1), {
      timeoutMs: 20,
    })) as Json;
    expect(r.outcome).toBe('timeout');
    expect(r.failedStage).toBe('questions');
    expect(r.error.name).toBe('TimeoutError');
  });

  it('times out even when the model ignores the signal mid-generation', async () => {
    const lm = createMockLM({
      respond: (_i, o) =>
        JSON.stringify(o?.responseConstraint ?? {}).includes('"paragraphs"')
          ? JSON.stringify(PASSAGE)
          : never(),
      ignoreSignal: true,
    });
    const r = (await runExercise(lm, 'en', 'short', 'x', signal(), steppingClock(1), {
      timeoutMs: 20,
    })) as Json;
    expect(r.outcome).toBe('timeout');
    expect(r.failedStage).toBe('questions');
    expect(typeof r.totalMs).toBe('number');
    expect(lm.calls.destroy).toBe(2);
  });

  it('records other errors with the failing stage', async () => {
    const lm = generatorLM({
      override: {
        passage: () => {
          throw new DOMException('too long', 'QuotaExceededError');
        },
      },
    });
    const r = (await runExercise(lm, 'en', 'long', 'x', signal(), steppingClock(1), opts)) as Json;
    expect(r.outcome).toBe('error');
    expect(r.failedStage).toBe('passage');
    expect(r.error.name).toBe('QuotaExceededError');
  });

  it('skips with a reason that matches the availability', async () => {
    const lm = generatorLM({ availability: 'unavailable' });
    const r = (await runExercise(lm, 'xx', 'short', 'x', signal(), steppingClock(1), opts)) as Json;
    expect(r.outcome).toBe('skipped');
    expect(r.skipped).toMatch(/^unavailable/);
    expect(lm.calls.create).toHaveLength(0);
  });

  it('rethrows a user abort', async () => {
    const ac = new AbortController();
    const lm = generatorLM({
      override: {
        questions: () => {
          ac.abort(new DOMException('aborted', 'AbortError'));
          return never();
        },
      },
    });
    await expect(
      runExercise(lm, 'en', 'short', 'x', ac.signal, steppingClock(1), opts),
    ).rejects.toMatchObject({ name: 'AbortError' });
  });

  it('checkQuestions rejects bad evidence, wrong answers and duplicate choices', () => {
    const text = PASSAGE.paragraphs.join('\n\n');
    const choices = ['x', 'y', 'z', 'w'];
    const qs = [
      {
        question: 'a',
        choices,
        answerIndex: 1,
        evidence: 'Mia opened a bakery in Bergen in 2019.',
      },
      { question: 'b', choices, answerIndex: 1, evidence: 'Completely unrelated text here.' },
      {
        question: 'c',
        choices: ['x', 'X.', 'z', 'w'],
        answerIndex: 1,
        evidence: 'She sells 40 rolls every morning.',
      },
      { question: 'd', choices, answerIndex: 2, evidence: 'She sells 40 rolls every morning.' },
    ];
    const checks = checkQuestions('en', text, qs, [1, 1, 1, 1]);
    expect(checks.map((c) => c.passed)).toEqual([true, false, false, false]);
    expect(checks[2]?.duplicateChoices).toBe(true);
    expect(checks[3]?.answerMatches).toBe(false);
  });
});

describe('PoC-2 summaries', () => {
  const okRun = (passed: number) => ({
    lang: 'en',
    length: 'short',
    outcome: 'ok',
    passedCount: passed,
    atLeast3Passed: passed >= 3,
    totalMs: 1000,
    passage: { createMs: 50, firstChunkMs: 100, totalMs: 500, units: { count: 200 } },
    questions: { valid: true },
    solve: { ok: true },
  });

  it('counts failed attempts in the pass-rate denominator', () => {
    const [s] = summarizeRuns([
      okRun(5),
      okRun(2),
      { lang: 'en', length: 'short', outcome: 'invalid-passage' },
      { lang: 'en', length: 'short', outcome: 'timeout', failedStage: 'questions' },
    ]) as Json[];
    expect(s?.key).toBe('en/short');
    expect(s?.attempts).toBe(4);
    expect(s?.outcomes).toEqual({ ok: 2, 'invalid-passage': 1, timeout: 1 });
    expect(s?.atLeast3PassedRate).toBe(0.25);
    expect(s?.questionPassRate.max).toBe(1);
    expect(s?.questionPassRate.min).toBe(0);
    expect(s?.note).toMatch(/too few/);
  });

  it('counts invalid questions and failed solves separately', () => {
    const [s] = summarizeRuns([
      { ...okRun(0), questions: { valid: false }, solve: undefined },
      { ...okRun(0), solve: { ok: false } },
    ]) as Json[];
    expect(s?.questionsInvalid).toBe(1);
    expect(s?.solveFailed).toBe(1);
  });

  it('omits the note with enough attempts', () => {
    const [s] = summarizeRuns(Array.from({ length: 10 }, () => okRun(4))) as Json[];
    expect(s?.note).toBeUndefined();
    expect(s?.atLeast3PassedRate).toBe(1);
  });

  it('uses only valid example results for timing', () => {
    const s = summarizeExamples([
      { outcome: 'ok', ms: 9000 },
      { outcome: 'ok', ms: 20000 },
      { outcome: 'skipped' },
      { outcome: 'invalid', ms: 3 },
    ]) as Json;
    expect(s.attempted).toBe(4);
    expect(s.outcomes).toEqual({ ok: 2, skipped: 1, invalid: 1 });
    expect(s.validMs.count).toBe(2);
    expect(s.validWithin15s).toBe(1);
  });

  it('categoryFor gives the same sequence for every pair', () => {
    expect([0, 1, 6].map(categoryFor)).toEqual(['science', 'history', 'science']);
  });
});

describe('PoC-2 runExamples', () => {
  it('reports skipped without timing', async () => {
    const lm = generatorLM({ availability: 'downloadable' });
    const r = (await runExamples(lm, 'en', 'ja', signal(), steppingClock(1), 1000)) as Json;
    expect(r.outcome).toBe('skipped');
    expect(r.ms).toBeUndefined();
  });
  it('deduplicates languages and validates', async () => {
    const lm = generatorLM();
    const r = (await runExamples(lm, 'en', 'ja', signal(), steppingClock(1), 1000)) as Json;
    expect(r.outcome).toBe('ok');
    expect(lm.calls.create[0]?.expectedInputs).toEqual([{ type: 'text', languages: ['en', 'ja'] }]);
  });
  it('records a timeout', async () => {
    const lm = generatorLM({ override: { examples: never } });
    const r = (await runExamples(lm, 'ja', 'en', signal(), steppingClock(1), 20)) as Json;
    expect(r.outcome).toBe('timeout');
  });
});

describe('PoC-2 runPoc2', () => {
  it('stores partial results after every attempt and keeps them on abort', async () => {
    const ac = new AbortController();
    let passages = 0;
    const lm = generatorLM({
      override: {
        passage: () => {
          passages += 1;
          if (passages === 3) ac.abort(new DOMException('aborted', 'AbortError'));
          return JSON.stringify(PASSAGE);
        },
      },
    });
    const c = ctx(
      lm,
      { langs: 'en', lengths: 'short', reps: '5', idleMs: '0', examplePairs: '' },
      { signal: ac.signal },
    );
    await expect(runPoc2(c)).rejects.toMatchObject({ name: 'AbortError' });
    const last = c.partials.at(-1) as Json;
    expect(last.runs).toHaveLength(2);
    expect(last.runs[0].frames).toHaveProperty('passage');
    expect(last.runs.map((r: Json) => r.category)).toEqual(['science', 'history']);
  });

  it('returns a full snapshot', async () => {
    const lm = generatorLM();
    const r = (await runPoc2(
      ctx(lm, { langs: 'en,ja', lengths: 'short', reps: '1', idleMs: '0', examplePairs: 'en>ja' }),
    )) as Json;
    expect(r.summary.map((s: Json) => s.key)).toEqual(['en/short', 'ja/short']);
    expect(r.exampleSummary.attempted).toBe(1);
    expect(r.settings.timeoutSec).toBe(180);
  });
});

/** SpeechRecognition mock: calls `script` on start(). */
function recCtor(
  script: (rec: SpeechRecognitionLike) => void,
  statics: Partial<SpeechRecognitionCtor> = {},
): SpeechRecognitionCtor {
  class Rec extends EventTarget {
    lang = '';
    continuous = false;
    interimResults = false;
    maxAlternatives = 1;
    onresult: SpeechRecognitionLike['onresult'] = null;
    onerror: SpeechRecognitionLike['onerror'] = null;
    onend: SpeechRecognitionLike['onend'] = null;
    onstart: SpeechRecognitionLike['onstart'] = null;
    onaudiostart: SpeechRecognitionLike['onaudiostart'] = null;
    onspeechstart: SpeechRecognitionLike['onspeechstart'] = null;
    start() {
      queueMicrotask(() => script(this as unknown as SpeechRecognitionLike));
    }
    stop() {}
    abort() {
      this.onend?.();
    }
  }
  Object.defineProperty(Rec.prototype, 'processLocally', { value: false, writable: true });
  return Object.assign(Rec, statics) as unknown as SpeechRecognitionCtor;
}

const sayHello = (rec: SpeechRecognitionLike) => {
  rec.onstart?.();
  rec.onresult?.({
    resultIndex: 0,
    results: {
      length: 1,
      0: { isFinal: true, length: 1, 0: { transcript: 'hi', confidence: 0.8 } },
    },
  });
  rec.onend?.();
};

/**
 * Fake reading display (like main.ts: a new stop controller per display). Records what is shown
 * and whether it is open while recognizing. `pressStopWhenListening` simulates the user pressing
 * "終了" as soon as the button becomes enabled (when the recognizer starts listening).
 */
function fakeReading(opts: { pressStopWhenListening?: boolean } = {}) {
  const shown: ReadingCueOptions[] = [];
  const listening: number[] = [];
  let open = false;
  const openDuringRecognition: boolean[] = [];
  return {
    shown,
    listening,
    openDuringRecognition,
    /** wraps a recognition script to record whether the display was open at that time */
    script: (inner: (rec: SpeechRecognitionLike) => void) => (rec: SpeechRecognitionLike) => {
      openDuringRecognition.push(open);
      inner(rec);
    },
    showReading: (cue: ReadingCueOptions): ReadingCue => {
      const stop = new AbortController();
      shown.push(cue);
      open = true;
      return {
        stopSignal: stop.signal,
        listening: (ms) => {
          listening.push(ms);
          if (opts.pressStopWhenListening) stop.abort();
        },
        close: () => {
          open = false;
        },
      };
    },
    isOpen: () => open,
  };
}

/** Recognizer that only ends when stop() is called (the user must press "終了"). */
const untilStopped =
  (stopped: string[]) =>
  (rec: SpeechRecognitionLike): void => {
    rec.stop = () => {
      stopped.push(rec.lang);
      rec.onresult?.({
        resultIndex: 0,
        results: {
          length: 1,
          0: { isFinal: true, length: 1, 0: { transcript: 'x', confidence: 1 } },
        },
      });
      rec.onend?.();
    };
    rec.onstart?.();
  };

describe('reading display (U1)', () => {
  it('PoC-3 keeps the sentence on screen while recognizing, then closes it', async () => {
    const view = fakeReading();
    const ctor = recCtor(view.script(sayHello), { available: async () => 'available' });
    await runPoc3(
      ctx(
        undefined,
        { testLocales: 'ja-JP' },
        { recognition: { ctor, name: 'SpeechRecognition' }, showReading: view.showReading },
      ),
    );
    expect(view.shown.map((c) => [c.text, c.lang])).toEqual([
      ['今日はとてもいい天気ですね。', 'ja-JP'],
      ['今日はとてもいい天気ですね。', 'ja-JP'],
    ]);
    expect(view.shown.map((c) => c.note)).toEqual(['端末内認識', 'クラウド認識']);
    expect(view.openDuringRecognition).toEqual([true, true]);
    expect(view.listening).toEqual([15000, 15000]);
    expect(view.isOpen()).toBe(false);
  });

  it('PoC-7 shows each sentence while recognizing and "終了" stops every sentence', async () => {
    const view = fakeReading({ pressStopWhenListening: true });
    const stopped: string[] = [];
    const ctor = recCtor(view.script(untilStopped(stopped)));
    const r = (await runPoc7(
      ctx(
        undefined,
        {},
        { recognition: { ctor, name: 'SpeechRecognition' }, showReading: view.showReading },
      ),
    )) as Json;
    expect(view.shown.map((c) => c.text)).toEqual(JA_SENTENCES.map((s) => s.sentence));
    expect(view.openDuringRecognition.every(Boolean)).toBe(true);
    // a fresh "終了" per sentence: all 6 recognitions are stopped by the user and keep a result
    expect(stopped).toHaveLength(JA_SENTENCES.length);
    expect(r.items.map((i: Json) => i.alternatives.length)).toEqual(JA_SENTENCES.map(() => 1));
    expect(r.items.every((i: Json) => i.timedOut === false)).toBe(true);
    expect(view.isOpen()).toBe(false);
  });

  it('PoC-6 shows the sentence during both recordings', async () => {
    class FakeRecorder extends EventTarget {
      mimeType = 'audio/webm';
      state: 'inactive' | 'recording' = 'inactive';
      ondataavailable: ((e: { data: Blob }) => void) | null = null;
      start() {
        this.state = 'recording';
      }
      stop() {
        this.state = 'inactive';
        queueMicrotask(() => this.dispatchEvent(new Event('stop')));
      }
    }
    vi.stubGlobal('MediaRecorder', FakeRecorder);
    const track = { label: '', getSettings: () => ({}), stop: () => {} };
    vi.stubGlobal('navigator', {
      mediaDevices: {
        getUserMedia: async () => ({ getAudioTracks: () => [track], getTracks: () => [track] }),
      },
    });
    const view = fakeReading({ pressStopWhenListening: true });
    const stopped: string[] = [];
    const ctor = recCtor(view.script(untilStopped(stopped)));
    const r = (await runPoc6(
      ctx(
        undefined,
        { locale: 'en-US' },
        { recognition: { ctor, name: 'SpeechRecognition' }, showReading: view.showReading },
      ),
    )) as Json;
    expect(view.shown.map((c) => [c.text, c.lang])).toEqual([
      ['The quick brown fox jumps over the lazy dog.', 'en-US'],
      ['The quick brown fox jumps over the lazy dog.', 'en-US'],
    ]);
    expect(view.openDuringRecognition).toEqual([true, true]);
    expect(stopped).toEqual(['en-US', 'en-US']);
    expect(r.separateMic.recognition.alternatives).toHaveLength(1);
    expect(r.sharedTrack.recognition.alternatives).toHaveLength(1);
    expect(view.isOpen()).toBe(false);
  });

  it('records the PoC as aborted (not skipped) when "中断" closes the instruction', async () => {
    const ac = new AbortController();
    const ctor = recCtor(sayHello);
    const c = ctx(
      undefined,
      {},
      {
        recognition: { ctor, name: 'SpeechRecognition' },
        signal: ac.signal,
        // "中断" aborts the run and closes the prompt with false
        waitForUser: async () => {
          ac.abort(new DOMException('aborted by user', 'AbortError'));
          return false;
        },
      },
    );
    await expect(runPoc7(c)).rejects.toMatchObject({ name: 'AbortError' });
  });

  it('closes the display even when recognition throws', async () => {
    const view = fakeReading();
    await expect(
      withReadingCue({ showReading: view.showReading }, { text: 'a', lang: 'en' }, async () => {
        throw new Error('boom');
      }),
    ).rejects.toThrow('boom');
    expect(view.isOpen()).toBe(false);
  });
});

describe('PoC-3', () => {
  it('localSkipReason', () => {
    const full = { processLocallyProperty: true, staticAvailable: true };
    expect(localSkipReason(full, 'available')).toBeNull();
    expect(localSkipReason(full, 'downloading')).toMatch(/downloading/);
    expect(localSkipReason(full, 'unavailable')).toMatch(/"unavailable"/);
    expect(localSkipReason({ ...full, staticAvailable: false }, undefined)).toMatch(
      /available\(\) not exposed/,
    );
    expect(localSkipReason({ ...full, processLocallyProperty: false }, 'available')).toMatch(
      /not supported/,
    );
  });

  it('does not install when the user declines, and skips the local test', async () => {
    const install = vi.fn(async () => true);
    const ctor = recCtor(sayHello, { available: async () => 'downloadable', install });
    const c = ctx(
      undefined,
      { testLocales: 'ja-JP' },
      {
        recognition: { ctor, name: 'SpeechRecognition' },
        waitForUser: async (m) => !m.includes('インストール'),
      },
    );
    const r = (await runPoc3(c)) as Json;
    expect(install).not.toHaveBeenCalled();
    const t = r.tests[0];
    expect(t.install).toBe('skipped by user');
    expect(t.local).toMatch(/^skipped: local availability is "downloadable"/);
    expect(t.cloud.alternatives).toEqual([{ transcript: 'hi', confidence: 0.8 }]);
    expect(c.partials.length).toBeGreaterThan(0);
  });

  it('installs on confirmation and runs the local test when available', async () => {
    let installed = false;
    const ctor = recCtor(sayHello, {
      available: async () => (installed ? 'available' : 'downloadable'),
      install: async () => {
        installed = true;
        return true;
      },
    });
    const r = (await runPoc3(
      ctx(
        undefined,
        { testLocales: 'en-US' },
        { recognition: { ctor, name: 'SpeechRecognition' } },
      ),
    )) as Json;
    expect(r.tests[0].install.ok).toBe(true);
    expect(r.tests[0].local.processLocally).toBe(true);
  });
});

describe('PoC-4', () => {
  it('segments Japanese with BudouX into phrase units', () => {
    const r = segmentJapanese('今日はとても良い天気です。') as Json;
    expect(r.budoux.segments).toContain('|');
    expect(r.budoux.count).toBeLessThan(r.intlWord.count);
    expect(r.intlWordAttached.punctuationOnly).toBe(0);
    expect(r.intlWord.punctuationOnly).toBe(1);
  });
  it('attachPunctuation / singleChar ignores punctuation', () => {
    expect(attachPunctuation(['今日', 'は', '、', '晴れ', '。'])).toEqual([
      '今日',
      'は、',
      '晴れ。',
    ]);
    expect(attachPunctuation(['。', 'a'])).toEqual(['。', 'a']);
    const s = segmentStats(['今日', 'は', '、']) as Json;
    expect(s.singleChar).toBe(1);
    expect(s.punctuationOnly).toBe(1);
  });
});

describe('PoC-6', () => {
  class FakeRecorder extends EventTarget {
    static instances: FakeRecorder[] = [];
    mimeType = 'audio/webm;codecs=opus';
    state: 'inactive' | 'recording' = 'inactive';
    ondataavailable: ((e: { data: Blob }) => void) | null = null;
    constructor() {
      super();
      FakeRecorder.instances.push(this);
    }
    start() {
      this.state = 'recording';
      this.ondataavailable?.({ data: new Blob(['abc']) });
    }
    stop() {
      this.state = 'inactive';
      this.ondataavailable?.({ data: new Blob(['de']) });
      queueMicrotask(() => this.dispatchEvent(new Event('stop')));
    }
  }

  it('recordWhile stops the recorder and reports bytes even without Web Audio', async () => {
    vi.stubGlobal('MediaRecorder', FakeRecorder);
    const outcome = {
      lang: 'ja-JP',
      processLocally: false as const,
      alternatives: [],
      timedOut: false as const,
      events: [],
      durationMs: 1,
    };
    const r = await recordWhile({} as MediaStream, async () => outcome, steppingClock(1));
    expect(FakeRecorder.instances.at(-1)?.state).toBe('inactive');
    expect(r.recorder.bytes).toBe(5);
    expect(r.recorder.chunks).toBe(2);
    expect(r.recorder.liveLevels).toHaveProperty('error');
    expect(r.recorder.recordedLevels).toHaveProperty('error');
    expect(r.recognition).toBe(outcome);
  });

  it('trackInfo hides the device label and ids by default', () => {
    const track = {
      label: "Taro's AirPods",
      getSettings: () => ({ deviceId: 'abc', groupId: 'g', sampleRate: 48000 }),
    };
    expect(trackInfo(track, false)).toEqual({ label: '(hidden)', settings: { sampleRate: 48000 } });
    expect(trackInfo(track, true)?.label).toBe("Taro's AirPods");
    expect(trackInfo(undefined, false)).toBeNull();
  });
});

describe('PoC-7', () => {
  const alt = (kind: 'exact' | 'reading' | 'mismatch', textRate: number) => ({
    transcript: kind,
    confidence: 0.5,
    kind,
    textRate,
    readingRate: 0,
  });
  it('bestAlternative prefers exact, then reading, then higher rate', () => {
    expect(bestAlternative([alt('mismatch', 0.9), alt('reading', 0.2)])?.kind).toBe('reading');
    expect(bestAlternative([alt('mismatch', 0.3), alt('mismatch', 0.8)])?.textRate).toBe(0.8);
    expect(bestAlternative([])).toBeNull();
  });
  it('tally counts kinds and missing results', () => {
    expect(tally(['exact', 'reading', null, 'exact'])).toEqual({
      exact: 2,
      reading: 1,
      mismatch: 0,
      noResult: 1,
    });
  });
});

describe('run-all order', () => {
  it('runs interactive PoCs first, then PoC-2, then PoC-4', () => {
    expect(RUN_ALL_ORDER).toEqual(['poc1', 'poc3', 'poc5', 'poc6', 'poc7', 'poc2', 'poc4']);
    expect(orderForRunAll(new Set(['poc4', 'poc2', 'poc3']))).toEqual(['poc3', 'poc2', 'poc4']);
  });
});
