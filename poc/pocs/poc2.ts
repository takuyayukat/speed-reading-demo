// PoC-2: generation time and quality of passage -> questions -> verification
// (design-speed-reading.md §3.2), frame drops during inference, 5 example sentences.
import {
  type Clock,
  createIfAvailable,
  type LMStatic,
  NOT_DOWNLOADED_REASON,
  round,
  streamPrompt,
  textLanguageOptions,
  timed,
} from '../lib/ai';
import {
  answersSchema,
  examplesSchema,
  parseJson,
  passageSchema,
  type Question,
  questionsSchema,
  validateAnswers,
  validateExamples,
  validatePassage,
  validateQuestions,
} from '../lib/schema';
import { startFrameRecorder, summarize } from '../lib/stats';
import { countUnits, hasDuplicateChoices, matchEvidence, usesSpaces } from '../lib/text';
import { type PocContext, type PocDefinition, splitList, throwIfAborted } from './types';

export type LengthKey = 'short' | 'medium' | 'long';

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

const CATEGORIES = ['science', 'history', 'daily life', 'travel', 'technology', 'nature'];

export const QUESTION_COUNT = 5;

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

async function withSession<T>(
  lm: LMStatic,
  lang: string,
  signal: AbortSignal,
  system: string | null,
  fn: (s: Awaited<ReturnType<LMStatic['create']>>) => Promise<T>,
): Promise<T | { skipped: string }> {
  const created = await createIfAvailable(lm, {
    ...textLanguageOptions(lang === 'en' ? ['en'] : ['en', lang], [lang]),
    signal,
    ...(system ? { initialPrompts: [{ role: 'system' as const, content: system }] } : {}),
  });
  if (!created.session) return { skipped: NOT_DOWNLOADED_REASON };
  try {
    return await fn(created.session);
  } finally {
    created.session.destroy();
  }
}

/** One passage -> questions -> independent solve run. */
export async function runExercise(
  lm: LMStatic,
  lang: string,
  length: LengthKey,
  category: string,
  signal: AbortSignal,
  now: Clock,
): Promise<Record<string, unknown>> {
  const start = now();
  const p = passagePrompt(lang, length, category);
  const passage = await withSession(lm, lang, signal, p.system, async (s) => {
    const r = await streamPrompt(s, p.user, { responseConstraint: passageSchema, signal }, now);
    const parsed = parseJson(r.text);
    const v = parsed.ok ? validatePassage(parsed.value) : parsed;
    return {
      ...r,
      valid: v.ok,
      errors: v.errors,
      value: v.ok ? (v.value as { title: string; paragraphs: string[] }) : null,
    };
  });
  if ('skipped' in passage) return passage;
  if (!passage.value) {
    return { lang, length, category, passage: { ...passage, value: undefined, raw: passage.text } };
  }
  const passageText = passage.value.paragraphs.join('\n\n');
  const units = countUnits(passageText, lang);
  throwIfAborted(signal);

  const qStart = now();
  const questions = await withSession(lm, lang, signal, null, async (s) => {
    const raw = await s.prompt(questionsPrompt(lang, passageText, QUESTION_COUNT), {
      responseConstraint: questionsSchema(QUESTION_COUNT),
      signal,
    });
    const parsed = parseJson(raw);
    return parsed.ok ? validateQuestions(parsed.value, QUESTION_COUNT) : parsed;
  });
  const questionsMs = round(now() - qStart);
  if ('skipped' in questions) return questions;
  const qs = (questions.value as Question[] | undefined) ?? [];
  throwIfAborted(signal);

  const sStart = now();
  const solved =
    qs.length > 0
      ? await withSession(lm, lang, signal, null, async (s) => {
          const raw = await s.prompt(solvePrompt(passageText, qs), {
            responseConstraint: answersSchema(qs.length),
            signal,
          });
          const parsed = parseJson(raw);
          return parsed.ok ? validateAnswers(parsed.value, qs.length) : parsed;
        })
      : { ok: false, errors: ['no questions'], value: undefined };
  const solveMs = round(now() - sStart);
  const answers = 'skipped' in solved ? null : ((solved.value as number[] | undefined) ?? null);
  const checks = checkQuestions(lang, passageText, qs, answers);
  const passedCount = checks.filter((c) => c.passed).length;

  return {
    lang,
    length,
    category,
    target: targetLength(lang, length),
    passage: {
      firstChunkMs: passage.firstChunkMs,
      totalMs: passage.totalMs,
      chunks: passage.chunks,
      units,
      title: passage.value.title,
      text: passageText,
    },
    questions: { ms: questionsMs, valid: questions.ok, errors: questions.errors, items: qs },
    solve: { ms: solveMs, answers, errors: 'skipped' in solved ? [solved.skipped] : solved.errors },
    checks,
    passedCount,
    atLeast3Passed: passedCount >= 3,
    totalMs: round(now() - start),
  };
}

