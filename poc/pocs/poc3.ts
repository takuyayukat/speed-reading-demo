// PoC-3: on-device SpeechRecognition (processLocally / available / install) and confidence.
import { recognizeOnce, type SpeechRecognitionCtor } from '../../src/shared/speech/recognition';
import { errorInfo, timed } from '../../src/shared/util';
import {
  type PocContext,
  type PocDefinition,
  splitList,
  throwIfAborted,
  withReadingCue,
} from './types';

export const DEFAULT_LOCALES = ['en-US', 'ja-JP', 'es-ES', 'de-DE', 'fr-FR'];
export const EXTRA_LOCALES = ['zh-CN', 'ko-KR', 'pt-BR', 'it-IT', 'es-MX', 'en-GB'];

export const TEST_PHRASES: Record<string, string> = {
  en: 'The quick brown fox jumps over the lazy dog.',
  ja: '今日はとてもいい天気ですね。',
  es: 'Me gustaría un café con leche, por favor.',
  de: 'Ich möchte heute Abend ins Kino gehen.',
  fr: 'Je voudrais réserver une table pour deux personnes.',
};

export function phraseFor(locale: string): string {
  const lang = locale.split('-')[0] ?? 'en';
  return TEST_PHRASES[lang] ?? TEST_PHRASES.en ?? '';
}

export async function probeLocalAvailability(
  ctor: SpeechRecognitionCtor,
  locales: string[],
): Promise<Record<string, unknown>[]> {
  const available = ctor.available;
  if (typeof available !== 'function') return [];
  return Promise.all(
    locales.map(async (locale) => {
      const one = async (processLocally: boolean) => {
        try {
          return await available.call(ctor, { langs: [locale], processLocally });
        } catch (e) {
          return { error: errorInfo(e) };
        }
      };
      return { locale, local: await one(true), cloud: await one(false) };
    }),
  );
}

export async function runPoc3(ctx: PocContext): Promise<Record<string, unknown>> {
  const rec = ctx.recognition;
  if (!rec) return { constructor: null, conclusion: 'SpeechRecognition is not available' };
  const { ctor } = rec;
  const proto = ctor.prototype as object;
  const features = {
    constructor: rec.name,
    processLocallyProperty: 'processLocally' in proto,
    staticAvailable: typeof ctor.available === 'function',
    staticInstall: typeof ctor.install === 'function',
  };

  ctx.log('SpeechRecognition.available() を確認中…');
  const probeLocales = [
    ...new Set([...DEFAULT_LOCALES, ...EXTRA_LOCALES, ...(globalThis.navigator?.languages ?? [])]),
  ];
  const availability = await probeLocalAvailability(ctor, probeLocales);
  ctx.partial({ features, availability });
  throwIfAborted(ctx.signal);

  const tests: Record<string, unknown>[] = [];
  for (const locale of splitList(ctx.options.testLocales)) {
    throwIfAborted(ctx.signal);
    const phrase = phraseFor(locale);
    const entry: Record<string, unknown> = { locale, phrase };
    tests.push(entry);

    const local = availability.find((a) => a.locale === locale)?.local;
    if (local === 'downloadable' && typeof ctor.install === 'function') {
      const ok = await ctx.waitForUser(
        `${locale} の端末内音声認識の言語パックをインストールしますか？（ダウンロードが発生します）`,
        'インストールする',
      );
      throwIfAborted(ctx.signal);
      if (ok) {
        const install = ctor.install;
        entry.install = await timed(
          () => install.call(ctor, { langs: [locale], processLocally: true }),
          ctx.now,
        );
      } else {
        entry.install = 'skipped by user';
      }
    }
    if (typeof ctor.available === 'function') {
      try {
        entry.localAfterInstall = await ctor.available({ langs: [locale], processLocally: true });
      } catch (e) {
        entry.localAfterInstall = { error: errorInfo(e) };
      }
    }

    for (const mode of ['local', 'cloud'] as const) {
      throwIfAborted(ctx.signal);
      const localSkip =
        mode === 'local' ? localSkipReason(features, entry.localAfterInstall) : null;
      if (localSkip) {
        entry[mode] = `skipped: ${localSkip}`;
        continue;
      }
      const note =
        mode === 'cloud'
          ? '（クラウド認識: 音声が Google のサーバーに送られる可能性があります）'
          : '（端末内認識）';
      const go = await ctx.waitForUser(
        `${locale} ${note}\n「開始」を押してから、次の文を読み上げてください:\n${phrase}`,
        '開始（話す）',
      );
      throwIfAborted(ctx.signal);
      if (!go) {
        entry[mode] = 'skipped by user';
        continue;
      }
      ctx.log(`${locale} / ${mode}: 聞き取り中…`);
      entry[mode] = await withReadingCue(
        ctx,
        { text: phrase, lang: locale, note: mode === 'cloud' ? 'クラウド認識' : '端末内認識' },
        (hooks) =>
          recognizeOnce(
            ctor,
            {
              lang: locale,
              processLocally: mode === 'local',
              maxAlternatives: 3,
              signal: ctx.signal,
              ...hooks,
            },
            ctx.now,
          ),
      );
      ctx.partial({ features, availability, tests });
      throwIfAborted(ctx.signal);
    }
  }
  return { features, availability, tests };
}

/** Why the on-device test cannot run (null = it can). `downloading` is recorded, not waited for. */
export function localSkipReason(
  features: { processLocallyProperty: boolean; staticAvailable: boolean },
  localAvailability: unknown,
): string | null {
  if (!features.processLocallyProperty) return 'processLocally is not supported';
  if (!features.staticAvailable)
    return 'available() not exposed (cannot confirm on-device support)';
  if (localAvailability === 'available') return null;
  if (localAvailability === 'downloading') return 'language pack is downloading (not waited for)';
  return `local availability is ${JSON.stringify(localAvailability)}`;
}

export const poc3: PocDefinition = {
  id: 'poc3',
  title: 'PoC-3 端末内音声認識と confidence',
  summary:
    'SpeechRecognition の processLocally / available() / install() の有無、各言語の端末内・クラウド認識の可否、実際に話した文の書き起こしと confidence を記録します。',
  interactive: true,
  instructions: [
    'マイクが必要です。初回はブラウザのマイク許可を「許可」にしてください。',
    '画面上部に指示が出たら「開始（話す）」を押し、表示された文を普通の速さで読み上げてください。',
    '言語パックのインストールは確認ダイアログで「インストールする」を押したときだけ行います。',
  ],
  options: [
    {
      key: 'testLocales',
      label: '実際に話して試すロケール（カンマ区切り）',
      defaultValue: 'ja-JP,en-US',
    },
  ],
  run: runPoc3,
};
