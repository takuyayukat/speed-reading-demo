import { describe, expect, it } from 'vitest';
import { schemaKind } from '../core/test-helpers';
import { createMockLM, promptText } from '../shared/testing/mock-lm';
import { DEFAULT_SETTINGS, SETTINGS_KEY, type Settings } from './settings';
import { createTrainer, type TrainerDeps, type TrainerState } from './trainer';

const flush = async (n = 20) => {
  for (let i = 0; i < n; i += 1) await new Promise((r) => setTimeout(r, 0));
};
const never = <T>() => new Promise<T>(() => {});

const PASSAGE = {
  title: 'Lanterns',
  paragraphs: ['Mia sold 12 lanterns on Monday. Tom bought 3 red lamps on Friday.'],
};
const EVIDENCE = ['Mia sold 12 lanterns on Monday.', 'Tom bought 3 red lamps on Friday.'];

let serial = 0;
/** n new questions (a refill never repeats an accepted one) */
function questions(n: number) {
  return Array.from({ length: n }, (_, i) => {
    serial += 1;
    return {
      question: `Question ${serial}?`,
      correct: `RIGHT ${serial}`,
      distractors: [`wrong a${serial}`, `wrong b${serial}`, `wrong c${serial}`],
      evidence: EVIDENCE[i % 2],
    };
  });
}

/** Answers right by finding the RIGHT choice, except the first `wrongCount` questions. */
function solve(text: string, wrongCount: number): number[] {
  return text
    .split(/^Q\d+\. /m)
    .slice(1)
    .map((b, i) => {
      const wrong = i < wrongCount;
      const choices = b
        .split('\n')
        .map((l) => /^\s*(\d)\) (.*)$/.exec(l)?.[2])
        .filter((c): c is string => c !== undefined);
      const right = choices.findIndex((c) => c.startsWith('RIGHT'));
      return wrong ? (right + 1) % 4 : right;
    });
}

interface Script {
  /** 'foreign-once': the first passage has Hangul (rejected, retried) */
  passage?: 'ok' | 'hang' | 'broken' | 'foreign-once';
  /** solve calls answered wrong before answering right */
  wrongSolves?: number;
  /** wrong answers per solve call (overrides wrongSolves); later calls are all right */
  wrongPerCall?: number[];
  /** passage responses by call number (1-based); default PASSAGE */
  passages?: (call: number) => string | Promise<string>;
  ignoreSignal?: boolean;
}

function scriptedLM(script: Script = {}) {
  let wrong = script.wrongSolves ?? 0;
  let solveCall = 0;
  let passageCall = 0;
  return createMockLM({
    ignoreSignal: script.ignoreSignal,
    respond: (input, options) => {
      const kind = schemaKind(options);
      if (kind === 'passage') {
        passageCall += 1;
        if (script.passages) return script.passages(passageCall);
        if (script.passage === 'hang') return never<string>();
        if (script.passage === 'broken') return 'not json';
        if (script.passage === 'foreign-once' && passageCall === 1) {
          return JSON.stringify({ title: '등불', paragraphs: ['미아는 등불을 팔았다.'] });
        }
        return JSON.stringify(PASSAGE);
      }
      if (kind === 'questions') {
        const schema = options?.responseConstraint as
          | { properties: { questions: { minItems: number } } }
          | undefined;
        const n = schema?.properties.questions.minItems ?? 5;
        return JSON.stringify({ questions: questions(n) });
      }
      if (kind === 'answers') {
        solveCall += 1;
        let count = 0;
        if (script.wrongPerCall) count = script.wrongPerCall[solveCall - 1] ?? 0;
        else if (wrong > 0) {
          wrong -= 1;
          count = Number.POSITIVE_INFINITY;
        }
        return JSON.stringify({ answers: solve(promptText(input), count) });
      }
      throw new Error(`unexpected ${kind}`);
    },
  });
}

