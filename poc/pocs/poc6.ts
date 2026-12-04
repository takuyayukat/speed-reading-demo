// PoC-6: SpeechRecognition and MediaRecorder at the same time (design-language-learning.md §6).
import { errorInfo, round } from '../lib/ai';
import { type RecognizeOutcome, recognizeOnce } from '../lib/speech';
import { phraseFor } from './poc3';
import { type PocContext, type PocDefinition, throwIfAborted } from './types';

interface RecorderOutcome {
  mimeType?: string;
  bytes: number;
  chunks: number;
  durationMs: number;
  error?: unknown;
}

/** Records `stream` while `during` runs. */
async function recordWhile(
  stream: MediaStream,
  during: () => Promise<RecognizeOutcome>,
  now: () => number,
): Promise<{ recorder: RecorderOutcome; recognition: RecognizeOutcome | { error: unknown } }> {
  const chunks: Blob[] = [];
  const start = now();
  let recorder: MediaRecorder | null = null;
  const outcome: RecorderOutcome = { bytes: 0, chunks: 0, durationMs: 0 };
  try {
    recorder = new MediaRecorder(stream);
    outcome.mimeType = recorder.mimeType;
    recorder.ondataavailable = (e) => {
      if (e.data.size > 0) chunks.push(e.data);
    };
    recorder.start(250);
  } catch (e) {
    outcome.error = errorInfo(e);
  }
  let recognition: RecognizeOutcome | { error: unknown };
  try {
    recognition = await during();
  } catch (e) {
    recognition = { error: errorInfo(e) };
  }
  if (recorder && recorder.state !== 'inactive') {
    const stopped = new Promise<void>((resolve) => {
      recorder?.addEventListener('stop', () => resolve(), { once: true });
    });
    recorder.stop();
    await stopped;
  }
  outcome.durationMs = round(now() - start);
  outcome.chunks = chunks.length;
  outcome.bytes = chunks.reduce((n, c) => n + c.size, 0);
  return { recorder: outcome, recognition };
}

export async function runPoc6(ctx: PocContext): Promise<Record<string, unknown>> {
  const rec = ctx.recognition;
  if (!rec) return { conclusion: 'SpeechRecognition is not available' };
  if (!globalThis.MediaRecorder || !navigator.mediaDevices?.getUserMedia) {
    return { conclusion: 'MediaRecorder / getUserMedia is not available' };
  }
  const locale = ctx.options.locale || 'ja-JP';
  const phrase = phraseFor(locale);

  const go = await ctx.waitForUser(
    `マイクの許可を求められたら「許可」を押してください。続けて 2 回、次の文を読み上げます（${locale}）:\n${phrase}\n\n1 回目: 「開始」を押してから話してください。`,
    '開始（1 回目）',
  );
  if (!go) return { skipped: 'skipped by user' };

  let stream: MediaStream;
  try {
    stream = await navigator.mediaDevices.getUserMedia({ audio: true });
  } catch (e) {
    return { getUserMedia: errorInfo(e) };
  }
  try {
    const track = stream.getAudioTracks()[0];
    const trackInfo = track ? { label: track.label, settings: track.getSettings() } : null;

    ctx.log('1 回目: 録音 + 音声認識（認識側は既定のマイク）');
    const separateMic = await recordWhile(
      stream,
      () => recognizeOnce(rec.ctor, { lang: locale, signal: ctx.signal }, ctx.now),
      ctx.now,
    );
    throwIfAborted(ctx.signal);

    const go2 = await ctx.waitForUser(
      `2 回目: 同じ文をもう一度読み上げてください（認識に録音と同じマイクのトラックを渡す方式）:\n${phrase}`,
      '開始（2 回目）',
    );
    const sharedTrack =
      go2 && track
        ? await recordWhile(
            stream,
            () => recognizeOnce(rec.ctor, { lang: locale, track, signal: ctx.signal }, ctx.now),
            ctx.now,
          )
        : 'skipped';

    return {
      locale,
      phrase,
      track: trackInfo,
      separateMic,
      sharedTrack,
      note: 'separateMic: SpeechRecognition.start() opens its own mic while MediaRecorder records getUserMedia. sharedTrack: SpeechRecognition.start(track).',
    };
  } finally {
    for (const t of stream.getTracks()) t.stop();
  }
}

export const poc6: PocDefinition = {
  id: 'poc6',
  title: 'PoC-6 音声認識と録音の同時利用',
  summary:
    'getUserMedia + MediaRecorder で録音しながら SpeechRecognition で認識できるか（別々にマイクを開く方式 / 同じトラックを start(track) に渡す方式）を確認します。',
  interactive: true,
  instructions: [
    'マイクが必要です。ブラウザのマイク許可を「許可」にしてください。',
    '指示に従って同じ文を 2 回読み上げます。',
    '音声認識がクラウドで行われる場合、音声が Google のサーバーに送られる可能性があります。',
  ],
  options: [{ key: 'locale', label: 'ロケール', defaultValue: 'ja-JP' }],
  run: runPoc6,
};
