// Question checks specific to the speed reading demo (design-speed-reading.md §3.2 ③).
import { isObject, type Validation } from '../shared/ai/json';
import { type LMStatic, textLanguageOptions } from '../shared/ai/lm';
import { generateJson } from '../shared/ai/session';
import { normalizeForMatch } from '../shared/text/normalize';
import { countUnits, splitSentences } from '../shared/text/segment';
import { diceCoefficient } from '../shared/text/similarity';
import {
  type CallOptions,
  passageText as joinParagraphs,
  type Passage,
  type Question,
} from './generate';
import { hasForeignScript } from './postprocess';

export interface EvidenceMatch {
  kind: 'exact' | 'similar' | 'none';
  score: number;
}

/**
 * The shortest evidence accepted: words (space-separated languages) or characters (others).
 * A fragment such as "Mira" is found in the passage but proves nothing (review S2).
 */
export const MIN_EVIDENCE = { words: 4, chars: 10 } as const;
/** An exact quote must cover at least this share of the sentence it is in. */
export const MIN_EVIDENCE_SHARE = 0.5;

/**
 * Checks that `evidence` is quoted from `passage` (exact after normalization, else Dice >=
 * threshold). Too short a quote (MIN_EVIDENCE), or one that covers less than MIN_EVIDENCE_SHARE
 * of its sentence, is "none".
 */
export function matchEvidence(
  passage: string,
  evidence: string,
  lang: string,
  threshold = 0.8,
): EvidenceMatch {
  const ev = normalizeForMatch(evidence);
  if (ev.length === 0) return { kind: 'none', score: 0 };
  const size = countUnits(evidence, lang);
  if (size.count < MIN_EVIDENCE[size.unit]) return { kind: 'none', score: 0 };
  const sentences = splitSentences(passage, lang).map(normalizeForMatch);
  if (normalizeForMatch(passage).includes(ev)) {
    // within one sentence it must be a real part of it, not a few words; a quote spanning
    // sentences is long enough by itself
    const containing = sentences.filter((s) => s.includes(ev));
    if (containing.length === 0) return { kind: 'exact', score: 1 };
    const share = Math.max(...containing.map((s) => ev.length / s.length));
    if (share >= MIN_EVIDENCE_SHARE) return { kind: 'exact', score: 1 };
    return { kind: 'none', score: Math.round(share * 1000) / 1000 };
  }
  const windows = [...sentences];
  for (let i = 0; i < sentences.length - 1; i += 1)
    windows.push(`${sentences[i]}${sentences[i + 1]}`);
  let best = 0;
  for (const w of windows) best = Math.max(best, diceCoefficient(ev, w));
  return { kind: best >= threshold ? 'similar' : 'none', score: Math.round(best * 1000) / 1000 };
}

/** Two questions this similar (Dice after normalization) are the same question (review S9). */
export const SAME_QUESTION_THRESHOLD = 0.8;

/**
 * true if `a` and `b` ask the same thing (e.g. a refill reworded an accepted question): similar
 * question text and the same correct answer. The answer is required because short questions such
 * as "When did …?" / "Why did …?" are textually close but different.
 */
export function isSameQuestion(a: Question, b: Question): boolean {
  const answerA = normalizeForMatch(a.choices[a.answerIndex] ?? '');
  const answerB = normalizeForMatch(b.choices[b.answerIndex] ?? '');
  if (answerA !== answerB) return false;
  const x = normalizeForMatch(a.question);
  const y = normalizeForMatch(b.question);
  return x === y || diceCoefficient(x, y) >= SAME_QUESTION_THRESHOLD;
}

/** true if two choices become identical after normalization. */
export function hasDuplicateChoices(choices: string[]): boolean {
  const seen = new Set(choices.map(normalizeForMatch));
  return seen.size !== choices.length;
}

/**
 * Why a question was rejected: evidence not quoted from the passage / independent answer differs /
 * foreign script / duplicate choices / item did not match the schema / independent solve failed.
 */