/** A FrameClock driven by the test. */
function fakeClock() {
  let t = 0;
  let next = 1;
  const frames = new Map<number, (time: number) => void>();
  return {
    now: () => t,
    requestFrame(cb: (time: number) => void) {
      const id = next++;
      frames.set(id, cb);
      return id;
    },
    cancelFrame(id: number) {
      frames.delete(id);
    },
    /** advances `ms` in 16 ms frames */
    run(ms: number) {
      const end = t + ms;
      while (t < end) {
        t += 16;
        const due = [...frames.entries()];
        frames.clear();
        for (const [, cb] of due) cb(t);
      }
    },
  };
}

function memoryStore() {
  const data = new Map<string, string>();
  return {
    data,
    getItem: (k: string) => data.get(k) ?? null,
    setItem: (k: string, v: string) => {
      data.set(k, v);
    },
  };
}

function setup(
  script: Script = {},
  settings: Partial<Settings> = {},
  extra: Partial<TrainerDeps> = {},
) {
  const lm = scriptedLM(script);
  const clock = fakeClock();
  const store = memoryStore();
  const states: TrainerState[] = [];
  const trainer = createTrainer({
    lm,
    clock,
    store,
    uiLang: 'en',
    rng: () => 0.3,
    onChange: (s) => states.push(structuredClone(s)),
    ...extra,
  });
  trainer.setLanguages(['en', 'ja']);
  trainer.updateSettings({ ...settings });
  return { lm, clock, store, states, trainer };
}

describe('trainer: the whole flow', () => {
  it('settings -> generating -> reading -> questions -> result', async () => {
    const { trainer, clock, states } = setup({}, { lang: 'en' });
    expect(trainer.state.screen).toBe('settings');
    trainer.start();
    expect(trainer.state.screen).toBe('generating');
    expect(trainer.state.generation.step).toBe('passage');
    await flush();
    // the passage streamed in and the reading screen is ready to start
    expect(states.some((s) => s.generation.partial !== null)).toBe(true);
    expect(trainer.state.screen).toBe('reading');
    expect(trainer.state.reading.state).toBe('idle');
    expect(trainer.state.passage?.title).toBe('Lanterns');
    expect(trainer.state.reading.total).toBeGreaterThan(5);

    trainer.play();
    expect(trainer.state.reading.state).toBe('playing');
    expect(trainer.state.reading.unit?.text).toBe('Mia');
    clock.run(60_000);
    await flush();
    expect(trainer.state.screen).toBe('questions');
    expect(trainer.state.reading.elapsedMs).toBeGreaterThan(0);
    expect(trainer.state.questions.status).toBe('ready');
    expect(trainer.state.questions.list).toHaveLength(5);

    trainer.state.questions.list.forEach((q, i) => {
      trainer.answer(i, i === 0 ? (q.answerIndex + 1) % 4 : q.answerIndex);
    });
    trainer.submit();
    expect(trainer.state.screen).toBe('result');
    expect(trainer.state.result?.correctCount).toBe(4);
    expect(trainer.state.result?.total).toBe(5);
    expect(trainer.state.result?.speedUnit).toBe('wpm');
    expect(trainer.state.result?.measuredSpeed).toBeGreaterThan(0);
  });

  it('shows "preparing questions" when reading ends before they are ready', async () => {
    let release: (() => void) | undefined;
    const gate = new Promise<void>((r) => {
      release = r;
    });
    const lm = scriptedLM();
    const slow = {
      availability: lm.availability,
      async create(o?: LanguageModelCreateOptions) {
        const s = await lm.create(o);
        return {
          ...s,
          destroy: s.destroy,
          promptStreaming: s.promptStreaming.bind(s),
          async prompt(i: LanguageModelPrompt, po?: LanguageModelPromptOptions) {
            await gate;
            return s.prompt(i, po);
          },
        };
      },
    };
    const { trainer, clock } = setup({}, { lang: 'en' }, { lm: slow });
    trainer.start();
    await flush();
    trainer.play();
    clock.run(60_000);
    await flush();
    expect(trainer.state.screen).toBe('questions');
    expect(trainer.state.questions.status).toBe('waiting');
    release?.();
    await flush(60);
    expect(trainer.state.questions.status).toBe('ready');
  });

  it('"generate everything first" stays on the generating screen until the questions are ready', async () => {
    const { trainer, states } = setup({}, { lang: 'en', generateAllFirst: true });
    trainer.start();
    await flush(60);
    const steps = states.filter((s) => s.screen === 'generating').map((s) => s.generation.step);
    expect(steps).toContain('questions');
    expect(steps).toContain('verify');
    expect(trainer.state.screen).toBe('reading');
    expect(trainer.state.questions.status).toBe('ready');
  });
});

