// PoC-6: SpeechRecognition and MediaRecorder at the same time (design-language-learning.md §6).
import { type RecognizeOutcome, recognizeOnce } from '../../src/shared/speech/recognition';
import { errorInfo, round } from '../../src/shared/util';
import { audioLevels } from '../lib/audio';
import { phraseFor } from './poc3';
import { type PocContext, type PocDefinition, throwIfAborted, withReadingCue } from './types';

interface Levels {
  peak: number;
  rms: number;
}

interface RecorderOutcome {
  mimeType?: string;
  bytes: number;
  chunks: number;
  durationMs: number;
  /** Levels of the microphone input while recording (AnalyserNode on the same stream). */
  liveLevels?: Levels | { error: unknown };
  /** Levels of the recorded file itself (decodeAudioData). Near 0 = the recording is silent. */
  recordedLevels?: (Levels & { seconds: number }) | { error: unknown };
  /** true when the recorded file's peak is below SILENCE_PEAK */
  silent?: boolean;
  error?: unknown;
}

/** Peak below this (on a -1..1 scale) is treated as silence. */
export const SILENCE_PEAK = 0.01;

/** Samples the stream's input level every 100 ms until stop() (no-op where Web Audio is missing). */
function startLiveMeter(stream: MediaStream): () => Levels | { error: unknown } {
  try {
    const ac = new AudioContext();
    const analyser = ac.createAnalyser();
    analyser.fftSize = 2048;
    ac.createMediaStreamSource(stream).connect(analyser);
    const buf = new Float32Array(analyser.fftSize);
    let peak = 0;
    let rmsMax = 0;
    const timer = setInterval(() => {
      analyser.getFloatTimeDomainData(buf);
      const l = audioLevels(buf);
      peak = Math.max(peak, l.peak);
      rmsMax = Math.max(rmsMax, l.rms);
    }, 100);
    return () => {
      clearInterval(timer);
      void ac.close();
      return { peak, rms: rmsMax };
    };
  } catch (e) {
    const error = errorInfo(e);
    return () => ({ error });
  }
}

async function decodeLevels(
  blob: Blob,
): Promise<(Levels & { seconds: number }) | { error: unknown }> {
  try {
    const ac = new OfflineAudioContext(1, 1, 48000);
    const audio = await ac.decodeAudioData(await blob.arrayBuffer());
    return { ...audioLevels(audio.getChannelData(0)), seconds: round(audio.duration * 10) / 10 };
  } catch (e) {
    return { error: errorInfo(e) };
  }
}

/** Records `stream` while `during` runs, and checks whether the recording contains sound. */
export async function recordWhile(
  stream: MediaStream,
  during: () => Promise<RecognizeOutcome>,
  now: () => number,
): Promise<{ recorder: RecorderOutcome; recognition: RecognizeOutcome | { error: unknown } }> {
  const chunks: Blob[] = [];
  const start = now();
  let recorder: MediaRecorder | null = null;
  const outcome: RecorderOutcome = { bytes: 0, chunks: 0, durationMs: 0 };
  const stopMeter = startLiveMeter(stream);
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
  outcome.liveLevels = stopMeter();
  outcome.durationMs = round(now() - start);
  outcome.chunks = chunks.length;
  outcome.bytes = chunks.reduce((n, c) => n + c.size, 0);
  if (chunks.length > 0) {
    outcome.recordedLevels = await decodeLevels(new Blob(chunks, { type: outcome.mimeType }));
    if ('peak' in outcome.recordedLevels)
      outcome.silent = outcome.recordedLevels.peak < SILENCE_PEAK;
  }
  return { recorder: outcome, recognition };
}

/** Device label can contain a person's name; only its presence is recorded unless opted in. */
export function trackInfo(
  track: { label: string; getSettings(): MediaTrackSettings } | undefined,
  includeLabel: boolean,
): Record<string, unknown> | null {
  if (!track) return null;
  const { deviceId: _d, groupId: _g, ...settings } = track.getSettings();
  return {
    label: includeLabel ? track.label : track.label ? '(hidden)' : '',
    settings,
  };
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
  throwIfAborted(ctx.signal);
  if (!go) return { skipped: 'skipped by user' };

  let stream: MediaStream;
  try {
    stream = await navigator.mediaDevices.getUserMedia({ audio: true });
  } catch (e) {
    return { getUserMedia: errorInfo(e) };
  }
  try {
    const track = stream.getAudioTracks()[0];
    const info = trackInfo(track, ctx.options.includeDeviceLabel === 'yes');

    ctx.log('1 回目: 録音 + 音声認識（認識側は既定のマイク）');
    const separateMic = await withReadingCue(
      ctx,
      { text: phrase, lang: locale, note: '1 回目（録音 + 音声認識）' },
      (hooks) =>
        recordWhile(
          stream,
          () => recognizeOnce(rec.ctor, { lang: locale, signal: ctx.signal, ...hooks }, ctx.now),
          ctx.now,
        ),
    );
    ctx.partial({ locale, phrase, track: info, separateMic });
    throwIfAborted(ctx.signal);

    const go2 = await ctx.waitForUser(
      `2 回目: 同じ文をもう一度読み上げてください（認識に録音と同じマイクのトラックを渡す方式）:\n${phrase}`,
      '開始（2 回目）',
    );
    throwIfAborted(ctx.signal);
    const sharedTrack =
      go2 && track
        ? await withReadingCue(
            ctx,
            { text: phrase, lang: locale, note: '2 回目（同じマイクのトラックで認識）' },
            (hooks) =>
              recordWhile(
                stream,
                () =>
                  recognizeOnce(
                    rec.ctor,
                    { lang: locale, track, signal: ctx.signal, ...hooks },
                    ctx.now,
                  ),
                ctx.now,
              ),
          )
        : 'skipped';
    ctx.partial({ locale, phrase, track: info, separateMic, sharedTrack });
    throwIfAborted(ctx.signal);

    return {
      locale,
      phrase,
      track: info,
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
    'getUserMedia + MediaRecorder で録音しながら SpeechRecognition で認識できるか（別々にマイクを開く方式 / 同じトラックを start(track) に渡す方式）を確認します。録音ファイルを復号して音量（peak / RMS）を測り、無音になっていないかも記録します。',
  interactive: true,
  instructions: [
    'マイクが必要です。ブラウザのマイク許可を「許可」にしてください。',
    '指示に従って同じ文を 2 回読み上げます。',
    '音声認識がクラウドで行われる場合、音声が Google のサーバーに送られる可能性があります。',
  ],
  options: [
    { key: 'locale', label: 'ロケール', defaultValue: 'ja-JP' },
    {
      key: 'includeDeviceLabel',
      label: 'マイクのデバイス名を JSON に含める（yes / no。人名が入ることがあるので既定は no）',
      defaultValue: 'no',
    },
  ],
  run: runPoc6,
};
