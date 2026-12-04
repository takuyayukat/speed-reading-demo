// JSON Schemas passed to responseConstraint, plus small validators (design.md §5.2).

export interface Passage {
  title: string;
  paragraphs: string[];
}

export interface Question {
  question: string;
  choices: string[];
  answerIndex: number;
  evidence: string;
}

export interface ExampleSentence {
  sentence: string;
  reading: string;
  translation: string;
}

export const passageSchema = {
  type: 'object',
  properties: {
    title: { type: 'string' },
    paragraphs: { type: 'array', items: { type: 'string' }, minItems: 1 },
  },
  required: ['title', 'paragraphs'],
  additionalProperties: false,
} as const;

export function questionsSchema(count: number): Record<string, unknown> {
  return {
    type: 'object',
    properties: {
      questions: {
        type: 'array',
        minItems: count,
        maxItems: count,
        items: {
          type: 'object',
          properties: {
            question: { type: 'string' },
            choices: { type: 'array', items: { type: 'string' }, minItems: 4, maxItems: 4 },
            answerIndex: { type: 'integer', enum: [0, 1, 2, 3] },
            evidence: { type: 'string' },
          },
          required: ['question', 'choices', 'answerIndex', 'evidence'],
          additionalProperties: false,
        },
      },
    },
    required: ['questions'],
    additionalProperties: false,
  };
}

export function answersSchema(count: number): Record<string, unknown> {
  return {
    type: 'object',
    properties: {
      answers: {
        type: 'array',
        minItems: count,
        maxItems: count,
        items: { type: 'integer', enum: [0, 1, 2, 3] },
      },
    },
    required: ['answers'],
    additionalProperties: false,
  };
}

export function examplesSchema(count: number): Record<string, unknown> {
  return {
    type: 'object',
    properties: {
      sentences: {
        type: 'array',
        minItems: count,
        maxItems: count,
        items: {
          type: 'object',
          properties: {
            sentence: { type: 'string' },
            reading: { type: 'string' },
            translation: { type: 'string' },
          },
          required: ['sentence', 'reading', 'translation'],
          additionalProperties: false,
        },
      },
    },
    required: ['sentences'],
    additionalProperties: false,
  };
}

export interface Validation<T> {
  ok: boolean;
  value?: T;
  errors: string[];
}

const isObject = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v);
const isString = (v: unknown): v is string => typeof v === 'string';

/** Parses JSON safely. */
export function parseJson(text: string): Validation<unknown> {
  try {
    return { ok: true, value: JSON.parse(text), errors: [] };
  } catch (e) {
    return { ok: false, errors: [`invalid JSON: ${(e as Error).message}`] };
  }
}

export function validatePassage(v: unknown): Validation<Passage> {
  const errors: string[] = [];
  if (!isObject(v)) return { ok: false, errors: ['not an object'] };
  if (!isString(v.title)) errors.push('title must be a string');
  if (!Array.isArray(v.paragraphs) || v.paragraphs.length === 0) {
    errors.push('paragraphs must be a non-empty array');
  } else if (!v.paragraphs.every(isString)) {
    errors.push('paragraphs must contain strings');
  }
  return errors.length
    ? { ok: false, errors }
    : { ok: true, value: v as unknown as Passage, errors };
}

/** Validates questions. `expectedCount` checks the item count (minItems/maxItems effectiveness). */
export function validateQuestions(v: unknown, expectedCount?: number): Validation<Question[]> {
  const errors: string[] = [];
  if (!isObject(v) || !Array.isArray(v.questions))
    return { ok: false, errors: ['questions missing'] };
  const qs = v.questions as unknown[];
  if (expectedCount !== undefined && qs.length !== expectedCount) {
    errors.push(`expected ${expectedCount} questions, got ${qs.length}`);
  }
  qs.forEach((q, i) => {
    if (!isObject(q)) {
      errors.push(`q${i}: not an object`);
      return;
    }
    if (!isString(q.question)) errors.push(`q${i}: question must be a string`);
    if (!Array.isArray(q.choices) || q.choices.length !== 4 || !q.choices.every(isString)) {
      errors.push(
        `q${i}: choices must be 4 strings (got ${Array.isArray(q.choices) ? q.choices.length : typeof q.choices})`,
      );
    }
    if (
      !Number.isInteger(q.answerIndex) ||
      (q.answerIndex as number) < 0 ||
      (q.answerIndex as number) > 3
    ) {
      errors.push(`q${i}: answerIndex out of range (${String(q.answerIndex)})`);
    }
    if (!isString(q.evidence)) errors.push(`q${i}: evidence must be a string`);
  });
  return errors.length ? { ok: false, errors } : { ok: true, value: qs as Question[], errors };
}

export function validateAnswers(v: unknown, expectedCount: number): Validation<number[]> {
  if (!isObject(v) || !Array.isArray(v.answers)) return { ok: false, errors: ['answers missing'] };
  const errors: string[] = [];
  const a = v.answers as unknown[];
  if (a.length !== expectedCount) errors.push(`expected ${expectedCount} answers, got ${a.length}`);
  if (!a.every((x) => Number.isInteger(x) && (x as number) >= 0 && (x as number) <= 3)) {
    errors.push('answers must be integers 0-3');
  }
  return errors.length ? { ok: false, errors } : { ok: true, value: a as number[], errors };
}

export function validateExamples(v: unknown, expectedCount: number): Validation<ExampleSentence[]> {
  if (!isObject(v) || !Array.isArray(v.sentences))
    return { ok: false, errors: ['sentences missing'] };
  const errors: string[] = [];
  const s = v.sentences as unknown[];
  if (s.length !== expectedCount)
    errors.push(`expected ${expectedCount} sentences, got ${s.length}`);
  s.forEach((x, i) => {
    if (!isObject(x) || !isString(x.sentence) || !isString(x.reading) || !isString(x.translation)) {
      errors.push(`s${i}: sentence/reading/translation must be strings`);
    }
  });
  return errors.length
    ? { ok: false, errors }
    : { ok: true, value: s as ExampleSentence[], errors };
}
