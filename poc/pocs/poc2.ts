// PoC-2: generation time and quality of passage -> questions -> verification
// (design-speed-reading.md §3.2), frame drops during inference, 5 example sentences.
import {
  type Clock,
  createIfAvailable,
  errorInfo,
  type LMSession,
  type LMStatic,
  round,
  skipReason,
  streamPrompt,
  textLanguageOptions,
  withTimeout,
} from '../lib/ai';
import {
  answersSchema,
  examplesSchema,
  type Passage,
  parseJson,
  passageSchema,
  type Question,
  questionsSchema,
  type Validation,
  validateAnswers,
  validateExamples,
  validatePassage,
  validateQuestions,
} from '../lib/schema';
import {
  type CancelRafFn,
  type FrameRecorder,
  type RafFn,
  type RecordedFrameStats,
  startFrameRecorder,
  summarize,
} from '../lib/stats';
import { countUnits, hasDuplicateChoices, matchEvidence, usesSpaces } from '../lib/text';
import { type PocContext, type PocDefinition, splitList, throwIfAborted } from './types';

export type LengthKey = 'short' | 'medium' | 'long';
export type Stage = 'passage' | 'questions' | 'solve';
export type RunOutcome = 'ok' | 'skipped' | 'invalid-passage' | 'timeout' | 'error';

/** Target length (design-speed-reading.md §3.3). */
export function targetLength(
  lang: string,
  length: LengthKey,
): { count: number; unit: 'words' | 'characters' } {
  const spaces = usesSpaces(lang);
  const table = { short: [200, 400], medium: [400, 800], long: [700, 1400] } as const;
  const [w, c] = table[length];
  return spaces ? { count: w, unit: 'words' } : { count: c, unit: 'characters' };
}

export function languageName(lang: string): string {
  try {
    return new Intl.DisplayNames(['en'], { type: 'language' }).of(lang) ?? lang;
  } catch {
    return lang;
  }
}

export const CATEGORIES = ['science', 'history', 'daily life', 'travel', 'technology', 'nature'];

/** Same category sequence for every language/length pair, so pairs are comparable. */
export function categoryFor(rep: number): string {
  return CATEGORIES[rep % CATEGORIES.length] ?? 'science';
}

export const QUESTION_COUNT = 5;
export const DEFAULT_TIMEOUT_SEC = 180;
/** Below this many attempts per pair, the 80% pass-rate criterion is not reliable. */
export const RELIABLE_ATTEMPTS = 10;

export function passagePrompt(
  lang: string,
  length: LengthKey,
  category: string,
): { system: string; user: string } {
  const t = targetLength(lang, length);
  const name = languageName(lang);
  return {
    system:
      'You write original reading-practice passages for a speed reading trainer. Follow the requested language and length exactly. Output only JSON.',
    user: `Write an original ${category} passage in ${name} of about ${t.count} ${t.unit}. Difficulty: intermediate. Include concrete, specific details (names, numbers, places, reasons) rather than general statements. Return JSON with "title" (string) and "paragraphs" (array of paragraph strings). Write the title and all paragraphs in ${name}.`,
  };
}

export function questionsPrompt(lang: string, passageText: string, n: number): string {
  const name = languageName(lang);
  return `Passage:\n"""\n${passageText}\n"""\n\nCreate ${n} multiple-choice comprehension questions in ${name} that can only be answered by reading this passage (not by general knowledge). Each question has exactly 4 choices with one correct answer; "answerIndex" is the index (0-3) of the correct choice. "evidence" must be a sentence copied exactly from the passage that proves the answer.`;
}

export function solvePrompt(passageText: string, questions: Question[]): string {
  const list = questions
    .map(
      (q, i) => `${i + 1}. ${q.question}\n${q.choices.map((c, j) => `   ${j}) ${c}`).join('\n')}`,
    )
    .join('\n');
  return `Passage:\n"""\n${passageText}\n"""\n\nAnswer each question using only the passage. Return the index (0-3) of the correct choice for each question, in order.\n\n${list}`;
}

export interface QuestionCheck {
  evidence: ReturnType<typeof matchEvidence>;
  duplicateChoices: boolean;
  independentAnswer: number | null;
  answerMatches: boolean;
  passed: boolean;
}