/** Language-learning: 5 example sentences in one call (goal: within 15 s). */
export async function runExamples(
  lm: LMStatic,
  learn: string,
  explain: string,
  signal: AbortSignal,
  now: Clock,
): Promise<Record<string, unknown>> {
  const r = await timed(async () => {
    const created = await createIfAvailable(lm, {
      ...textLanguageOptions(['en', explain, learn], [learn, explain]),
      signal,
      initialPrompts: [
        {
          role: 'system',
          content: 'You create example sentences for language learners. Output only JSON.',
        },
      ],
    });
    if (!created.session) return { skipped: NOT_DOWNLOADED_REASON };
    try {
      const raw = await created.session.prompt(
        `Create 5 natural example sentences in ${languageName(learn)} about "ordering at a cafe" for an intermediate learner. For each, give "sentence" (in ${languageName(learn)}), "reading" (pronunciation guide: hiragana for Japanese, otherwise repeat the sentence) and "translation" (in ${languageName(explain)}).`,
        { responseConstraint: examplesSchema(5), signal },
      );
      const parsed = parseJson(raw);
      const v = parsed.ok ? validateExamples(parsed.value, 5) : parsed;
      return { valid: v.ok, errors: v.errors, sentences: v.value };
    } finally {
      created.session.destroy();
    }
  }, now);
  return { learn, explain, ...r };
}

export function summarizeRuns(runs: Record<string, unknown>[]): Record<string, unknown>[] {
  const groups = new Map<string, Record<string, unknown>[]>();
  for (const r of runs) {
    if (typeof r.lang !== 'string' || typeof r.passedCount !== 'number') continue;
    const key = `${r.lang}/${String(r.length)}`;
    groups.set(key, [...(groups.get(key) ?? []), r]);
  }
  return [...groups.entries()].map(([key, rs]) => {
    const num = (f: (r: Record<string, unknown>) => unknown): number[] =>
      rs.map(f).filter((x): x is number => typeof x === 'number');
    const passage = (r: Record<string, unknown>) => r.passage as Record<string, unknown>;
    return {
      key,
      runs: rs.length,
      firstChunkMs: summarize(num((r) => passage(r).firstChunkMs)),
      passageMs: summarize(num((r) => passage(r).totalMs)),
      totalMs: summarize(num((r) => r.totalMs)),
      units: summarize(num((r) => (passage(r).units as { count: number }).count)),
      passedCount: summarize(num((r) => r.passedCount)),
      atLeast3PassedRate: rs.filter((r) => r.atLeast3Passed).length / rs.length,
    };
  });
}

function measureIdleFrames(
  ms: number,
  onFrame?: (t: number) => void,
): Promise<ReturnType<ReturnType<typeof startFrameRecorder>['stop']>> {
  const rec = startFrameRecorder(
    requestAnimationFrame.bind(globalThis),
    cancelAnimationFrame.bind(globalThis),
    onFrame,
  );
  return new Promise((resolve) => setTimeout(() => resolve(rec.stop()), ms));
}

