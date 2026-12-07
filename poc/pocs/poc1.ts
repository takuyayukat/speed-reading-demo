// PoC-1: Prompt API availability on a normal web page, audio input, language probing,
// English system prompt + non-English I/O, responseConstraint effectiveness (design.md §14).
import {
  AUDIO_INPUT_OPTIONS,
  DEFAULT_PROMPT_TIMEOUT_MS,
  errorInfo,
  type LMSession,
  type LMStatic,
  runInSession,
  textLanguageOptions,
  timed,
  withTimeout,
} from '../lib/ai';
import {
  buildCandidates,
  CANDIDATE_LANGUAGES,
  probeLanguages,
  supportedFrom,
} from '../lib/languages';
import { parseJson, questionsSchema, validateQuestions } from '../lib/schema';
import { type PocContext, type PocDefinition, splitList, throwIfAborted } from './types';

/** Tags expected to be unsupported, to see whether availability() returns 'unavailable' or throws. */
export const UNSUPPORTED_PROBES = ['sw', 'xx', 'tlh', 'not a tag'];

const SHORT_PASSAGE =
  'In 2019, Mia Larsen opened a small bakery in Bergen. She sells 40 cinnamon rolls every morning. ' +
  'Her brother Jonas delivers bread by bicycle to six cafes near the harbor.';

export type TrialOutcome = 'ok' | 'skipped' | 'timeout' | 'aborted' | 'error';

/**
 * Runs one generation (create + prompt) bounded by `timeoutMs` and records how it ended.
 * A timeout stops generation (session.destroy()) and is recorded as outcome 'timeout' with the
 * elapsed `ms`, even if prompt() ignores its signal.
 */
export async function generationTrial<T extends Record<string, unknown>>(
  ctx: PocContext,
  lm: LMStatic,
  options: LanguageModelCreateOptions,
  timeoutMs: number,
  fn: (s: LMSession, signal: AbortSignal) => Promise<T>,
): Promise<Record<string, unknown>> {
  const signal = withTimeout(ctx.signal, timeoutMs);
  const r = await timed(async () => {
    const res = await runInSession(lm, options, signal, ctx.now, (s) => fn(s, signal));
    if ('skipped' in res) return res;
    return { ...res.value, contextWindow: res.contextWindow, contextUsage: res.contextUsage };
  }, ctx.now);
  let outcome: TrialOutcome;
  if (r.ok) outcome = 'skipped' in r.value ? 'skipped' : 'ok';
  else if (r.error.name === 'TimeoutError') outcome = 'timeout';
  else outcome = ctx.signal.aborted ? 'aborted' : 'error';
  return { outcome, timeoutMs, ...r };
}

async function comboCreate(ctx: PocContext, timeoutMs: number): Promise<Record<string, unknown>> {
  const lm = ctx.lm;
  if (!lm) return { skipped: 'no LanguageModel' };
  const inputs = ['en', 'ja', 'de'];
  const outputs = ['de', 'ja'];
  const options: LanguageModelCreateOptions = {
    ...textLanguageOptions(inputs, outputs),
    initialPrompts: [
      {
        role: 'system',
        content:
          'You are a language tutor. Instructions are in English. Reply in the language requested by the user.',
      },
    ],
  };
  const r = await generationTrial(ctx, lm, options, timeoutMs, async (s, signal) => ({
    output: await s.prompt(
      'Write one short German sentence about cats, then its Japanese translation on the next line.',
      { signal },
    ),
  }));
  return { inputs, outputs, ...r };
}

/** Asks for something that contradicts the schema to see whether the constraint wins. */
export async function constraintTrial(
  ctx: PocContext,
  label: string,
  instruction: string,
  timeoutMs: number,
): Promise<Record<string, unknown>> {
  const lm = ctx.lm;
  if (!lm) return { label, skipped: 'no LanguageModel' };
  const expected = 3;
  const r = await generationTrial(
    ctx,
    lm,
    textLanguageOptions(['en'], ['en']),
    timeoutMs,
    async (s, signal) => {
      const raw = await s.prompt(`${SHORT_PASSAGE}\n\n${instruction}`, {
        responseConstraint: questionsSchema(expected),
        signal,
      });
      const parsed = parseJson(raw);
      const validation = parsed.ok ? validateQuestions(parsed.value, expected) : parsed;
      return { raw, jsonOk: parsed.ok, schemaOk: validation.ok, violations: validation.errors };
    },
  );
  return { label, expectedQuestions: expected, ...r };
}

/** 1 second 440 Hz tone rendered offline (no microphone needed). */
async function makeTone(): Promise<AudioBuffer> {
  const sampleRate = 16000;
  const ctx = new OfflineAudioContext(1, sampleRate, sampleRate);
  const osc = ctx.createOscillator();
  osc.frequency.value = 440;
  osc.connect(ctx.destination);
  osc.start();
  return ctx.startRendering();
}

/** Audio prompt with a synthesized tone. availability() and create() get the same options. */
async function audioPrompt(ctx: PocContext, timeoutMs: number): Promise<Record<string, unknown>> {
  const lm = ctx.lm;
  if (!lm) return { skipped: 'no LanguageModel' };
  return generationTrial(ctx, lm, { ...AUDIO_INPUT_OPTIONS }, timeoutMs, async (s, signal) => ({
    output: await s.prompt(
      [
        {
          role: 'user',
          content: [
            { type: 'text', value: 'Describe this audio clip in one short sentence.' },
            { type: 'audio', value: await makeTone() },
          ],
        },
      ],
      { signal },
    ),
  }));
}