describe('trainer: insufficient questions', () => {
  it('offers to regenerate only the questions', async () => {
    // every check in the first set fails (7 rounds) -> insufficient; then the solver is right
    const { trainer, clock } = setup({ wrongSolves: 7 }, { lang: 'en' });
    trainer.start();
    await flush();
    trainer.play();
    clock.run(60_000);
    await flush(80);
    expect(trainer.state.questions.status).toBe('insufficient');
    const passage = trainer.state.passage;
    trainer.regenerateQuestions();
    expect(trainer.state.questions.status).toBe('waiting');
    await flush(60);
    expect(trainer.state.questions.status).toBe('ready');
    expect(trainer.state.passage).toEqual(passage);
    expect(trainer.debugInfo()?.stats.run).toBe(2);
  });

  it('"new passage" starts a new exercise with the same settings', async () => {
    const { trainer, clock, lm } = setup({ wrongSolves: 7 }, { lang: 'en' });
    trainer.start();
    await flush();
    trainer.play();
    clock.run(60_000);
    await flush(80);
    const before = lm.calls.create.length;
    trainer.newPassage();
    expect(trainer.state.screen).toBe('generating');
    await flush();
    expect(trainer.state.screen).toBe('reading');
    expect(lm.calls.create.length).toBeGreaterThan(before);
  });
});

describe('trainer: cancel and errors', () => {
  it('cancel during generation goes back to the settings and destroys the session', async () => {
    const { trainer, lm } = setup({ passage: 'hang' }, { lang: 'en' });
    trainer.start();
    await flush();
    trainer.cancel();
    expect(trainer.state.screen).toBe('settings');
    expect(trainer.state.notice).toEqual({ kind: 'aborted' });
    await flush();
    expect(lm.calls.destroy).toBeGreaterThan(0);
    // nothing from the cancelled run changes the screen afterwards
    expect(trainer.state.screen).toBe('settings');
  });

  it('a failed passage goes back to the settings with the error', async () => {
    const { trainer } = setup({ passage: 'broken' }, { lang: 'en' });
    trainer.start();
    await flush(40);
    expect(trainer.state.screen).toBe('settings');
    expect(trainer.state.notice).toEqual({ kind: 'error', error: 'GenerationError' });
  });

  it('cannot start without a language', () => {
    const { trainer } = setup();
    trainer.setLanguages([]);
    trainer.start();
    expect(trainer.state.screen).toBe('settings');
  });
});