export async function runPoc2(ctx: PocContext): Promise<Record<string, unknown>> {
  const lm = ctx.lm;
  if (!lm) return { skipped: 'no LanguageModel' };
  const langs = splitList(ctx.options.langs);
  const lengths = splitList(ctx.options.lengths).filter((l): l is LengthKey =>
    ['short', 'medium', 'long'].includes(l),
  );
  const reps = Math.max(1, Math.min(20, Number.parseInt(ctx.options.reps ?? '3', 10) || 3));

  const pre = await lm.availability(textLanguageOptions(['en'], ['en']));
  if (pre !== 'available') return { skipped: NOT_DOWNLOADED_REASON, availability: pre };

  ctx.log('推論していない状態のフレーム間隔を計測中（2 秒）…');
  const idleFrames = await measureIdleFrames(2000, ctx.onFrame);

  const runs: Record<string, unknown>[] = [];
  let i = 0;
  const total = langs.length * lengths.length * reps;
  for (const lang of langs) {
    for (const length of lengths) {
      for (let rep = 0; rep < reps; rep += 1) {
        throwIfAborted(ctx.signal);
        i += 1;
        const category = CATEGORIES[(i - 1) % CATEGORIES.length] ?? 'science';
        ctx.log(`生成 ${i}/${total}: ${lang} / ${length} / ${category}`);
        const rec = startFrameRecorder(
          requestAnimationFrame.bind(globalThis),
          cancelAnimationFrame.bind(globalThis),
          ctx.onFrame,
        );
        try {
          const run = await runExercise(lm, lang, length, category, ctx.signal, ctx.now);
          const frames = rec.stop();
          runs.push({ rep, ...run, framesDuringInference: frames });
          const p = run.passage as { text?: string } | undefined;
          if (p?.text) ctx.shared.passages.push({ lang, text: p.text });
        } catch (e) {
          rec.stop();
          if ((e as Error).name === 'AbortError') throw e;
          runs.push({
            rep,
            lang,
            length,
            error: { name: (e as Error).name, message: (e as Error).message },
          });
        }
      }
    }
  }

  const examples: Record<string, unknown>[] = [];
  const pairs = splitList(ctx.options.examplePairs);
  for (const pair of pairs) {
    const [learn, explain] = pair.split('>');
    if (!learn || !explain) continue;
    for (let rep = 0; rep < reps; rep += 1) {
      throwIfAborted(ctx.signal);
      ctx.log(`例文 5 件: ${learn}（解説 ${explain}） ${rep + 1}/${reps}`);
      examples.push({ rep, ...(await runExamples(lm, learn, explain, ctx.signal, ctx.now)) });
    }
  }
  const exampleMs = examples.map((e) => e.ms).filter((x): x is number => typeof x === 'number');

  return {
    settings: { langs, lengths, reps, questionCount: QUESTION_COUNT },
    summary: summarizeRuns(runs),
    exampleSummary: {
      ms: summarize(exampleMs),
      within15s: exampleMs.filter((m) => m <= 15000).length,
    },
    idleFrames,
    runs,
    examples,
  };
}

export const poc2: PocDefinition = {
  id: 'poc2',
  title: 'PoC-2 生成速度・品質・フレーム落ち',
  summary:
    '文章（ストリーミング）→ 問題 5 問 → 別セッションでの独立解答を、言語 × 長さ × 回数だけ実行。根拠照合と解答一致の通過率、推論中の requestAnimationFrame の間隔、例文 5 件の生成時間を記録します。',
  instructions: [
    '時間がかかります（設定次第で数分〜数十分）。実行中はこのタブを前面に出したままにしてください（裏に回るとフレーム計測が止まります）。',
    '下の黒い枠は速読表示の代わりに毎フレーム文字を切り替えています。カクつきが見えたらメモしてください。',
  ],
  options: [
    { key: 'langs', label: '言語（カンマ区切り）', defaultValue: 'en,ja' },
    { key: 'lengths', label: '長さ（short,medium,long）', defaultValue: 'short,medium,long' },
    {
      key: 'reps',
      label: '各組み合わせの回数（設計は 10 回。まず 3 回を推奨）',
      defaultValue: '3',
    },
    { key: 'examplePairs', label: '例文の組（学習言語>解説言語）', defaultValue: 'en>ja,ja>en' },
  ],
  run: runPoc2,
};
