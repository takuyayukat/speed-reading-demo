import { describe, expect, it } from 'vitest';
import type { LMStatic } from '../lib/ai';
import { createMockLM, promptText, steppingClock } from '../lib/testing/mock-lm';
import { runPoc1 } from './poc1';
import { checkQuestions, runExercise, summarizeRuns, targetLength } from './poc2';
import { segmentJapanese } from './poc4';
import { bestAlternative, tally } from './poc7';
import type { PocContext } from './types';

/** PoC results are free-form JSON; tests read them by path. */
// biome-ignore lint/suspicious/noExplicitAny: deep access into free-form JSON results in tests
type Json = Record<string, any>;

function ctx(lm: LMStatic | undefined, options: Record<string, string> = {}): PocContext {
  return {
    log: () => {},
    waitForUser: async () => true,
    signal: new AbortController().signal,
    now: steppingClock(1),
    lm,
    recognition: undefined,
    options,
    shared: { passages: [] },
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

/** Mock that answers based on the prompt / schema. */
function generatorLM(opts: { answers?: number[]; availability?: Availability } = {}) {
  return createMockLM({
    availability: (o) =>
      o?.expectedInputs?.some((x) => x.type !== 'text')
        ? 'unavailable'
        : (opts.availability ?? 'available'),
    respond: (input, options) => {
      const schema = JSON.stringify(options?.responseConstraint ?? {});
      const text = promptText(input);
      if (schema.includes('"paragraphs"')) return JSON.stringify(PASSAGE);
      if (schema.includes('"answers"'))
        return JSON.stringify({ answers: opts.answers ?? [0, 0, 0, 0, 0] });
      if (schema.includes('"questions"')) {
        const n = text.includes('Create 2 ') ? 2 : schema.includes('"minItems":3') ? 3 : 5;
        return JSON.stringify({ questions: QUESTIONS(n) });
      }
      return 'Katzen schlafen gern.\n猫は寝るのが好きです。';
    },
  });
}

describe('PoC-1', () => {
  it('reports a missing API', async () => {
    const r = await runPoc1(ctx(undefined));
    expect(r.conclusion).toMatch(/not exposed/);
  });

  it('never calls create() when the model is only downloadable', async () => {
    const lm = generatorLM({ availability: 'downloadable' });
    const r = await runPoc1(ctx(lm));
    expect(lm.calls.create).toHaveLength(0);
    expect(JSON.stringify(r.englishSystemPromptCombo)).toContain('skipped');
  });

  it('records language probing, combo create and constraint violations', async () => {
    const lm = generatorLM();
    const r = (await runPoc1(ctx(lm, { extraLangs: 'it' }))) as Json;
    expect(r.languages.candidates).toContain('it');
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
    expect(r.audioInputPrompt.skipped).toMatch(/unavailable/);
  });
});

describe('PoC-2', () => {
  it('targetLength follows the script table', () => {
    expect(targetLength('en', 'short')).toEqual({ count: 200, unit: 'words' });
    expect(targetLength('ja', 'long')).toEqual({ count: 1400, unit: 'characters' });
  });

  it('runs passage -> questions -> independent solve and counts passing questions', async () => {
    const lm = generatorLM({ answers: [0, 0, 1, 0, 0] });
    const r = (await runExercise(
      lm,
      'en',
      'short',
      'science',
      new AbortController().signal,
      steppingClock(1),
    )) as Json;
    expect(r.passage.title).toBe('Bakery');
    expect(r.passage.units).toEqual({ unit: 'words', count: 14 });
    expect(r.questions.items).toHaveLength(5);
    expect(r.passedCount).toBe(4);
    expect(r.atLeast3Passed).toBe(true);
    // three separate sessions: passage, questions, solve
    expect(lm.calls.create).toHaveLength(3);
  });

  it('checkQuestions rejects bad evidence, wrong answers and duplicate choices', () => {
    const text = PASSAGE.paragraphs.join('\n\n');
    const qs = [
      {
        question: 'a',
        choices: ['x', 'y', 'z', 'w'],
        answerIndex: 1,
        evidence: 'Mia opened a bakery in Bergen in 2019.',
      },
      {
        question: 'b',
        choices: ['x', 'y', 'z', 'w'],
        answerIndex: 1,
        evidence: 'Completely unrelated text here.',
      },
      {
        question: 'c',
        choices: ['x', 'X.', 'z', 'w'],
        answerIndex: 1,
        evidence: 'She sells 40 rolls every morning.',
      },
      {
        question: 'd',
        choices: ['x', 'y', 'z', 'w'],
        answerIndex: 2,
        evidence: 'She sells 40 rolls every morning.',
      },
    ];
    const checks = checkQuestions('en', text, qs, [1, 1, 1, 1]);
    expect(checks.map((c) => c.passed)).toEqual([true, false, false, false]);
    expect(checks[2]?.duplicateChoices).toBe(true);
    expect(checks[3]?.answerMatches).toBe(false);
  });

  it('summarizeRuns groups by language/length', () => {
    const run = (passed: number) => ({
      lang: 'en',
      length: 'short',
      passedCount: passed,
      atLeast3Passed: passed >= 3,
      totalMs: 1000,
      passage: { firstChunkMs: 100, totalMs: 500, units: { count: 200 } },
    });
    const [s] = summarizeRuns([run(5), run(2), { error: 'x' }]);
    expect(s?.key).toBe('en/short');
    expect(s?.runs).toBe(2);
    expect(s?.atLeast3PassedRate).toBe(0.5);
  });
});

describe('PoC-4', () => {
  it('segments Japanese with BudouX into phrase units', () => {
    const r = segmentJapanese('今日はとても良い天気です。') as Json;
    expect(r.budoux.units).toContain('|');
    expect(r.budoux.count).toBeLessThan(r.intlWord.count);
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