describe('trainer: reading controls and settings', () => {
  it('pause, back and speed changes; the new speed is saved', async () => {
    const { trainer, clock, store } = setup({}, { lang: 'en' });
    trainer.start();
    await flush();
    trainer.play();
    clock.run(1500);
    trainer.togglePause();
    expect(trainer.state.reading.state).toBe('paused');
    const index = trainer.state.reading.index;
    expect(index).toBeGreaterThan(0);
    trainer.back();
    expect(trainer.state.reading.index).toBe(0);
    trainer.adjustSpeed(1);
    expect(trainer.state.reading.speed).toBe(275);
    expect(JSON.parse(store.data.get(SETTINGS_KEY) ?? '{}').speed.wpm).toBe(275);
    trainer.togglePause();
    expect(trainer.state.reading.state).toBe('playing');
    trainer.pause();
    expect(trainer.state.reading.state).toBe('paused');
  });

  it('updateSettings saves to sr:settings and resolves the language', () => {
    const { trainer, store } = setup();
    expect(trainer.state.settings.lang).toBe('en');
    trainer.updateSettings({ lang: 'ja', unit: { kind: 'chars', n: 6 } });
    const saved = JSON.parse(store.data.get(SETTINGS_KEY) ?? '{}');
    expect(saved.lang).toBe('ja');
    expect(saved.unit).toEqual({ kind: 'chars', n: 6 });
    trainer.updateSettings({ lang: 'ko' });
    expect(trainer.state.settings.lang).toBe('ja');
  });

  it('read again: the same passage and questions from the start', async () => {
    const { trainer, clock } = setup({}, { lang: 'en' });
    trainer.start();
    await flush();
    trainer.play();
    clock.run(60_000);
    await flush(40);
    trainer.state.questions.list.forEach((q, i) => {
      trainer.answer(i, q.answerIndex);
    });
    trainer.submit();
    trainer.readAgain();
    expect(trainer.state.screen).toBe('reading');
    expect(trainer.state.reading.state).toBe('idle');
    expect(trainer.state.questions.answers.every((a) => a === null)).toBe(true);
    expect(trainer.state.questions.status).toBe('ready');
  });

  it('debugInfo has the settings, the pipeline stats and the pass rate', async () => {
    const { trainer, clock } = setup({ wrongSolves: 1 }, { lang: 'en' });
    expect(trainer.debugInfo()).toBeNull();
    trainer.start();
    await flush();
    trainer.play();
    clock.run(60_000);
    await flush(40);
    const info = trainer.debugInfo();
    expect(info?.settings.lang).toBe('en');
    expect(info?.stats.attempts).toBe(2);
    expect(info?.requested).toBe(10);
    expect(info?.passRate).toBe(0.5);
    expect(info?.reading.elapsedMs).toBeGreaterThan(0);
    expect(() => JSON.stringify(info)).not.toThrow();
  });

  it('defaults come from DEFAULT_SETTINGS', () => {
    const { trainer } = setup();
    expect(trainer.state.settings.category).toBe(DEFAULT_SETTINGS.category);
  });

  it('debugInfo reports the units skipped by frame drops', async () => {
    const { trainer, clock } = setup({}, { lang: 'en' });
    trainer.start();
    await flush();
    trainer.play();
    clock.run(60_000);
    await flush(40);
    expect(trainer.debugInfo()?.reading.skippedUnits).toBe(0);
  });
});

describe('trainer: generation progress (review S3 / nit)', () => {
  it('reports the length so far and the target instead of relying on the text', async () => {
    const { trainer, states } = setup({}, { lang: 'en', length: 'short' });
    trainer.start();
    await flush();
    const progress = states
      .filter((s) => s.screen === 'generating' && s.generation.progress !== null)
      .map((s) => s.generation.progress);
    expect(progress.length).toBeGreaterThan(0);
    // en "short" is about 200 words; the mock passage has 13 words in 1 paragraph
    expect(progress.at(-1)).toEqual({ count: 13, target: 200, unit: 'words', paragraphs: 1 });
  });

  it('clears the streamed passage when the passage is retried', async () => {
    const { trainer, states } = setup({ passage: 'foreign-once' }, { lang: 'en' });
    trainer.start();
    await flush(40);
    const retry = states.find((s) => s.generation.retries === 1);
    expect(retry?.generation.partial).toBeNull();
    expect(retry?.generation.progress).toBeNull();
    expect(trainer.state.passage?.title).toBe('Lanterns');
  });
});

