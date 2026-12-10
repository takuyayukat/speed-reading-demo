// Passage and question generation (design-speed-reading.md §3.2 ① ② ②', §3.3, §3.4, §9).
// Prompts are in English (design.md §3.3); the output language is set with expectedOutputs.
import { isAbortError, withTimeout } from '../shared/ai/abort';
import { isObject, isString, parseJson, type Validation } from '../shared/ai/json';
import { type LMStatic, textLanguageOptions } from '../shared/ai/lm';
import {
  type AttemptFailure,
  DEFAULT_GENERATION_TIMEOUT_MS,
  DEFAULT_RETRIES,
  type GenerateJsonOptions,
  GenerationError,
  generateJson,
  ModelNotReadyError,
  streamPrompt,
  withSession,
} from '../shared/ai/session';
import { usesSpaces } from '../shared/text/script';
import { countUnits } from '../shared/text/segment';
import { type Clock, defaultClock, errorInfo, round } from '../shared/util';
import { cleanOutput, cleanTitle, hasForeignScript } from './postprocess';

// ---------------------------------------------------------------------------------------------
// Options and types

/** Only fictional categories (§3.4: no categories about real-world facts). */
export const CATEGORIES = ['story', 'daily', 'fictional-science', 'fictional-history'] as const;
export type Category = (typeof CATEGORIES)[number];

export const LENGTHS = ['short', 'medium', 'long'] as const;
export type LengthKey = (typeof LENGTHS)[number];

export const DIFFICULTIES = ['easy', 'intermediate', 'advanced'] as const;
export type Difficulty = (typeof DIFFICULTIES)[number];

/** Fixed subtopic lists; one is picked at random so the small model varies its passages (§9). */
export const SUBTOPICS: Record<Category, readonly string[]> = {
  story: [
    'a lighthouse keeper who finds a strange message',
    'two rival bakers preparing for a village festival',
    'a lost map discovered in a library book',
    'a young inventor whose machine goes wrong',
    'a traveler stranded in a mountain town during a storm',
    'a musician searching for a missing instrument',
    'a detective solving a small mystery on a train',
    'a gardener who grows an unusual plant',
  ],
  daily: [
    'moving into a new apartment',
    'the first day at a new job',
    'planning a surprise birthday party',
    'a weekend trip to a seaside town',
    'learning to cook a family recipe',
    'a busy morning at a neighborhood market',
    'adopting a pet from a shelter',
    'a rainy day when the trains stop running',
  ],
  'fictional-science': [
    'an invented deep-sea creature that glows in patterns',
    'a newly discovered mineral that changes color with temperature',
    'an imaginary island where plants move toward sound',
    'a fictional experiment on how birds navigate in fog',
    'an invented weather phenomenon in a desert valley',
    'a made-up material that stores sunlight',
    'a fictional study of insects that build bridges',
    'an imaginary comet visible once every 300 years',
  ],
  'fictional-history': [
    'the founding of an invented river city',
    'a fictional kingdom famous for its glassmakers',
    'an invented trade route across a mountain range',
    'the rise and fall of an imaginary island republic',
    'a fictional queen who reformed her country’s schools',
    'an invented festival that began after a great flood',
    'a made-up guild of mapmakers in a port town',
    'the history of an imaginary library built in a cave',
  ],
};

const CATEGORY_DESCRIPTIONS: Record<Category, string> = {
  story: 'an original short story',
  daily: 'an original slice-of-life piece about everyday life',
  'fictional-science':
    'a popular-science style article about an invented, clearly fictional discovery or phenomenon',
  'fictional-history':
    'a history-book style article about an invented, clearly fictional place or era',
};

export interface PassageOptions {
  lang: string;
  category: Category;
  length: LengthKey;
  /** default: intermediate */
  difficulty?: Difficulty;
  /** default: picked at random from SUBTOPICS */
  subtopic: string;
}

export interface Passage {
  title: string;
  paragraphs: string[];
}

/** What the model returns for one question (no answer index: the app decides it, §3.2 ②'). */
export interface RawQuestion {
  question: string;
  correct: string;
  distractors: [string, string, string];
  evidence: string;
}

/** A question after shuffling. */
export interface Question {
  question: string;
  choices: string[];
  answerIndex: number;
  evidence: string;
}

export type RawQuestionResult = { ok: true; raw: RawQuestion } | { ok: false; errors: string[] };

export type Step = 'passage' | 'continuation' | 'questions' | 'solve';