/** ③-c: a question passes when evidence matches, the independent answer agrees and choices are distinct. */
export function checkQuestions(
  lang: string,
  passageText: string,
  questions: Question[],
  answers: number[] | null,
): QuestionCheck[] {
  return questions.map((q, i) => {
    const evidence = matchEvidence(passageText, q.evidence, lang);
    const duplicateChoices = hasDuplicateChoices(q.choices);
    const independentAnswer = answers?.[i] ?? null;
    const answerMatches = independentAnswer === q.answerIndex;
    return {
      evidence,
      duplicateChoices,
      independentAnswer,
      answerMatches,
      passed: evidence.kind !== 'none' && answerMatches && !duplicateChoices,
    };
  });
}

interface SessionInfo {
  createMs: number;
  contextWindow?: number;
  contextUsage?: number;
}

type SessionResult<T> =
  | { skipped: string; availability: Availability }
  | ({ value: T } & SessionInfo);

/** Creates a session only if available, runs fn, records create time and context usage. */
async function withSession<T>(
  lm: LMStatic,
  options: LanguageModelCreateOptions,
  now: Clock,
  fn: (s: LMSession) => Promise<T>,
): Promise<SessionResult<T>> {
  const t = now();
  const created = await createIfAvailable(lm, options);
  if (!created.session) {
    return { skipped: skipReason(created.availability), availability: created.availability };
  }
  const createMs = round(now() - t);
  const s = created.session;
  try {
    const value = await fn(s);
    return { value, createMs, contextWindow: s.contextWindow, contextUsage: s.contextUsage };
  } finally {
    s.destroy();
  }
}

function sessionOptions(
  lang: string,
  signal: AbortSignal,
  system: string | null,
): LanguageModelCreateOptions {
  return {
    ...textLanguageOptions(['en', lang], [lang]),
    signal,
    ...(system ? { initialPrompts: [{ role: 'system' as const, content: system }] } : {}),
  };
}

export interface ExerciseOptions {
  /** Per-stage timeout (create + prompt). */
  timeoutMs: number;
  /** Called when a stage starts (used to split frame statistics per stage). */
  onStage?: (stage: Stage) => void;
}

/**
 * One passage -> questions -> independent solve run. Never throws except on user abort:
 * every failure is recorded with `outcome` and the failing `stage`.
 */
export async function runExercise(
  lm: LMStatic,
  lang: string,
  length: LengthKey,
  category: string,
  signal: AbortSignal,
  now: Clock,
  opts: ExerciseOptions,
): Promise<Record<string, unknown>> {
  const start = now();
  const result: Record<string, unknown> = {
    lang,
    length,
    category,
    target: targetLength(lang, length),
  };
  let stage: Stage = 'passage';
  const begin = (s: Stage): AbortSignal => {
    stage = s;
    opts.onStage?.(s);
    return withTimeout(signal, opts.timeoutMs);
  };
  const finish = (outcome: RunOutcome): Record<string, unknown> => {
    result.outcome = outcome;
    result.totalMs = round(now() - start);
    return result;
  };

  try {
    // ① passage (streaming)
    const p = passagePrompt(lang, length, category);
    const pSignal = begin('passage');
    const passage = await withSession(lm, sessionOptions(lang, pSignal, p.system), now, (s) =>
      streamPrompt(s, p.user, { responseConstraint: passageSchema, signal: pSignal }, now),
    );
    if ('skipped' in passage) {
      result.skipped = passage.skipped;
      result.availability = passage.availability;
      return finish('skipped');
    }
    const parsedPassage = parseJson(passage.value.text);
    const vPassage: Validation<Passage> = parsedPassage.ok
      ? validatePassage(parsedPassage.value)
      : { ok: false, errors: parsedPassage.errors };
    const passageInfo: Record<string, unknown> = {
      createMs: passage.createMs,
      firstChunkMs: passage.value.firstChunkMs,
      totalMs: passage.value.totalMs,
      chunks: passage.value.chunks,
      contextWindow: passage.contextWindow,
      contextUsage: passage.contextUsage,
      valid: vPassage.ok,
      errors: vPassage.errors,
    };
    result.passage = passageInfo;
    if (!vPassage.ok || !vPassage.value) {
      passageInfo.raw = passage.value.text;
      return finish('invalid-passage');
    }
    const passageText = vPassage.value.paragraphs.join('\n\n');
    passageInfo.title = vPassage.value.title;
    passageInfo.units = countUnits(passageText, lang);
    passageInfo.text = passageText;

    // ② questions
    const qSignal = begin('questions');
    const qStart = now();
    const questions = await withSession(lm, sessionOptions(lang, qSignal, null), now, (s) =>
      s.prompt(questionsPrompt(lang, passageText, QUESTION_COUNT), {
        responseConstraint: questionsSchema(QUESTION_COUNT),
        signal: qSignal,
      }),
    );
    if ('skipped' in questions) {
      result.skipped = questions.skipped;
      return finish('skipped');
    }
    const parsedQ = parseJson(questions.value);
    const vQ = parsedQ.ok ? validateQuestions(parsedQ.value, QUESTION_COUNT) : parsedQ;
    const qs = vQ.ok ? ((vQ.value as Question[] | undefined) ?? []) : [];
    result.questions = {
      ms: round(now() - qStart),
      createMs: questions.createMs,
      contextWindow: questions.contextWindow,
      contextUsage: questions.contextUsage,
      valid: vQ.ok,
      errors: vQ.errors,
      ...(vQ.ok ? { items: qs } : { raw: questions.value }),
    };

    // ③-b independent solve (only when questions are valid)
    let answers: number[] | null = null;
    if (qs.length > 0) {
      const sSignal = begin('solve');
      const sStart = now();
      const solved = await withSession(lm, sessionOptions(lang, sSignal, null), now, (s) =>
        s.prompt(solvePrompt(passageText, qs), {
          responseConstraint: answersSchema(qs.length),
          signal: sSignal,
        }),
      );
      if ('skipped' in solved) {
        result.skipped = solved.skipped;
        return finish('skipped');
      }
      const parsedA = parseJson(solved.value);
      const vA = parsedA.ok ? validateAnswers(parsedA.value, qs.length) : parsedA;
      answers = vA.ok ? ((vA.value as number[] | undefined) ?? null) : null;
      result.solve = {
        ms: round(now() - sStart),
        createMs: solved.createMs,
        contextWindow: solved.contextWindow,
        contextUsage: solved.contextUsage,
        ok: vA.ok,
        errors: vA.errors,
        answers,
        ...(vA.ok ? {} : { raw: solved.value }),
      };
    }

    const checks = checkQuestions(lang, passageText, qs, answers);
    const passedCount = checks.filter((c) => c.passed).length;
    result.checks = checks;
    result.passedCount = passedCount;
    result.atLeast3Passed = passedCount >= 3;
    return finish('ok');
  } catch (e) {
    if (signal.aborted) throw e;
    result.failedStage = stage;
    result.error = errorInfo(e);
    return finish(errorInfo(e).name === 'TimeoutError' ? 'timeout' : 'error');
  }
}