describe('trainer: generate everything first + insufficient (review S4)', () => {
  it('asks before reading, and reads after the questions were recreated', async () => {
    const { trainer } = setup({ wrongSolves: 7 }, { lang: 'en', generateAllFirst: true });
    trainer.start();
    await flush(80);
    expect(trainer.state.screen).toBe('questions');
    expect(trainer.state.questions.status).toBe('insufficient');
    expect(trainer.state.reading.elapsedMs).toBeNull();
    expect(trainer.state.passage?.title).toBe('Lanterns');
    trainer.regenerateQuestions();
    expect(trainer.state.questions.status).toBe('waiting');
    await flush(60);
    expect(trainer.state.screen).toBe('reading');
    expect(trainer.state.reading.state).toBe('idle');
    expect(trainer.state.questions.status).toBe('ready');
  });
});

describe('trainer: a run replaced by a newer one (review S10)', () => {
  it('ignores the stages and the passage of the replaced run', async () => {
    let release: (() => void) | undefined;
    const gate = new Promise<void>((r) => {
      release = r;
    });
    const OLD = { title: 'OLD', paragraphs: ['Old text that should never be shown at all.'] };
    const { trainer, states } = setup(
      {
        ignoreSignal: true,
        passages: async (call) => {
          if (call === 1) {
            await gate;
            return JSON.stringify(OLD);
          }
          return JSON.stringify(PASSAGE);
        },
      },
      { lang: 'en' },
    );
    trainer.start();
    await flush();
    trainer.newPassage();
    await flush();
    expect(trainer.state.screen).toBe('reading');
    expect(trainer.state.passage?.title).toBe('Lanterns');
    const mark = states.length;
    release?.();
    await flush(40);
    expect(trainer.state.passage?.title).toBe('Lanterns');
    expect(trainer.state.screen).toBe('reading');
    expect(trainer.state.notice).toBeNull();
    expect(states.slice(mark).some((s) => s.generation.partial?.title === 'OLD')).toBe(false);
  });
});

describe('trainer: counters are reset for a new question set (review nit)', () => {
  it('regenerateQuestions starts again from 0 / 5', async () => {
    // first set: 2 valid, then every check fails -> insufficient with 2
    const { trainer, clock } = setup(
      { wrongPerCall: [3, 5, 5, 5, 5, 5, 5] },
      { lang: 'en', generateAllFirst: false },
    );
    trainer.start();
    await flush();
    trainer.play();
    clock.run(60_000);
    await flush(80);
    expect(trainer.state.questions.status).toBe('insufficient');
    expect(trainer.state.generation.valid).toBe(2);
    trainer.regenerateQuestions();
    expect(trainer.state.questions).toMatchObject({ valid: 0, target: 5, status: 'waiting' });
    expect(trainer.state.generation).toMatchObject({ valid: 0, target: 5 });
  });
});

describe('trainer: reading again (review nit)', () => {
  it('marks a result of a second reading as a re-read', async () => {
    const { trainer, clock } = setup({}, { lang: 'en' });
    trainer.start();
    await flush();
    trainer.play();
    clock.run(60_000);
    await flush(40);
    trainer.submit();
    expect(trainer.state.reread).toBe(false);
    trainer.readAgain();
    trainer.play();
    clock.run(60_000);
    trainer.submit();
    expect(trainer.state.screen).toBe('result');
    expect(trainer.state.reread).toBe(true);
    trainer.newPassage();
    expect(trainer.state.reread).toBe(false);
  });
});

describe('trainer: speed matches the setting (§4.2, 2026-12-11)', () => {
  it('the measured speed is the set speed when read without pauses', async () => {
    const { trainer, clock } = setup({}, { lang: 'en', speed: { wpm: 1000, cpm: 1572 } });
    trainer.start();
    await flush();
    trainer.play();
    clock.run(60_000);
    await flush(40);
    trainer.state.questions.list.forEach((q, i) => {
      trainer.answer(i, q.answerIndex);
    });
    trainer.submit();
    const measured = trainer.state.result?.measuredSpeed ?? 0;
    // 16 ms frames: the last unit ends up to one frame late
    expect(Math.abs(measured - 1000) / 1000).toBeLessThan(0.03);
  });
});

