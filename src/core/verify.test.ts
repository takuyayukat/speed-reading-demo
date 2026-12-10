import { describe, expect, it } from 'vitest';
import { GenerationError } from '../shared/ai/session';
import { createMockLM, promptText } from '../shared/testing/mock-lm';
import type { Question } from './generate';
import {
  filterValid,
  hasDuplicateChoices,
  isSameQuestion,
  matchEvidence,
  precheckQuestion,
  solveIndependently,
} from './verify';

describe('matchEvidence', () => {
  const passage = 'Mia visited Oslo in 2019. She bought a red bicycle there. It cost 300 euros.';
  it('accepts an exact quote with punctuation/width differences', () => {
    expect(matchEvidence(passage, 'she bought a red bicycle there', 'en')).toEqual({
      kind: 'exact',
      score: 1,
    });
  });
  it('accepts a near quote above the threshold', () => {
    const m = matchEvidence(passage, 'She bought a red bicycle here.', 'en');
    expect(m.kind).toBe('similar');
    expect(m.score).toBeGreaterThanOrEqual(0.8);
  });
  it('rejects an unrelated sentence', () => {
    expect(matchEvidence(passage, 'Tom likes swimming in summer.', 'en').kind).toBe('none');
  });
  it('rejects empty evidence', () => {
    expect(matchEvidence(passage, '  。 ', 'en')).toEqual({ kind: 'none', score: 0 });
  });
  it('works for Japanese', () => {
    const ja = '花子は二〇一九年に京都を訪れた。そこで赤い自転車を買った。';
    expect(matchEvidence(ja, '「そこで赤い自転車を買った」', 'ja').kind).toBe('exact');
  });
  it('rejects a quote that is only a fragment (review S2)', () => {
    // too short: under 4 words / 10 characters
    expect(matchEvidence(passage, 'Mia', 'en').kind).toBe('none');
    expect(matchEvidence(passage, 'a red bicycle', 'en').kind).toBe('none');
    const ja = '花子は二〇一九年に京都を訪れた。そこで赤い自転車を買った。';
    expect(matchEvidence(ja, 'た', 'ja').kind).toBe('none');
    expect(matchEvidence(ja, '赤い自転車', 'ja').kind).toBe('none');
  });
  it('rejects a quote shorter than half of its sentence (review S2)', () => {
    const long =
      'On the first cold morning of the year, Mia carried twelve lanterns up the hill to the old tower.';
    expect(matchEvidence(long, 'Mia carried twelve lanterns', 'en').kind).toBe('none');
    expect(
      matchEvidence(long, 'Mia carried twelve lanterns up the hill to the old tower', 'en').kind,
    ).toBe('exact');
  });
  it('accepts a quote spanning two sentences', () => {
    expect(
      matchEvidence(passage, 'Mia visited Oslo in 2019. She bought a red bicycle there.', 'en')
        .kind,
    ).toBe('exact');
  });
});

describe('isSameQuestion', () => {
  const q = (question: string, correct: string): Question => ({
    question,
    choices: ['x', correct, 'y', 'z'],
    answerIndex: 1,
    evidence: '',
  });
  it('detects the same question reworded slightly with the same answer (review S9)', () => {
    const a = q('How many lanterns did Mia sell?', 'Twelve');
    expect(isSameQuestion(a, q('How many lanterns did Mia sell', 'twelve'))).toBe(true);
    expect(isSameQuestion(a, q('How many lanterns did Mia sell on Monday?', 'Twelve.'))).toBe(true);
  });
  it('keeps different questions, even when the wording is close', () => {
    const a = q('When did the shop close early?', 'On Friday');
    expect(isSameQuestion(a, q('Why did the shop close early?', 'A storm'))).toBe(false);
    expect(isSameQuestion(a, q('Who painted the shop sign?', 'On Friday'))).toBe(false);
  });
});

