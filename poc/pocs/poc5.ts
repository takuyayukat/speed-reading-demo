// PoC-5: speechSynthesis voices per language (macOS / Windows).
import { groupVoices, loadVoices, speakOnce, type VoiceInfo } from '../lib/speech';
import { phraseFor } from './poc3';
import { type PocContext, type PocDefinition, splitList, throwIfAborted } from './types';

export async function runPoc5(ctx: PocContext): Promise<Record<string, unknown>> {
  const synth = globalThis.speechSynthesis as SpeechSynthesis | undefined;
  if (!synth) return { speechSynthesis: false };
  ctx.log('声の一覧を取得中…');
  const voices: VoiceInfo[] = (await loadVoices(synth)).map((v) => ({
    name: v.name,
    lang: v.lang,
    localService: v.localService,
    default: v.default,
  }));
  const groups = groupVoices(voices);
  const targets = splitList(ctx.options.langs);
  const coverage = targets.map((lang) => {
    const g = groups.find((x) => x.lang === lang);
    return { lang, voices: g?.total ?? 0, localVoices: g?.local ?? 0, locales: g?.locales ?? [] };
  });

  const speakTests: unknown[] = [];
  const go = await ctx.waitForUser(
    `各言語（${targets.join(', ')}）で短い文を読み上げます。音が出ます。`,
    '読み上げを試す',
  );
  if (go) {
    for (const c of coverage) {
      throwIfAborted(ctx.signal);
      const locale = c.locales[0] ?? c.lang;
      ctx.log(`読み上げ中: ${locale}`);
      speakTests.push(await speakOnce(synth, phraseFor(locale), locale, ctx.now));
    }
  }
  return {
    voiceCount: voices.length,
    coverage,
    groups,
    voices,
    speakTests: go ? speakTests : 'skipped by user',
  };
}

export const poc5: PocDefinition = {
  id: 'poc5',
  title: 'PoC-5 読み上げの声（speechSynthesis）',
  summary: 'OS に入っている声を言語ごとに集計し、対象言語で実際に読み上げられるかを記録します。',
  interactive: true,
  instructions: [
    'スピーカーかイヤホンの音を出せる状態にしてください（読み上げテストはスキップ可）。',
  ],
  options: [{ key: 'langs', label: '対象言語（カンマ区切り）', defaultValue: 'en,ja,es,de,fr' }],
  run: runPoc5,
};