/** Options shared by every AI call (timeout and retries per call, §2). */
export interface CallOptions {
  signal?: AbortSignal;
  /** per attempt; default DEFAULT_GENERATION_TIMEOUT_MS (90 s) */
  timeoutMs?: number;
  /** extra attempts; default DEFAULT_RETRIES (1) */
  retries?: number;
  now?: Clock;
  onRetry?: (step: Step, failure: AttemptFailure) => void;
}

// ---------------------------------------------------------------------------------------------
// Length (§3.3)

export interface TargetLength {
  count: number;
  unit: 'words' | 'chars';
  paragraphs: number;
  sentencesPerParagraph: number;
}

const LENGTH_TABLE: Record<LengthKey, { words: number; chars: number; p: number; s: number }> = {
  short: { words: 200, chars: 400, p: 3, s: 4 },
  medium: { words: 400, chars: 800, p: 5, s: 5 },
  long: { words: 700, chars: 1400, p: 7, s: 6 },
};

/**
 * Target length. Languages without spaces are instructed by paragraphs x sentences, because the
 * model ignores character counts (PoC: ja "long" gave 586-1210 of 1400 characters).
 */
export function targetLength(lang: string, length: LengthKey): TargetLength {
  const t = LENGTH_TABLE[length];
  return {
    count: usesSpaces(lang) ? t.words : t.chars,
    unit: usesSpaces(lang) ? 'words' : 'chars',
    paragraphs: t.p,
    sentencesPerParagraph: t.s,
  };
}

/** Continue a passage of a language without spaces while it is below this share of the target. */
export const CONTINUE_BELOW_RATIO = 0.8;
export const DEFAULT_MAX_CONTINUATIONS = 2;
/** Rough characters per sentence, used only to size a continuation. */
const CHARS_PER_SENTENCE = 35;

// ---------------------------------------------------------------------------------------------
// Prompts

export function languageName(lang: string): string {
  try {
    return new Intl.DisplayNames(['en'], { type: 'language' }).of(lang) ?? lang;
  } catch {
    return lang;
  }
}

export function pickSubtopic(category: Category, rng: () => number): string {
  const list = SUBTOPICS[category];
  return list[Math.min(list.length - 1, Math.floor(rng() * list.length))] ?? list[0] ?? '';
}

function passageSystem(lang: string): string {
  const name = languageName(lang);
  return [
    'You write original reading-practice passages for a speed reading trainer.',
    'Everything you write is fictional: invent all people, places, organizations, events, dates and discoveries.',
    'Never mention real people, real historical events, real organizations or real scientific facts.',
    `Write only in ${name}. Do not add translations, romanizations or text in other languages.`,
    'Output only JSON.',
  ].join(' ');
}

export function passagePrompt(opts: PassageOptions): { system: string; user: string } {
  const name = languageName(opts.lang);
  const t = targetLength(opts.lang, opts.length);
  const length =
    t.unit === 'words'
      ? `Length: about ${t.count} words.`
      : `Length: ${t.paragraphs} paragraphs of ${t.sentencesPerParagraph} sentences each (about ${t.count} characters in total).`;
  return {
    system: passageSystem(opts.lang),
    user: [
      `Write ${CATEGORY_DESCRIPTIONS[opts.category]} in ${name} about ${opts.subtopic}.`,
      length,
      `Difficulty: ${opts.difficulty ?? 'intermediate'}.`,
      'Include concrete, specific invented details (names, numbers, places, reasons) rather than general statements.',
      'Return JSON with "title" (string) and "paragraphs" (array of paragraph strings).',
      `Write the title and all paragraphs in ${name}.`,
    ].join(' '),
  };
}

function continuationPrompt(lang: string, passage: Passage, paragraphs: number, sentences: number) {
  const name = languageName(lang);
  return [
    `Here is the beginning of a ${name} passage titled "${passage.title}":`,
    `"""\n${passageText(passage)}\n"""`,
    '',
    `Continue this passage with ${paragraphs} more paragraphs of ${sentences} sentences each.`,
    'Keep the same characters and setting, add new invented details, do not repeat earlier sentences, and end naturally.',
    `Write only in ${name}. Return JSON with "paragraphs" (array of the new paragraph strings only).`,
  ].join('\n');
}

export function passageText(passage: Passage): string {
  return passage.paragraphs.join('\n\n');
}

// ---------------------------------------------------------------------------------------------
// Schemas and validators

const passageSchema = {
  type: 'object',
  properties: {
    title: { type: 'string' },
    paragraphs: { type: 'array', items: { type: 'string' }, minItems: 1 },
  },
  required: ['title', 'paragraphs'],
  additionalProperties: false,
};