describe('trainer: placement (§4.3, 2026-12-11)', () => {
  it('in place by default: the layout is the units, the range is the current unit', async () => {
    const { trainer } = setup({}, { lang: 'en' });
    trainer.start();
    await flush();
    const r = trainer.state.reading;
    expect(r.placement).toBe('inplace');
    expect(r.surround).toBe('dim');
    expect(r.focusLetter).toBe(false);
    expect(r.layout.map((u) => u.text).slice(0, 3)).toEqual(['Mia', 'sold', '12']);
    expect(r.range).toBeNull();
    trainer.play();
    expect(trainer.state.reading.range).toEqual([0, 1]);
  });

  it('N words in place: one span per unit', async () => {
    const { trainer } = setup({}, { lang: 'en', unit: { kind: 'words', n: 3 } });
    trainer.start();
    await flush();
    expect(trainer.state.reading.layout[0]?.text).toBe('Mia sold 12');
    trainer.play();
    expect(trainer.state.reading.range).toEqual([0, 1]);
  });

  it('centered: the focus letter for one English word at a time, as before', async () => {
    const { trainer } = setup({}, { lang: 'en', placement: 'center', surround: 'hidden' });
    trainer.start();
    await flush();
    expect(trainer.state.reading).toMatchObject({
      placement: 'center',
      surround: 'hidden',
      focusLetter: true,
    });
    trainer.play();
    expect(trainer.state.reading.unit?.text).toBe('Mia');
  });

  it('1 line: waits for the layout, then plays the lines; a new layout keeps the place', async () => {
    const { trainer, clock } = setup({}, { lang: 'en', unit: { kind: 'line', n: 1 } });
    trainer.start();
    await flush();
    const r = trainer.state.reading;
    expect(r.lineUnits).toBe(true);
    expect(r.layout).toHaveLength(13); // one span per word
    trainer.play(); // no lines yet
    expect(trainer.state.reading.state).toBe('idle');

    // "Mia sold 12 lanterns | on Monday. Tom bought | 3 red lamps on Friday."
    trainer.setLines([0, 4, 8]);
    expect(trainer.state.reading.total).toBe(3);
    trainer.play();
    expect(trainer.state.reading.unit?.text).toBe('Mia sold 12 lanterns');
    expect(trainer.state.reading.range).toEqual([0, 4]);
    while (trainer.state.reading.index < 1) clock.run(16);
    expect(trainer.state.reading.range).toEqual([4, 8]);

    // resized: 2 words per line. The line with the first word of the current one is shown.
    trainer.setLines([0, 2, 4, 6, 8, 10, 12]);
    expect(trainer.state.reading.total).toBe(7);
    expect(trainer.state.reading.index).toBe(2);
    expect(trainer.state.reading.range).toEqual([4, 6]);
    expect(trainer.state.reading.state).toBe('playing');
    clock.run(60_000);
    await flush(40);
    expect(trainer.state.screen).toBe('questions');
  });

  it('1 line: ↑↓ change the speed before the layout is known (review nit 2)', async () => {
    const { trainer, store } = setup({}, { lang: 'en', unit: { kind: 'line', n: 1 } });
    trainer.start();
    await flush();
    trainer.adjustSpeed(1);
    expect(trainer.state.reading.speed).toBe(275);
    expect(JSON.parse(store.data.get(SETTINGS_KEY) ?? '{}').speed.wpm).toBe(275);
    trainer.adjustSpeed(-1);
    trainer.adjustSpeed(-1);
    expect(trainer.state.reading.speed).toBe(223); // 275 -> 248 -> 223
    trainer.setLines([0, 4, 8]);
    expect(trainer.state.reading.speed).toBe(223);
    trainer.adjustSpeed(1);
    expect(trainer.state.reading.speed).toBe(245);
  });

  it('1 line is not available centered: it falls back to one word', () => {
    const { trainer } = setup({}, { unit: { kind: 'line', n: 1 } });
    expect(trainer.state.settings.unit.kind).toBe('line');
    trainer.updateSettings({ placement: 'center' });
    expect(trainer.state.settings.unit).toEqual(DEFAULT_SETTINGS.unit);
  });
});
