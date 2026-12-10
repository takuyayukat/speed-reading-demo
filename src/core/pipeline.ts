// Exercise pipeline: passage -> questions -> shuffle -> checks -> refill only the rejected ones
// (design-speed-reading.md §2, §3.2 ①〜④). DOM-free; the screens (P1-b-3) subscribe to onStage.
import { getLanguageModel, type LMStatic } from '../shared/ai/lm';
import { type AttemptFailure, GenerationError, ModelNotReadyError } from '../shared/ai/session';
import { type Clock, defaultClock, round } from '../shared/util';
import {
  type Category,
  type Difficulty,
  generatePassage,
  generateQuestions,
  type LengthKey,
  type Passage,
  passageText,
  pickSubtopic,
  type Question,
  type Step,
  shuffleChoices,
} from './generate';
import {
  filterValid,
  isSameQuestion,
  precheckQuestion,
  type RejectReason,
  solveIndependently,
} from './verify';

/** Questions asked per exercise (§3.2 ④ "必要数（既定 5）"). */
export const DEFAULT_QUESTION_COUNT = 5;
/** Fewer valid questions than this at the cutoff -> "insufficient" (§3.2 ④). */
export const MIN_QUESTIONS = 3;

export interface PipelineLimits {
  /** refill rounds after the first question round (§3.2 ④ "補充 6 回") */
  maxRefills: number;
  /** refilling stops this long after the reader finished (§3.2 ④ "読了 + 60 秒") */
  afterReadMs: number;
}

/** Initial values; tuned on a real device in P1-b. */
export const DEFAULT_LIMITS: PipelineLimits = { maxRefills: 6, afterReadMs: 60_000 };

/** read-while-generating (default, §2) or generate everything before reading. */
export type GenerationMode = 'read-while-generating' | 'generate-all-first';

export interface ExerciseOptions {
  lang: string;
  category: Category;
  length: LengthKey;
  difficulty?: Difficulty;
  questionCount?: number;
  minQuestions?: number;
  mode?: GenerationMode;
}

export type QuestionStatus = 'ready' | 'insufficient';

export interface QuestionSet {
  /** ready: questions.length >= minQuestions; insufficient: let the user choose
   *  "regenerate questions" or "new passage" */
  status: QuestionStatus;
  questions: Question[];
  stats: PipelineStats;
}

export type StageEvent =
  | { stage: 'passage' }
  | { stage: 'passage-partial'; partial: Passage }
  | { stage: 'passage-ready'; passage: Passage }
  | { stage: 'questions'; attempt: number; needed: number }
  | { stage: 'verify'; attempt: number; candidates: number }
  | { stage: 'questions-progress'; valid: number; target: number }
  | { stage: 'questions-ready'; result: QuestionSet }
  | { stage: 'retry'; step: Step; failure: AttemptFailure };

/** Tuning statistics of one run (copied as JSON from the ?debug screen). */
export interface PipelineStats {
  lang: string;
  category: Category;
  subtopic: string;
  length: LengthKey;
  difficulty: Difficulty;
  mode: GenerationMode;
  /** 1 for the first question set, +1 for each regenerateQuestions() */
  run: number;
  /** ms; passage includes continuations, questions/verify are summed over rounds */
  timings: { passage: number; questions: number; verify: number; total: number };
  continuations: number;
  passageUnits: { unit: 'words' | 'chars'; count: number } | null;
  /** question generation rounds (first + refills) */
  attempts: number;
  /** questions that passed every check */
  passed: number;
  /** per reason; a question failing several checks counts once per reason */
  rejected: { reason: RejectReason; count: number }[];
  /** AI calls that failed after their retries (the round counts as an attempt) */
  errors: number;
  /** retries after a timeout or invalid output */
  retries: number;
  finalCount: number;
  timedOut: boolean;
  aborted: boolean;
  status: 'generating' | QuestionStatus | 'error' | 'aborted';
}

export interface CreateExerciseContext {
  /** default: the browser's LanguageModel */
  lm?: LMStatic;
  onStage?: (event: StageEvent) => void;
  /** aborting destroys every session and rejects the pending promises */
  signal?: AbortSignal;
  rng?: () => number;
  now?: Clock;
  timeoutMs?: number;
  retries?: number;
  limits?: Partial<PipelineLimits>;
}

export interface Exercise {
  /** resolves when the passage can be read (generate-all-first: after the questions too) */
  readonly passage: Promise<Passage>;
  /** the current question set (replaced by regenerateQuestions) */
  readonly questions: Promise<QuestionSet>;
  /** the reader finished: refilling stops after limits.afterReadMs */
  readingDone(): void;
  /** a new question set for the same passage (e.g. after "insufficient"); cancels a running one */
  regenerateQuestions(): Promise<QuestionSet>;
  /** snapshot of the current run's statistics */
  stats(): PipelineStats;
}

const noop = (): void => undefined;

