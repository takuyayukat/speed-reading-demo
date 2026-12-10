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

function questions(n: number) {
  return Array.from({ length: n }, (_, i) => ({
    question: `Question ${i + 1}?`,
    correct: `RIGHT ${i + 1}`,
    distractors: [`wrong a${i}`, `wrong b${i}`, `wrong c${i}`],
    evidence: EVIDENCE[i % 2],
  }));
}

/** Answers right (or wrong while `wrong()` says so) by finding the RIGHT choice. */
function solve(text: string, wrong: boolean): number[] {
  return text
    .split(/^Q\d+\. /m)
    .slice(1)
    .map((b) => {
      const choices = b
        .split('\n')
        .map((l) => /^\s*(\d)\) (.*)$/.exec(l)?.[2])
        .filter((c): c is string => c !== undefined);
      const right = choices.findIndex((c) => c.startsWith('RIGHT'));
      return wrong ? (right + 1) % 4 : right;
    });
}

interface Script {
  passage?: 'ok' | 'hang' | 'broken';
  /** solve calls answered wrong before answering right */
  wrongSolves?: number;
}

function scriptedLM(script: Script = {}) {
  let wrong = script.wrongSolves ?? 0;
  return createMockLM({
    respond: (input, options) => {
      const kind = schemaKind(options);
      if (kind === 'passage') {
        if (script.passage === 'hang') return never<string>();
        if (script.passage === 'broken') return 'not json';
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
        const w = wrong > 0;
        if (w) wrong -= 1;
        return JSON.stringify({ answers: solve(promptText(input), w) });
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
});