/** Language-learning: 5 example sentences in one call (goal: within 15 s). */
export async function runExamples(
  lm: LMStatic,
  learn: string,
  explain: string,
  signal: AbortSignal,
  now: Clock,
  timeoutMs: number,
): Promise<Record<string, unknown>> {
  const start = now();
  const base = { learn, explain };
  const callSignal = withTimeout(signal, timeoutMs);
  try {
    const r = await withSession(
      lm,
      {
        ...textLanguageOptions(['en', explain, learn], [learn, explain]),
        signal: callSignal,
        initialPrompts: [
          {
            role: 'system',
            content: 'You create example sentences for language learners. Output only JSON.',
          },
        ],
      },
      now,
      (s) =>
        s.prompt(
          `Create 5 natural example sentences in ${languageName(learn)} about "ordering at a cafe" for an intermediate learner. For each, give "sentence" (in ${languageName(learn)}), "reading" (pronunciation guide: hiragana for Japanese, otherwise repeat the sentence) and "translation" (in ${languageName(explain)}).`,
          { responseConstraint: examplesSchema(5), signal: callSignal },
        ),
    );
    if ('skipped' in r) return { ...base, outcome: 'skipped', skipped: r.skipped };
    const parsed = parseJson(r.value);
    const v = parsed.ok ? validateExamples(parsed.value, 5) : parsed;
    return {
      ...base,
      outcome: v.ok ? 'ok' : 'invalid',
      ms: round(now() - start),
      createMs: r.createMs,
      errors: v.errors,
      ...(v.ok ? { sentences: v.value } : { raw: r.value }),
    };
  } catch (e) {
    if (signal.aborted) throw e;
    const error = errorInfo(e);
    return {
      ...base,
      outcome: error.name === 'TimeoutError' ? 'timeout' : 'error',
      ms: round(now() - start),
      error,
    };
  }
}

function countBy(values: unknown[]): Record<string, number> {
  const out: Record<string, number> = {};
  for (const v of values) out[String(v)] = (out[String(v)] ?? 0) + 1;
  return out;
}

/**
 * Per language/length summary. The pass-rate denominator is every attempt, including skipped,
 * invalid, timed-out and failed ones (they count as 0 passed questions).
 */