/** Fires once, `ms` after start(); later start() calls are ignored. */
class Deadline {
  private readonly ctrl = new AbortController();
  private timer: ReturnType<typeof setTimeout> | undefined;
  private cleared = false;
  readonly signal = this.ctrl.signal;
  start(ms: number): void {
    if (this.timer !== undefined || this.cleared || this.signal.aborted) return;
    this.timer = setTimeout(
      () => this.ctrl.abort(new DOMException('question time limit reached', 'TimeoutError')),
      ms,
    );
  }
  /** Stops the timer for good (the run ended); later start() calls do nothing. */
  clear(): void {
    this.cleared = true;
    if (this.timer !== undefined) clearTimeout(this.timer);
  }
}

class RunStats {
  readonly data: PipelineStats;
  private readonly rejected = new Map<RejectReason, number>();
  constructor(base: PipelineStats) {
    this.data = base;
  }
  reject(reason: RejectReason, n = 1): void {
    if (n <= 0) return;
    this.rejected.set(reason, (this.rejected.get(reason) ?? 0) + n);
    this.data.rejected = [...this.rejected].map(([r, count]) => ({ reason: r, count }));
  }
  snapshot(): PipelineStats {
    return structuredClone(this.data);
  }
}

/**
 * Builds one exercise. The passage is reported as soon as it is ready (onStage "passage-ready"),
 * then questions are generated, shuffled, checked and refilled in the background (only the
 * rejected ones) until questionCount are valid, the refill limit is reached, or
 * limits.afterReadMs passed after readingDone().
 */