const continuationSchema = {
  type: 'object',
  properties: { paragraphs: { type: 'array', items: { type: 'string' }, minItems: 1 } },
  required: ['paragraphs'],
  additionalProperties: false,
};

function questionsSchema(n: number): Record<string, unknown> {
  return {
    type: 'object',
    properties: {
      questions: {
        type: 'array',
        minItems: n,
        maxItems: n,
        items: {
          type: 'object',
          properties: {
            question: { type: 'string' },
            correct: { type: 'string' },
            distractors: { type: 'array', items: { type: 'string' }, minItems: 3, maxItems: 3 },
            evidence: { type: 'string' },
          },
          required: ['question', 'correct', 'distractors', 'evidence'],
          additionalProperties: false,
        },
      },
    },
    required: ['questions'],
    additionalProperties: false,
  };
}

/** Cleans paragraphs (§3.5) and drops empty ones; fails on foreign script. */
function cleanParagraphs(v: unknown, lang: string): Validation<string[]> {
  if (!Array.isArray(v) || !v.every(isString))
    return { ok: false, errors: ['paragraphs must be an array of strings'] };
  const paragraphs = v.map((p) => cleanOutput(p, lang)).filter((p) => p.length > 0);
  if (paragraphs.length === 0) return { ok: false, errors: ['no paragraphs'] };
  if (paragraphs.some((p) => hasForeignScript(p, lang)))
    return { ok: false, errors: ['foreign script'] };
  return { ok: true, value: paragraphs, errors: [] };
}

function validatePassage(v: unknown, lang: string): Validation<Passage> {
  if (!isObject(v)) return { ok: false, errors: ['not an object'] };
  if (!isString(v.title)) return { ok: false, errors: ['title must be a string'] };
  const paragraphs = cleanParagraphs(v.paragraphs, lang);
  if (!paragraphs.ok || !paragraphs.value) return { ok: false, errors: paragraphs.errors };
  const title = cleanTitle(v.title, lang);
  if (hasForeignScript(title, lang)) return { ok: false, errors: ['foreign script'] };
  return { ok: true, value: { title, paragraphs: paragraphs.value }, errors: [] };
}

function validateRawQuestion(v: unknown, lang: string): RawQuestionResult {
  if (!isObject(v)) return { ok: false, errors: ['not an object'] };
  const errors: string[] = [];
  const text = (key: string): string => {
    const s = v[key];
    const cleaned = isString(s) ? cleanOutput(s, lang) : '';
    if (cleaned.length === 0) errors.push(`${key} must be a non-empty string`);
    return cleaned;
  };
  const question = text('question');
  const correct = text('correct');
  const evidence = text('evidence');
  const d = v.distractors;
  const distractors =
    Array.isArray(d) && d.length === 3 && d.every(isString)
      ? d.map((s) => cleanOutput(s, lang))
      : null;
  if (!distractors || distractors.some((s) => s.length === 0))
    errors.push('distractors must be 3 non-empty strings');
  if (errors.length > 0 || !distractors) return { ok: false, errors };
  return {
    ok: true,
    raw: { question, correct, distractors: distractors as [string, string, string], evidence },
  };
}

// ---------------------------------------------------------------------------------------------
// Streaming structured output with timeout + retry

/** Reads a JSON string literal starting after its opening quote; stops at incomplete escapes. */
function readJsonString(
  text: string,
  start: number,
): { value: string; end: number; closed: boolean } {
  let i = start;
  let complete = start;
  while (i < text.length) {
    const ch = text[i];
    if (ch === '"') {
      return { value: decode(text.slice(start, i)), end: i + 1, closed: true };
    }
    if (ch === '\\') {
      const next = text[i + 1];
      if (next === undefined) break;
      const len = next === 'u' ? 6 : 2;
      if (i + len > text.length) break;
      i += len;
    } else {
      i += 1;
    }
    complete = i;
  }
  return { value: decode(text.slice(start, complete)), end: text.length, closed: false };
}

function decode(raw: string): string {
  try {
    return JSON.parse(`"${raw}"`) as string;
  } catch {
    return raw;
  }
}