export function summarizeRuns(runs: Record<string, unknown>[]): Record<string, unknown>[] {
  const groups = new Map<string, Record<string, unknown>[]>();
  for (const r of runs) {
    const key = `${String(r.lang)}/${String(r.length)}`;
    groups.set(key, [...(groups.get(key) ?? []), r]);
  }
  return [...groups.entries()].map(([key, rs]) => {
    const ok = rs.filter((r) => r.outcome === 'ok');
    const num = (list: Record<string, unknown>[], f: (r: Record<string, unknown>) => unknown) =>
      list.map(f).filter((x): x is number => typeof x === 'number');
    const sub = (r: Record<string, unknown>, k: string) =>
      (r[k] as Record<string, unknown> | undefined) ?? {};
    const passed = rs.map((r) => (typeof r.passedCount === 'number' ? r.passedCount : 0));
    return {
      key,
      attempts: rs.length,
      outcomes: countBy(rs.map((r) => r.outcome)),
      questionsInvalid: ok.filter((r) => sub(r, 'questions').valid === false).length,
      solveFailed: ok.filter((r) => r.solve !== undefined && sub(r, 'solve').ok === false).length,
      firstAttemptCreateMs: num(rs.slice(0, 1), (r) => sub(r, 'passage').createMs)[0] ?? null,
      createMs: summarize(num(rs, (r) => sub(r, 'passage').createMs)),
      firstChunkMs: summarize(num(rs, (r) => sub(r, 'passage').firstChunkMs)),
      passageMs: summarize(num(rs, (r) => sub(r, 'passage').totalMs)),
      totalMs: summarize(num(ok, (r) => r.totalMs)),
      units: summarize(num(rs, (r) => (sub(r, 'passage').units as { count?: number })?.count)),
      passedCount: summarize(passed),
      questionPassRate: summarize(passed.map((p) => p / QUESTION_COUNT)),
      atLeast3PassedRate: rs.filter((r) => r.atLeast3Passed === true).length / rs.length,
      ...(rs.length < RELIABLE_ATTEMPTS
        ? {
            note: `only ${rs.length} attempts: too few to judge the 80% criterion (re-run with ${RELIABLE_ATTEMPTS})`,
          }
        : {}),
    };
  });
}

/** Example timing uses valid results only; skipped / invalid / failed ones are counted apart. */
export function summarizeExamples(examples: Record<string, unknown>[]): Record<string, unknown> {
  const validMs = examples
    .filter((e) => e.outcome === 'ok')
    .map((e) => e.ms)
    .filter((x): x is number => typeof x === 'number');
  return {
    attempted: examples.length,
    outcomes: countBy(examples.map((e) => e.outcome)),
    validMs: summarize(validMs),
    validWithin15s: validMs.filter((m) => m <= 15000).length,
  };
}

interface FrameTools {
  raf: RafFn;
  cancel: CancelRafFn;
}

function defaultFrameTools(): FrameTools {
  return {
    raf: requestAnimationFrame.bind(globalThis),
    cancel: cancelAnimationFrame.bind(globalThis),
  };
}