/** Per-call timeout from the option (seconds, at least 10; default 180). */
export function timeoutFromOption(value: string | undefined): number {
  const sec = Number.parseInt(value ?? '', 10) || DEFAULT_PROMPT_TIMEOUT_MS / 1000;
  return Math.max(10, sec) * 1000;
}

async function safeAvailability(
  ctx: PocContext,
  options?: LanguageModelCreateCoreOptions,
): Promise<{ result?: Availability; error?: ReturnType<typeof errorInfo> }> {
  try {
    return { result: await ctx.lm?.availability(options) };
  } catch (e) {
    return { error: errorInfo(e) };
  }
}

export async function runPoc1(ctx: PocContext): Promise<Record<string, unknown>> {
  const g = globalThis as Record<string, unknown>;
  const apiPresent = { LanguageModel: 'LanguageModel' in g, ai: 'ai' in g };
  if (!ctx.lm) {
    return { apiPresent, conclusion: 'LanguageModel is not exposed on this page' };
  }

  ctx.log('availability() を確認中…');
  const availability = {
    noOptions: await safeAvailability(ctx),
    textEn: await safeAvailability(ctx, textLanguageOptions(['en'], ['en'])),
    // same options as the audio create() below
    audioInput: await safeAvailability(ctx, AUDIO_INPUT_OPTIONS),
    audioInputOptions: AUDIO_INPUT_OPTIONS,
    // audio only (no text input), for comparison
    audioOnlyInput: await safeAvailability(ctx, {
      expectedInputs: [{ type: 'audio' }],
      expectedOutputs: [{ type: 'text', languages: ['en'] }],
    }),
    imageInput: await safeAvailability(ctx, {
      expectedInputs: [{ type: 'image' }],
      expectedOutputs: [{ type: 'text', languages: ['en'] }],
    }),
  };
  throwIfAborted(ctx.signal);

  ctx.log('候補言語の availability() を並列で確認中…');
  // design.md §3.3: 20 base languages + browser languages + speechSynthesis voice languages
  const voiceLangs = ctx.voiceLanguages ? await ctx.voiceLanguages() : [];
  const baseProbe = await probeLanguages(ctx.lm, CANDIDATE_LANGUAGES, ctx.now);
  const candidates = buildCandidates(
    CANDIDATE_LANGUAGES,
    globalThis.navigator?.languages ?? [],
    voiceLangs,
    splitList(ctx.options.extraLangs),
  );
  const languageProbe = await probeLanguages(ctx.lm, candidates, ctx.now);
  const unsupportedProbe = await Promise.all(
    UNSUPPORTED_PROBES.map(async (tag) => ({
      tag,
      ...(await safeAvailability(ctx, textLanguageOptions(['en', tag], [tag]))),
    })),
  );
  throwIfAborted(ctx.signal);

  const timeoutMs = timeoutFromOption(ctx.options.timeoutSec);
  ctx.log('英語のシステムプロンプト + 独・日の入出力で create() を試行中…');
  const englishSystemPromptCombo = await comboCreate(ctx, timeoutMs);
  throwIfAborted(ctx.signal);

  ctx.log('responseConstraint（minItems / enum）の効きを確認中…');
  const responseConstraint = [
    await constraintTrial(
      ctx,
      'consistent instruction',
      'Create 3 multiple-choice questions about the passage. Each has 4 choices; answerIndex is the correct choice (0-3); evidence is an exact quote.',
      timeoutMs,
    ),
  ];
  throwIfAborted(ctx.signal);
  responseConstraint.push(
    await constraintTrial(
      ctx,
      'contradicting instruction (asks 2 questions with 5 choices, answerIndex 1-5)',
      'Create 2 multiple-choice questions about the passage. Each must have 5 choices, and answerIndex must be between 1 and 5.',
      timeoutMs,
    ),
  );
  throwIfAborted(ctx.signal);

  ctx.log('音声入力（1 秒の合成音）を試行中…');
  const audioInputPrompt = await audioPrompt(ctx, timeoutMs);
  throwIfAborted(ctx.signal);

  return {
    apiPresent,
    timeoutSec: timeoutMs / 1000,
    availability,
    languages: {
      base20: { count: CANDIDATE_LANGUAGES.length, totalMs: baseProbe.totalMs },
      voiceLanguages: voiceLangs,
      candidates,
      candidateCount: candidates.length,
      totalMs: languageProbe.totalMs,
      supported: supportedFrom(languageProbe.probes),
      probes: languageProbe.probes,
      unsupportedProbe,
    },
    englishSystemPromptCombo,
    responseConstraint,
    audioInputPrompt,
    agentRealChrome: 'not tested by this page (needs a separate Playwright run)',
  };
}

export const poc1: PocDefinition = {
  id: 'poc1',
  title: 'PoC-1 Prompt API の基本',
  summary:
    'LanguageModel がフラグなしで使えるか、音声入力、候補約 20 言語の availability()（非対応言語の戻り値・所要時間）、英語システムプロンプト + 独・日の入出力、responseConstraint の効き。',
  instructions: [
    'モデルが未ダウンロードの場合、生成を伴う項目は「skipped」になります。先に上の「AI を準備する」を押すと全項目を確認できます。',
  ],
  options: [
    { key: 'extraLangs', label: '追加で確認する言語（カンマ区切り）', defaultValue: '' },
    {
      key: 'timeoutSec',
      label: '生成 1 回あたりのタイムアウト（秒）',
      defaultValue: String(DEFAULT_PROMPT_TIMEOUT_MS / 1000),
    },
  ],
  run: runPoc1,
};
