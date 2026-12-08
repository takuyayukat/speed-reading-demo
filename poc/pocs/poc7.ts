// PoC-7: Japanese transcription spelling variation (kanji / kana) vs. sentence and reading.
import { recognizeOnce } from '../../src/shared/speech/recognition';
import { errorInfo } from '../../src/shared/util';
import { compareJa, type JaComparison } from '../lib/text';
import { type PocContext, type PocDefinition, throwIfAborted, withReadingCue } from './types';

export const JA_SENTENCES = [
  { sentence: '私は毎朝コーヒーを飲みます。', reading: 'わたしはまいあさこーひーをのみます。' },
  {
    sentence: '駅の近くに新しい本屋ができました。',
    reading: 'えきのちかくにあたらしいほんやができました。',
  },
  {
    sentence: '三時に友達と会う約束があります。',
    reading: 'さんじにともだちとあうやくそくがあります。',
  },
  { sentence: 'この料理はとても美味しいです。', reading: 'このりょうりはとてもおいしいです。' },
  {
    sentence: '週末は家でゆっくり休みたいです。',
    reading: 'しゅうまつはいえでゆっくりやすみたいです。',
  },
  { sentence: 'すみません、トイレはどこですか。', reading: 'すみません、といれはどこですか。' },
];

export interface AlternativeComparison extends JaComparison {
  transcript: string;
  confidence: number;
}

const RANK: Record<JaComparison['kind'], number> = { exact: 2, reading: 1, mismatch: 0 };

/** Best alternative: exact > reading > mismatch, then higher text match rate. */
export function bestAlternative(list: AlternativeComparison[]): AlternativeComparison | null {
  let best: AlternativeComparison | null = null;
  for (const a of list) {
    if (
      !best ||
      RANK[a.kind] > RANK[best.kind] ||
      (RANK[a.kind] === RANK[best.kind] && a.textRate > best.textRate)
    ) {
      best = a;
    }
  }
  return best;
}

export function tally(kinds: (JaComparison['kind'] | null)[]): Record<string, number> {
  const out: Record<string, number> = { exact: 0, reading: 0, mismatch: 0, noResult: 0 };
  for (const k of kinds) out[k ?? 'noResult'] = (out[k ?? 'noResult'] ?? 0) + 1;
  return out;
}

export async function runPoc7(ctx: PocContext): Promise<Record<string, unknown>> {
  const rec = ctx.recognition;
  if (!rec) return { conclusion: 'SpeechRecognition is not available' };
  let processLocally = false;
  if (typeof rec.ctor.available === 'function') {
    try {
      processLocally =
        (await rec.ctor.available({ langs: ['ja-JP'], processLocally: true })) === 'available';
    } catch (e) {
      ctx.log(`available() failed: ${errorInfo(e).message}`);
    }
  }
  const items: Record<string, unknown>[] = [];
  for (const [i, s] of JA_SENTENCES.entries()) {
    throwIfAborted(ctx.signal);
    const go = await ctx.waitForUser(
      `${i + 1}/${JA_SENTENCES.length}: 「開始」を押してから、次の文を読み上げてください（${processLocally ? '端末内認識' : 'クラウド認識'}）:\n${s.sentence}`,
      '開始（話す）',
    );
    throwIfAborted(ctx.signal);
    if (!go) {
      items.push({ ...s, skipped: true });
      continue;
    }
    const outcome = await withReadingCue(
      ctx,
      {
        text: s.sentence,
        lang: 'ja-JP',
        note: `${i + 1}/${JA_SENTENCES.length}（${processLocally ? '端末内認識' : 'クラウド認識'}）`,
      },
      (hooks) =>
        recognizeOnce(
          rec.ctor,
          { lang: 'ja-JP', processLocally, maxAlternatives: 3, signal: ctx.signal, ...hooks },
          ctx.now,
        ),
    );
    const alternatives: AlternativeComparison[] = outcome.alternatives.map((a) => ({
      transcript: a.transcript,
      confidence: a.confidence,
      ...compareJa(s.sentence, s.reading, a.transcript),
    }));
    const best = bestAlternative(alternatives);
    items.push({
      ...s,
      alternatives,
      best: best?.kind ?? null,
      error: outcome.error,
      timedOut: outcome.timedOut,
    });
    ctx.partial({ processLocally, items });
    throwIfAborted(ctx.signal);
  }
  return {
    processLocally,
    summary: tally(
      items.filter((x) => !x.skipped).map((x) => (x.best as JaComparison['kind'] | null) ?? null),
    ),
    items,
  };
}

export const poc7: PocDefinition = {
  id: 'poc7',
  title: 'PoC-7 日本語の書き起こしの表記揺れ',
  summary:
    '日本語の例文を読み上げ、書き起こしが例文の表記と一致するか・読み（ひらがな）と一致するか・どちらとも不一致かを数えます。',
  interactive: true,
  instructions: [
    'マイクが必要です。日本語の例文 6 つを 1 つずつ読み上げます（各文スキップ可）。',
    '端末内認識が使えない場合はクラウド認識になり、音声が Google のサーバーに送られる可能性があります。',
  ],
  run: runPoc7,
};