export async function runPoc2(ctx: PocContext): Promise<Record<string, unknown>> {
  const lm = ctx.lm;
  if (!lm) return { skipped: 'no LanguageModel' };
  const langs = splitList(ctx.options.langs);
  const lengths = splitList(ctx.options.lengths).filter((l): l is LengthKey =>
    ['short', 'medium', 'long'].includes(l),
  );
  const reps = Math.max(1, Math.min(20, Number.parseInt(ctx.options.reps ?? '3', 10) || 3));
  const timeoutSec = Math.max(
    10,
    Number.parseInt(ctx.options.timeoutSec ?? '', 10) || DEFAULT_TIMEOUT_SEC,
  );
  const timeoutMs = timeoutSec * 1000;
  const idleMs = Number.parseInt(ctx.options.idleMs ?? '2000', 10);
  const frames = ctx.frames ?? defaultFrameTools();

  const pre = await lm.availability(textLanguageOptions(['en'], ['en']));
  if (pre !== 'available') return { skipped: skipReason(pre), availability: pre };

  // Track visibility: rAF pauses in hidden tabs, so intervals spanning a hidden period are dropped.
  let current: FrameRecorder | null = null;
  const hiddenEvents: { atMs: number }[] = [];
  const doc = globalThis.document as Document | undefined;
  const onVisibility = (): void => {
    if (doc?.visibilityState === 'hidden') {
      hiddenEvents.push({ atMs: round(ctx.now()) });
      current?.markHidden();
    }
  };
  doc?.addEventListener('visibilitychange', onVisibility);

  const settings = { langs, lengths, reps, timeoutSec, questionCount: QUESTION_COUNT };
  const runs: Record<string, unknown>[] = [];
  const examples: Record<string, unknown>[] = [];
  let idleFrames: RecordedFrameStats | null = null;
  const snapshot = (): Record<string, unknown> => ({
    settings,
    summary: summarizeRuns(runs),
    exampleSummary: summarizeExamples(examples),
    idleFrames,
    hiddenEvents,
    runs,
    examples,
  });

  try {
    ctx.log(`推論していない状態のフレーム間隔を計測中（${idleMs / 1000} 秒）…`);
    current = startFrameRecorder(frames.raf, frames.cancel, ctx.onFrame);
    await new Promise((r) => setTimeout(r, idleMs));
    idleFrames = current.stop();
    current = null;

    let attempt = 0;
    const total = langs.length * lengths.length * reps;
    for (const lang of langs) {
      for (const length of lengths) {
        for (let rep = 0; rep < reps; rep += 1) {
          throwIfAborted(ctx.signal);
          attempt += 1;
          const category = categoryFor(rep);
          ctx.log(`生成 ${attempt}/${total}: ${lang} / ${length} / ${category}`);
          const stageFrames: Partial<Record<Stage, RecordedFrameStats>> = {};
          let stageName: Stage | null = null;
          const closeStage = (): void => {
            if (current && stageName) stageFrames[stageName] = current.stop();
            current = null;
          };
          try {
            const run = await runExercise(lm, lang, length, category, ctx.signal, ctx.now, {
              timeoutMs,
              onStage: (s) => {
                closeStage();
                stageName = s;
                current = startFrameRecorder(frames.raf, frames.cancel, ctx.onFrame);
              },
            });
            closeStage();
            runs.push({ attempt, rep, ...run, frames: stageFrames });
            const p = run.passage as { text?: string } | undefined;
            if (p?.text) ctx.shared.passages.push({ lang, text: p.text });
          } finally {
            closeStage();
          }
          ctx.partial(snapshot());
        }
      }
    }

    for (const pair of splitList(ctx.options.examplePairs)) {
      const [learn, explain] = pair.split('>');
      if (!learn || !explain) continue;
      for (let rep = 0; rep < reps; rep += 1) {
        throwIfAborted(ctx.signal);
        ctx.log(`例文 5 件: ${learn}（解説 ${explain}） ${rep + 1}/${reps}`);
        examples.push({
          rep,
          ...(await runExamples(lm, learn, explain, ctx.signal, ctx.now, timeoutMs)),
        });
        ctx.partial(snapshot());
      }
    }
    return snapshot();
  } finally {
    current?.stop();
    doc?.removeEventListener('visibilitychange', onVisibility);
  }
}

export const poc2: PocDefinition = {
  id: 'poc2',
  title: 'PoC-2 生成速度・品質・フレーム落ち',
  summary:
    '文章（ストリーミング）→ 問題 5 問 → 別セッションでの独立解答を、言語 × 長さ × 回数だけ実行。根拠照合と解答一致の通過率、段ごとの requestAnimationFrame の間隔、セッション作成時間、例文 5 件の生成時間を記録します。',
  instructions: [
    '時間がかかります（既定の設定で 10〜60 分程度）。実行中はこのタブを前面に出したままにしてください（裏に回った区間はフレーム計測から除外し、hiddenEvents に記録します）。',
    '下の黒い枠は速読表示の代わりに文字を切り替えています。カクつきが見えたらメモしてください。',
    '途中で中断しても、それまでの結果は JSON に残ります。',
  ],
  options: [
    { key: 'langs', label: '言語（カンマ区切り）', defaultValue: 'en,ja' },
    { key: 'lengths', label: '長さ（short,medium,long）', defaultValue: 'short,medium,long' },
    {
      key: 'reps',
      label:
        '各組み合わせの回数（設計は 10 回。まず 3 回を推奨。3 回では通過率 80% の判定には不足）',
      defaultValue: '3',
    },
    {
      key: 'timeoutSec',
      label: '1 段（文章 / 問題 / 解答）あたりのタイムアウト（秒）',
      defaultValue: String(DEFAULT_TIMEOUT_SEC),
    },
    { key: 'examplePairs', label: '例文の組（学習言語>解説言語）', defaultValue: 'en>ja,ja>en' },
  ],
  run: runPoc2,
};