describe('solveIndependently', () => {
  const passage = { title: 'T', paragraphs: ['Mia sold 12 lanterns on Monday.'] };
  const questions: Question[] = [
    { question: 'How many?', choices: ['10', '12', '15', '20'], answerIndex: 1, evidence: 'x' },
    { question: 'When?', choices: ['Mon', 'Tue', 'Wed', 'Thu'], answerIndex: 0, evidence: 'y' },
  ];

  it('asks a new session without the correct answers and returns the indices', async () => {
    let text = '';
    let schema = '';
    const lm = createMockLM({
      respond: (input, options) => {
        text = promptText(input);
        schema = JSON.stringify(options?.responseConstraint);
        return JSON.stringify({ answers: [1, 0] });
      },
    });
    expect(await solveIndependently(lm, passage, 'en', questions, {})).toEqual([1, 0]);
    expect(text).toContain('Mia sold 12 lanterns on Monday.');
    expect(text).toContain('How many?');
    expect(text).toContain('15');
    expect(text).not.toMatch(/answerIndex|correct answer is/i);
    expect(schema).toContain('"enum":[0,1,2,3]');
    expect(schema).toContain('"minItems":2');
    expect(lm.calls.destroy).toBe(1);
  });

  it('retries when the answer count is wrong, then fails', async () => {
    const lm = createMockLM({ respond: () => JSON.stringify({ answers: [1] }) });
    await expect(solveIndependently(lm, passage, 'en', questions, {})).rejects.toBeInstanceOf(
      GenerationError,
    );
    expect(lm.calls.create.length).toBe(2);
  });

  it('rejects out-of-range answers', async () => {
    const lm = createMockLM({ respond: () => JSON.stringify({ answers: [1, 4] }) });
    await expect(solveIndependently(lm, passage, 'en', questions, {})).rejects.toBeInstanceOf(
      GenerationError,
    );
  });
});

describe('precheckQuestion / filterValid', () => {
  const text = 'Mia sold 12 lanterns on Monday. She was happy.';
  const ok: Question = {
    question: 'How many lanterns?',
    choices: ['10', '12', '15', '20'],
    answerIndex: 1,
    evidence: 'Mia sold 12 lanterns on Monday.',
  };

  it('records every failing reason', () => {
    expect(precheckQuestion(text, 'en', ok)).toEqual([]);
    expect(
      precheckQuestion(text, 'en', { ...ok, evidence: 'Tom swam in the lake all day.' }),
    ).toEqual(['evidence']);
    expect(precheckQuestion(text, 'en', { ...ok, choices: ['10', '12', '12.', '20'] })).toEqual([
      'duplicate',
    ]);
    expect(precheckQuestion(text, 'en', { ...ok, question: 'How many 랜턴?' })).toEqual([
      'foreign',
    ]);
    expect(precheckQuestion(text, 'en', { ...ok, choices: ['10', '12', '東京', '20'] })).toEqual([
      'foreign',
    ]);
  });

  it('keeps only questions whose independent answer matches and checks pass', () => {
    const bad = { ...ok, evidence: 'Tom swam in the lake all day.' };
    const r = filterValid(text, 'en', [ok, ok, bad], [1, 2, 1]);
    expect(r.valid).toEqual([ok]);
    expect(r.rejected.map((x) => x.reasons)).toEqual([['answer'], ['evidence']]);
  });

  it('treats a missing independent answer as a failed solve', () => {
    const r = filterValid(text, 'en', [ok], [null]);
    expect(r.valid).toEqual([]);
    expect(r.rejected[0]?.reasons).toEqual(['solve-failed']);
  });
});

describe('hasDuplicateChoices', () => {
  it('detects duplicates after normalization', () => {
    expect(hasDuplicateChoices(['Oslo', 'oslo.', 'Bergen', 'Paris'])).toBe(true);
    expect(hasDuplicateChoices(['Oslo', 'Rome', 'Bergen', 'Paris'])).toBe(false);
  });
});