/** Title and paragraphs from a passage JSON that is still being streamed (for live display). */
export function parsePartialPassage(text: string): Passage {
  const out: Passage = { title: '', paragraphs: [] };
  const title = /"title"\s*:\s*"/.exec(text);
  if (title) out.title = readJsonString(text, title.index + title[0].length).value;
  const list = /"paragraphs"\s*:\s*\[/.exec(text);
  if (!list) return out;
  let i = list.index + list[0].length;
  while (i < text.length) {
    const ch = text[i];
    if (ch === '"') {
      const s = readJsonString(text, i + 1);
      out.paragraphs.push(s.value);
      if (!s.closed) break;
      i = s.end;
    } else if (ch === ']') {
      break;
    } else {
      i += 1;
    }
  }
  return out;
}

interface StreamJsonOptions<T> extends CallOptions {
  step: Step;
  create: LanguageModelCreateOptions;
  prompt: string;
  schema: Record<string, unknown>;
  validate: (value: unknown) => Validation<T>;
  onText?: (text: string) => void;
}

class InvalidStreamError extends Error {
  override readonly name = 'InvalidOutputError';
  constructor(readonly errors: string[]) {
    super(errors.join('; '));
  }
}

/** Like generateJson, but streams (promptStreaming) so the text can be shown while it arrives. */
async function streamJson<T>(lm: LMStatic, opts: StreamJsonOptions<T>): Promise<T> {
  const userSignal = opts.signal ?? new AbortController().signal;
  const attempts = 1 + Math.max(0, opts.retries ?? DEFAULT_RETRIES);
  const failures: AttemptFailure[] = [];
  for (let attempt = 1; attempt <= attempts; attempt += 1) {
    userSignal.throwIfAborted();
    const signal = withTimeout(userSignal, opts.timeoutMs ?? DEFAULT_GENERATION_TIMEOUT_MS);
    try {
      return await withSession(lm, opts.create, signal, async (s) => {
        const r = await streamPrompt(
          s,
          opts.prompt,
          { responseConstraint: opts.schema, signal },
          opts.now ?? defaultClock,
          opts.onText,
        );
        const parsed = parseJson(r.text);
        if (!parsed.ok) throw new InvalidStreamError(parsed.errors);
        const v = opts.validate(parsed.value);
        if (!v.ok || v.value === undefined) throw new InvalidStreamError(v.errors);
        return v.value;
      });
    } catch (e) {
      if (userSignal.aborted || isAbortError(e) || e instanceof ModelNotReadyError) throw e;
      const failure: AttemptFailure = { attempt, error: errorInfo(e) };
      if (e instanceof InvalidStreamError) failure.validation = e.errors;
      failures.push(failure);
      if (attempt < attempts) opts.onRetry?.(opts.step, failure);
    }
  }
  throw new GenerationError(failures);
}

/** create() options for one step (no signal / monitor: generateJson sets them per attempt). */
function createOptions(lang: string, system: string): GenerateJsonOptions<unknown>['create'] {
  return {
    ...textLanguageOptions(['en', lang], [lang]),
    initialPrompts: [{ role: 'system', content: system }],
  };
}

// ---------------------------------------------------------------------------------------------
// ① Passage

export interface PassageCallOptions extends CallOptions {
  /** the passage so far while streaming (also during continuations) */
  onPartial?: (partial: Passage) => void;
  maxContinuations?: number;
}

export interface PassageResult {
  passage: Passage;
  continuations: number;
  units: { unit: 'words' | 'chars'; count: number };
  timings: { passageMs: number; continuationMs: number };
}

/**
 * ① Generates a fictional passage (streaming). For languages without spaces, appends
 * continuations while the text is below CONTINUE_BELOW_RATIO of the target (§3.3); a failed
 * continuation keeps the passage generated so far.
 */
export async function generatePassage(
  lm: LMStatic,
  opts: PassageOptions,
  call: PassageCallOptions = {},
): Promise<PassageResult> {
  const now = call.now ?? defaultClock;
  const prompt = passagePrompt(opts);
  const create = createOptions(opts.lang, prompt.system);
  const t0 = now();
  let passage = await streamJson(lm, {
    ...call,
    step: 'passage',
    create,
    prompt: prompt.user,
    schema: passageSchema,
    validate: (v) => validatePassage(v, opts.lang),
    onText: call.onPartial && ((text) => call.onPartial?.(parsePartialPassage(text))),
  });
  const passageMs = round(now() - t0);
  const target = targetLength(opts.lang, opts.length);
  const max = call.maxContinuations ?? DEFAULT_MAX_CONTINUATIONS;
  let units = countUnits(passageText(passage), opts.lang);
  let continuations = 0;
  let attempted = false;
  const t1 = now();
  while (
    target.unit === 'chars' &&
    continuations < max &&
    units.count < target.count * CONTINUE_BELOW_RATIO
  ) {
    const sentences = Math.ceil((target.count - units.count) / CHARS_PER_SENTENCE);
    const paragraphs = Math.max(1, Math.ceil(sentences / target.sentencesPerParagraph));
    const base = passage;
    attempted = true;
    try {
      const added = await streamJson(lm, {
        ...call,
        step: 'continuation',
        create,
        prompt: continuationPrompt(opts.lang, base, paragraphs, target.sentencesPerParagraph),
        schema: continuationSchema,
        validate: (v) =>
          isObject(v) ? cleanParagraphs(v.paragraphs, opts.lang) : cleanParagraphs(null, opts.lang),
        onText:
          call.onPartial &&
          ((text) =>
            call.onPartial?.({
              title: base.title,
              paragraphs: [...base.paragraphs, ...parsePartialPassage(text).paragraphs],
            })),
      });
      passage = { title: base.title, paragraphs: [...base.paragraphs, ...added] };
    } catch (e) {
      if (e instanceof GenerationError) break;
      throw e;
    }
    continuations += 1;
    units = countUnits(passageText(passage), opts.lang);
  }
  return {
    passage,
    continuations,
    units,
    // a failed continuation took time too (kept for the tuning stats)
    timings: { passageMs, continuationMs: attempted ? round(now() - t1) : 0 },
  };
}

// ---------------------------------------------------------------------------------------------
// ② Questions

const QUESTIONS_SYSTEM =
  'You write multiple-choice reading comprehension questions for a speed reading trainer. Output only JSON.';

export interface QuestionCallOptions extends CallOptions {
  /** questions already accepted: the model is asked not to repeat them */
  avoid?: readonly string[];
}

function questionsPrompt(passage: Passage, lang: string, n: number, avoid: readonly string[]) {
  const name = languageName(lang);
  const lines = [
    `Passage:\n"""\n${passageText(passage)}\n"""`,
    '',
    `Create ${n} multiple-choice comprehension questions in ${name} about this passage.`,
    'Each question must be answerable only by reading the passage, not by general knowledge.',
    'For each question give:',
    '- "question": the question;',
    '- "correct": the correct answer;',
    '- "distractors": 3 wrong answers that are plausible but clearly contradicted by, or not stated in, the passage; all different from the correct answer and from each other;',
    '- "evidence": one sentence copied exactly, word for word, from the passage that proves the correct answer.',
    `Keep the answers short. Write everything in ${name}.`,
  ];
  if (avoid.length > 0)
    lines.push('', 'Do not repeat or rephrase these questions:', ...avoid.map((q) => `- ${q}`));
  return lines.join('\n');
}

/**
 * ② Generates n questions in a new session. The call fails (after retries) only when the output
 * is not a question list at all; each item is validated separately so one broken item does not
 * discard the others (the pipeline records it as a "schema" rejection).
 */
export async function generateQuestions(
  lm: LMStatic,
  passage: Passage,
  lang: string,
  n: number,
  call: QuestionCallOptions = {},
): Promise<RawQuestionResult[]> {
  const items = await generateJson(lm, {
    create: createOptions(lang, QUESTIONS_SYSTEM),
    prompt: questionsPrompt(passage, lang, n, call.avoid ?? []),
    schema: questionsSchema(n),
    validate: (v): Validation<unknown[]> =>
      isObject(v) && Array.isArray(v.questions) && v.questions.length > 0
        ? { ok: true, value: v.questions, errors: [] }
        : { ok: false, errors: ['questions must be a non-empty array'] },
    signal: call.signal,
    timeoutMs: call.timeoutMs,
    retries: call.retries,
    onRetry: (f) => call.onRetry?.('questions', f),
  });
  return items.slice(0, n).map((item) => validateRawQuestion(item, lang));
}

// ---------------------------------------------------------------------------------------------
// ②' Shuffle

/** ②' Shuffles correct + distractors (Fisher-Yates with the injected rng) and sets answerIndex. */
export function shuffleChoices(raw: RawQuestion, rng: () => number): Question {
  const items = [
    { text: raw.correct, correct: true },
    ...raw.distractors.map((text) => ({ text, correct: false })),
  ];
  for (let i = items.length - 1; i > 0; i -= 1) {
    const j = Math.min(i, Math.floor(rng() * (i + 1)));
    const a = items[i];
    const b = items[j];
    if (a && b) {
      items[i] = b;
      items[j] = a;
    }
  }
  return {
    question: raw.question,
    choices: items.map((x) => x.text),
    answerIndex: items.findIndex((x) => x.correct),
    evidence: raw.evidence,
  };
}