export function createExercise(opts: ExerciseOptions, ctx: CreateExerciseContext = {}): Exercise {
  const lm = ctx.lm ?? getLanguageModel();
  const rng = ctx.rng ?? Math.random;
  const now = ctx.now ?? defaultClock;
  const userSignal = ctx.signal ?? new AbortController().signal;
  const limits: PipelineLimits = { ...DEFAULT_LIMITS, ...ctx.limits };
  const mode = opts.mode ?? 'read-while-generating';
  const target = opts.questionCount ?? DEFAULT_QUESTION_COUNT;
  const minQuestions = Math.min(opts.minQuestions ?? MIN_QUESTIONS, target);
  const subtopic = pickSubtopic(opts.category, rng);
  const start = now();

  const emit = (event: StageEvent): void => {
    try {
      ctx.onStage?.(event);
    } catch {
      // a broken listener must not stop generation
    }
  };

  const baseStats = (run: number): PipelineStats => ({
    lang: opts.lang,
    category: opts.category,
    subtopic,
    length: opts.length,
    difficulty: opts.difficulty ?? 'intermediate',
    mode,
    run,
    timings: { passage: 0, questions: 0, verify: 0, total: 0 },
    continuations: 0,
    passageUnits: null,
    attempts: 0,
    passed: 0,
    rejected: [],
    errors: 0,
    retries: 0,
    finalCount: 0,
    timedOut: false,
    aborted: false,
    status: 'generating',
  });

  let stats = new RunStats(baseStats(1));
  const call = (s: RunStats, signal: AbortSignal) => ({
    signal,
    now,
    timeoutMs: ctx.timeoutMs,
    retries: ctx.retries,
    onRetry: (step: Step, failure: AttemptFailure) => {
      s.data.retries += 1;
      emit({ stage: 'retry', step, failure });
    },
  });

  /** Records how a run ended and passes the error on. */
  const fail = (s: RunStats, runSignal: AbortSignal) => (e: unknown) => {
    s.data.aborted = runSignal.aborted;
    s.data.status = runSignal.aborted ? 'aborted' : 'error';
    s.data.timings.total = round(now() - start);
    throw e;
  };

  // ① passage ----------------------------------------------------------------------------------
  const generated = (async (): Promise<Passage> => {
    if (!lm) throw new ModelNotReadyError('unavailable');
    emit({ stage: 'passage' });
    const r = await generatePassage(
      lm,
      {
        lang: opts.lang,
        category: opts.category,
        length: opts.length,
        difficulty: opts.difficulty,
        subtopic,
      },
      {
        ...call(stats, userSignal),
        onPartial: (partial) => emit({ stage: 'passage-partial', partial }),
      },
    );
    stats.data.timings.passage = r.timings.passageMs + r.timings.continuationMs;
    stats.data.continuations = r.continuations;
    stats.data.passageUnits = r.units;
    return r.passage;
  })().catch(fail(stats, userSignal));

  // ② - ④ questions -----------------------------------------------------------------------------
  const runQuestions = async (
    passage: Passage,
    s: RunStats,
    deadline: Deadline,
    runSignal: AbortSignal,
    runStart: number,
  ): Promise<QuestionSet> => {
    const signal = AbortSignal.any([runSignal, deadline.signal]);
    const text = passageText(passage);
    const valid: Question[] = [];
    try {
      for (
        let attempt = 1;
        valid.length < target && attempt <= 1 + limits.maxRefills;
        attempt += 1
      ) {
        signal.throwIfAborted();
        s.data.attempts = attempt;
        const needed = target - valid.length;
        emit({ stage: 'questions', attempt, needed });
        const t0 = now();
        let raws: Awaited<ReturnType<typeof generateQuestions>>;
        try {
          raws = await generateQuestions(lm as LMStatic, passage, opts.lang, needed, {
            ...call(s, signal),
            avoid: valid.map((q) => q.question),
          });
        } catch (e) {
          if (!(e instanceof GenerationError)) throw e;
          s.data.errors += 1;
          continue;
        } finally {
          s.data.timings.questions += round(now() - t0);
        }
        s.reject('schema', needed - raws.length);
        const candidates: Question[] = [];
        for (const r of raws) {
          if (r.ok) candidates.push(shuffleChoices(r.raw, rng));
          else s.reject('schema');
        }
        emit({ stage: 'verify', attempt, candidates: candidates.length });
        const t1 = now();
        // ③-b only for questions that passed the checks without AI (saves a long prompt)
        const solvable = candidates
          .map((q, i) => ({ q, i }))
          .filter(({ q }) => precheckQuestion(text, opts.lang, q).length === 0);
        const answers: (number | null)[] = candidates.map(() => null);
        if (solvable.length > 0) {
          try {
            const solved = await solveIndependently(
              lm as LMStatic,
              passage,
              opts.lang,
              solvable.map((x) => x.q),
              call(s, signal),
            );
            solvable.forEach((x, k) => {
              answers[x.i] = solved[k] ?? null;
            });
          } catch (e) {
            if (!(e instanceof GenerationError)) throw e;
            s.data.errors += 1;
          }
        }
        s.data.timings.verify += round(now() - t1);
        const result = filterValid(text, opts.lang, candidates, answers);
        // a refill may ask an accepted question again in other words (`avoid` is only a hint)
        const accepted: Question[] = [];
        for (const q of result.valid) {
          if (accepted.length >= needed) break;
          if ([...valid, ...accepted].some((v) => isSameQuestion(v, q))) s.reject('duplicate');
          else accepted.push(q);
        }
        valid.push(...accepted);
        s.data.passed += accepted.length;
        for (const r of result.rejected) for (const reason of r.reasons) s.reject(reason);
        emit({ stage: 'questions-progress', valid: valid.length, target });
      }
    } catch (e) {
      // the time limit ends refilling with what we have; the user's abort is passed on
      if (runSignal.aborted || !deadline.signal.aborted) throw e;
      s.data.timedOut = true;
    } finally {
      deadline.clear();
    }
    s.data.finalCount = valid.length;
    s.data.status = valid.length >= minQuestions ? 'ready' : 'insufficient';
    s.data.timings.total = round(now() - runStart);
    const set: QuestionSet = { status: s.data.status, questions: valid, stats: s.snapshot() };
    emit({ stage: 'questions-ready', result: set });
    return set;
  };

  let runCtrl = new AbortController();
  let deadline = new Deadline();
  userSignal.addEventListener('abort', () => deadline.clear(), { once: true });

  const firstRun = (): Promise<QuestionSet> => {
    const s = stats;
    const runSignal = AbortSignal.any([userSignal, runCtrl.signal]);
    const d = deadline;
    const ready =
      mode === 'read-while-generating'
        ? generated.then((p) => {
            emit({ stage: 'passage-ready', passage: p });
            return p;
          })
        : generated.then((p) => {
            // nobody is reading yet: the time limit starts when the passage is ready
            d.start(limits.afterReadMs);
            return p;
          });
    return ready.then((p) => runQuestions(p, s, d, runSignal, start)).catch(fail(s, runSignal));
  };

  let questions = firstRun();
  questions.catch(noop);

  const passage: Promise<Passage> =
    mode === 'read-while-generating'
      ? generated
      : generated.then((p) =>
          questions.then(() => {
            emit({ stage: 'passage-ready', passage: p });
            return p;
          }),
        );
  passage.catch(noop);

  let run = 1;
  return {
    passage,
    get questions() {
      return questions;
    },
    readingDone() {
      deadline.start(limits.afterReadMs);
    },
    regenerateQuestions() {
      runCtrl.abort(new DOMException('replaced by a new question set', 'AbortError'));
      deadline.clear();
      runCtrl = new AbortController();
      deadline = new Deadline();
      run += 1;
      const previous = stats.data;
      const s = new RunStats({
        ...baseStats(run),
        timings: { ...baseStats(run).timings, passage: previous.timings.passage },
        continuations: previous.continuations,
        passageUnits: previous.passageUnits,
      });
      stats = s;
      const runSignal = AbortSignal.any([userSignal, runCtrl.signal]);
      const d = deadline;
      // the reader has already finished: the time limit starts now
      d.start(limits.afterReadMs);
      const runStart = now();
      questions = generated
        .then((p) => runQuestions(p, s, d, runSignal, runStart))
        .catch(fail(s, runSignal));
      questions.catch(noop);
      return questions;
    },
    stats() {
      return stats.snapshot();
    },
  };
}
