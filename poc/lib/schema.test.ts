import { describe, expect, it } from 'vitest';
import {
  answersSchema,
  parseJson,
  questionsSchema,
  validateAnswers,
  validateExamples,
  validatePassage,
  validateQuestions,
} from './schema';

const q = (overrides: Record<string, unknown> = {}) => ({
  question: 'Q?',
  choices: ['a', 'b', 'c', 'd'],
  answerIndex: 2,
  evidence: 'quote',
  ...overrides,
});

describe('schemas', () => {
  it('questionsSchema fixes the count and choice constraints', () => {
    const s = questionsSchema(5) as { properties: { questions: Record<string, unknown> } };
    expect(s.properties.questions.minItems).toBe(5);
    expect(s.properties.questions.maxItems).toBe(5);
    expect(JSON.stringify(s)).toContain('"enum":[0,1,2,3]');
  });
  it('answersSchema fixes the count', () => {
    expect(JSON.stringify(answersSchema(3))).toContain('"minItems":3');
  });
});

describe('parseJson', () => {
  it('parses valid JSON and reports invalid JSON', () => {
    expect(parseJson('{"a":1}')).toEqual({ ok: true, value: { a: 1 }, errors: [] });
    const bad = parseJson('{oops');
    expect(bad.ok).toBe(false);
    expect(bad.errors[0]).toMatch(/invalid JSON/);
  });
});

describe('validatePassage', () => {
  it('accepts a valid passage', () => {
    expect(validatePassage({ title: 't', paragraphs: ['p1'] }).ok).toBe(true);
  });
  it.each([
    [null],
    [{ title: 1, paragraphs: ['p'] }],
    [{ title: 't', paragraphs: [] }],
    [{ title: 't', paragraphs: [1] }],
  ])('rejects %j', (v) => {
    expect(validatePassage(v).ok).toBe(false);
  });
});

describe('validateQuestions', () => {
  it('accepts valid questions with the expected count', () => {
    const r = validateQuestions({ questions: [q(), q()] }, 2);
    expect(r.ok).toBe(true);
    expect(r.value).toHaveLength(2);
  });
  it('reports count, choices and answerIndex violations', () => {
    const r = validateQuestions(
      { questions: [q({ choices: ['a', 'b', 'c', 'd', 'e'] }), q({ answerIndex: 4 })] },
      3,
    );
    expect(r.ok).toBe(false);
    expect(r.errors).toEqual([
      'expected 3 questions, got 2',
      'q0: choices must be 4 strings (got 5)',
      'q1: answerIndex out of range (4)',
    ]);
  });
  it('rejects missing questions', () => {
    expect(validateQuestions({}).ok).toBe(false);
  });
});

describe('validateAnswers / validateExamples', () => {
  it('validates answers', () => {
    expect(validateAnswers({ answers: [0, 3] }, 2).ok).toBe(true);
    expect(validateAnswers({ answers: [0, 5] }, 2).ok).toBe(false);
    expect(validateAnswers({ answers: [0] }, 2).ok).toBe(false);
  });
  it('validates example sentences', () => {
    const s = { sentence: 'a', reading: 'b', translation: 'c' };
    expect(validateExamples({ sentences: [s, s] }, 2).ok).toBe(true);
    expect(validateExamples({ sentences: [s, { sentence: 'a' }] }, 2).ok).toBe(false);
  });
});