export type RejectReason =
  | 'evidence'
  | 'answer'
  | 'foreign'
  | 'duplicate'
  | 'schema'
  | 'solve-failed';

const SOLVE_SYSTEM =
  'You answer multiple-choice reading comprehension questions using only the given passage. Output only JSON.';

function answersSchema(n: number): Record<string, unknown> {
  return {
    type: 'object',
    properties: {
      answers: {
        type: 'array',
        minItems: n,
        maxItems: n,
        items: { type: 'integer', enum: [0, 1, 2, 3] },
      },
    },
    required: ['answers'],
    additionalProperties: false,
  };
}

function validateAnswers(v: unknown, n: number): Validation<number[]> {
  if (!isObject(v) || !Array.isArray(v.answers)) return { ok: false, errors: ['answers missing'] };
  const a = v.answers as unknown[];
  if (a.length !== n) return { ok: false, errors: [`expected ${n} answers, got ${a.length}`] };
  if (!a.every((x) => Number.isInteger(x) && (x as number) >= 0 && (x as number) <= 3))
    return { ok: false, errors: ['answers must be integers 0-3'] };
  return { ok: true, value: a as number[], errors: [] };
}

function solvePrompt(passage: Passage, questions: readonly Question[]): string {
  const list = questions
    .map((q, i) => `Q${i + 1}. ${q.question}\n${q.choices.map((c, j) => `${j}) ${c}`).join('\n')}`)
    .join('\n\n');
  return [
    `Passage:\n"""\n${joinParagraphs(passage)}\n"""`,
    '',
    'Answer each question using only the passage. For each question, give the number (0-3) of the choice that the passage supports, in order.',
    '',
    list,
  ].join('\n');
}

/**
 * ③-b Solves the shuffled questions in a new session that never sees the answers.
 * Returns one index (0-3) per question; throws GenerationError when every attempt fails.
 */
export function solveIndependently(
  lm: LMStatic,
  passage: Passage,
  lang: string,
  questions: readonly Question[],
  call: CallOptions = {},
): Promise<number[]> {
  return generateJson(lm, {
    create: {
      ...textLanguageOptions(['en', lang], [lang]),
      initialPrompts: [{ role: 'system', content: SOLVE_SYSTEM }],
    },
    prompt: solvePrompt(passage, questions),
    schema: answersSchema(questions.length),
    validate: (v) => validateAnswers(v, questions.length),
    signal: call.signal,
    timeoutMs: call.timeoutMs,
    retries: call.retries,
    onRetry: (f) => call.onRetry?.('solve', f),
  });
}

/** ③-a + §3.5 checks that need no AI call: foreign script, duplicate choices, evidence quote. */
export function precheckQuestion(passageText: string, lang: string, q: Question): RejectReason[] {
  const reasons: RejectReason[] = [];
  if ([q.question, ...q.choices].some((s) => hasForeignScript(s, lang))) reasons.push('foreign');
  if (hasDuplicateChoices(q.choices)) reasons.push('duplicate');
  if (matchEvidence(passageText, q.evidence, lang).kind === 'none') reasons.push('evidence');
  return reasons;
}

export interface FilterResult {
  valid: Question[];
  rejected: { question: Question; reasons: RejectReason[] }[];
}

/**
 * ③-c Keeps the questions that pass every precheck and whose independent answer equals
 * answerIndex. `answers[i]` is null when question i was not solved (prechecks failed, or the
 * solve call failed: then the reason is "solve-failed").
 */
export function filterValid(
  passageText: string,
  lang: string,
  questions: readonly Question[],
  answers: readonly (number | null)[],
): FilterResult {
  const result: FilterResult = { valid: [], rejected: [] };
  questions.forEach((q, i) => {
    const reasons = precheckQuestion(passageText, lang, q);
    const answer = answers[i] ?? null;
    if (reasons.length === 0) {
      if (answer === null) reasons.push('solve-failed');
      else if (answer !== q.answerIndex) reasons.push('answer');
    }
    if (reasons.length === 0) result.valid.push(q);
    else result.rejected.push({ question: q, reasons });
  });
  return result;
}
