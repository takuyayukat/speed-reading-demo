import { describe, expect, it } from 'vitest';
import {
  type DisplayUnit,
  MAX_UNIT_GRAPHEMES,
  readingUnits,
  toDisplayUnits,
  toLineUnits,
} from './segment';

const graphemes = (s: string): number => [...new Intl.Segmenter('und').segment(s)].length;
const brief = (units: DisplayUnit[]) =>
  units.map((u) => `${u.text} |${u.pauseFactor}|p${u.paragraphIndex}s${u.sentenceIndex}`);

const EN = 'The quick brown fox jumps. It was extraordinary, really!\n\nNext paragraph here.';
const JA = '私は本を読んでいる。今日はとても良い天気です。\n\n散歩に行こう。';

describe('toDisplayUnits (en)', () => {
  it('1 word: pause factors, paragraph and sentence indices', () => {
    expect(brief(toDisplayUnits(EN, 'en', { kind: 'words', n: 1 }))).toEqual([
      'The |1|p0s0',
      'quick |1|p0s0',
      'brown |1|p0s0',
      'fox |1|p0s0',
      'jumps. |2|p0s0',
      'It |1|p0s1',
      'was |1|p0s1',
      'extraordinary, |1.95|p0s1', // comma 1.5 x long word 1.3
      'really! |2.5|p0s1', // paragraph end
      'Next |1|p1s2',
      'paragraph |1.3|p1s2', // 9 letters > 8
      'here. |2.5|p1s2',
    ]);
  });

  it('N words groups within a sentence', () => {
    expect(toDisplayUnits(EN, 'en', { kind: 'words', n: 2 }).map((u) => u.text)).toEqual([
      'The quick',
      'brown fox',
      'jumps.',
      'It was',
      'extraordinary, really!',
      'Next paragraph',
      'here.',
    ]);
  });

  it('N chars extends to the word boundary and never splits a word', () => {
    const units = toDisplayUnits(EN, 'en', { kind: 'chars', n: 10 });
    expect(units.map((u) => u.text)).toEqual([
      'The quick brown',
      'fox jumps.',
      'It was extraordinary,',
      'really!',
      'Next paragraph',
      'here.',
    ]);
    const words = new Set(EN.split(/\s+/u));
    for (const u of units) for (const w of u.text.split(' ')) expect(words.has(w)).toBe(true);
  });

  it('counts words and letters (punctuation excluded)', () => {
    const [u] = toDisplayUnits('extraordinary, really', 'en', { kind: 'words', n: 2 });
    expect(u).toMatchObject({ wordCount: 2, charCount: 19 });
  });

  it('accepts paragraphs as an array (same as blank-line separated text)', () => {
    const fromArray = toDisplayUnits(
      ['The quick brown fox jumps. It was extraordinary, really!', 'Next paragraph here.'],
      'en',
      { kind: 'words', n: 1 },
    );
    expect(fromArray).toEqual(toDisplayUnits(EN, 'en', { kind: 'words', n: 1 }));
  });

  it('does not split long words of space-separated languages', () => {
    const units = toDisplayUnits('Internationalization matters.', 'en', { kind: 'words', n: 1 });
    expect(units.map((u) => u.text)).toEqual(['Internationalization', 'matters.']);
  });

  it('returns nothing for empty text', () => {
    expect(toDisplayUnits('  \n\n ', 'en', { kind: 'words', n: 1 })).toEqual([]);
  });
});

describe('toDisplayUnits (ja)', () => {
  it('1 word = BudouX phrases (snapshot)', () => {
    expect(brief(toDisplayUnits(JA, 'ja', { kind: 'words', n: 1 }))).toMatchInlineSnapshot(`
      [
        "私は |1|p0s0",
        "本を |1|p0s0",
        "読んでいる。 |2|p0s0",
        "今日は |1|p0s1",
        "とても |1|p0s1",
        "良い |1|p0s1",
        "天気です。 |2.5|p0s1",
        "散歩に |1|p1s2",
        "行こう。 |2.5|p1s2",
      ]
    `);
  });

  it('N words = N phrases (snapshot)', () => {
    expect(
      toDisplayUnits(JA, 'ja', { kind: 'words', n: 2 }).map((u) => u.text),
    ).toMatchInlineSnapshot(`
      [
        "私は本を",
        "読んでいる。",
        "今日はとても",
        "良い天気です。",
        "散歩に行こう。",
      ]
    `);
  });

  it('N chars never splits a phrase', () => {
    for (const n of [1, 3, 5, 8]) {
      const units = toDisplayUnits(JA, 'ja', { kind: 'chars', n });
      expect(units.map((u) => u.text).join('')).toBe(JA.replace(/\s/gu, ''));
      // every unit boundary is a phrase boundary
      const phraseEnds = new Set<number>();
      let pos = 0;
      for (const p of readingUnits(JA, 'ja')) {
        pos += p.length;
        phraseEnds.add(pos);
      }
      pos = 0;
      for (const u of units) {
        pos += u.text.length;
        expect(phraseEnds.has(pos)).toBe(true);
      }
      for (const u of units.slice(0, -1)) {
        // a unit closes as soon as it reaches n characters (or the sentence ends)
        if (!/[。！？]$/u.test(u.text)) expect(u.charCount).toBeGreaterThanOrEqual(n);
      }
    }
  });

  it('pause factors at sentence and paragraph ends, and at 、', () => {
    const units = toDisplayUnits('雨が降ったので、家にいた。', 'ja', { kind: 'words', n: 1 });
    const byText = new Map(units.map((u) => [u.text, u.pauseFactor]));
    expect(units.at(-1)?.pauseFactor).toBe(2.5);
    expect([...byText.entries()].find(([t]) => t.endsWith('、'))?.[1]).toBe(1.5);
    // no long-word factor for no-space languages
    expect(units.every((u) => [1, 1.5, 2, 2.5].includes(u.pauseFactor))).toBe(true);
  });

  it(`splits a unit longer than ${MAX_UNIT_GRAPHEMES} graphemes into even grapheme chunks`, () => {
    const long = 'アーティフィシャルインテリジェンスコンピューティング'; // 26 graphemes
    const units = toDisplayUnits(long, 'ja', { kind: 'words', n: 1 });
    expect(units.map((u) => u.text).join('')).toBe(long);
    expect(units.length).toBeGreaterThan(1);
    for (const u of units) expect(graphemes(u.text)).toBeLessThanOrEqual(MAX_UNIT_GRAPHEMES);
    const sizes = units.map((u) => graphemes(u.text));
    expect(Math.max(...sizes) - Math.min(...sizes)).toBeLessThanOrEqual(1);
  });

  it('counts characters without punctuation', () => {
    const units = toDisplayUnits('本を読む。', 'ja', { kind: 'words', n: 2 });
    expect(units).toHaveLength(1);
    expect(units[0]).toMatchObject({ text: '本を読む。', charCount: 4 });
  });
});

describe('toDisplayUnits (other languages)', () => {
  it('works for no-space languages without BudouX (th, zh)', () => {
    const th = 'วันนี้อากาศดีมาก เราไปเดินเล่นกัน';
    const units = toDisplayUnits(th, 'th', { kind: 'words', n: 1 });
    expect(units.length).toBeGreaterThan(2);
    expect(units.map((u) => u.text).join('')).toBe(th.replace(/\s/gu, ''));
    const zh = '我们今天去公园散步。';
    expect(
      toDisplayUnits(zh, 'zh', { kind: 'chars', n: 4 })
        .map((u) => u.text)
        .join(''),
    ).toBe(zh);
  });

  it('falls back to generic splitting for unknown or malformed language codes', () => {
    for (const lang of ['tlh', 'qaa', 'xx-YY', 'not a tag!', '']) {
      const units = toDisplayUnits('Alpha beta. Gamma delta.', lang, { kind: 'words', n: 1 });
      expect(units.map((u) => u.text)).toEqual(['Alpha', 'beta.', 'Gamma', 'delta.']);
      expect(units.map((u) => u.sentenceIndex)).toEqual([0, 0, 1, 1]);
    }
  });

  it('rejects the line unit (needs layout, P1-c) and invalid N', () => {
    expect(() => toDisplayUnits(EN, 'en', { kind: 'line' })).toThrow(/layout/u);
    expect(() => toDisplayUnits(EN, 'en', { kind: 'words', n: 0 })).toThrow(RangeError);
    expect(() => toDisplayUnits(EN, 'en', { kind: 'chars', n: 1.5 })).toThrow(RangeError);
  });
});

describe('toLineUnits', () => {
  it('joins the words of each rendered line (starts = first word index of each line)', () => {
    const words = toDisplayUnits(EN, 'en', { kind: 'words', n: 1 });
    // "The quick brown | fox jumps. It was | extraordinary, really! | Next paragraph here."
    const lines = toLineUnits(words, [0, 3, 7, 9], 'en');
    expect(lines.map((l) => l.text)).toEqual([
      'The quick brown',
      'fox jumps. It was',
      'extraordinary, really!',
      'Next paragraph here.',
    ]);
    expect(lines.map((l) => l.lineIndex)).toEqual([0, 1, 2, 3]);
    expect(lines.map((l) => l.wordCount)).toEqual([3, 4, 2, 3]);
    expect(lines.map((l) => l.charCount)).toEqual([13, 13, 19, 17]);
    // the pause of the line's last word; sentence / paragraph of its first word
    expect(lines.map((l) => l.pauseFactor)).toEqual([1, 1, 2.5, 2.5]);
    expect(lines.map((l) => l.sentenceIndex)).toEqual([0, 0, 1, 2]);
    expect(lines.map((l) => l.paragraphIndex)).toEqual([0, 0, 0, 1]);
    // the amount read stays the same
    const sum = (list: DisplayUnit[]) => list.reduce((s, u) => s + u.wordCount, 0);
    expect(sum(lines)).toBe(sum(words));
  });

  it('joins without spaces for no-space languages and ignores invalid starts', () => {
    const words = toDisplayUnits('私は本を読んでいる。', 'ja', { kind: 'words', n: 1 });
    expect(toLineUnits(words, [2, 0, 0, 99, -1], 'ja').map((l) => l.text)).toEqual([
      words
        .slice(0, 2)
        .map((w) => w.text)
        .join(''),
      words
        .slice(2)
        .map((w) => w.text)
        .join(''),
    ]);
    expect(toLineUnits(words, [], 'ja').map((l) => l.text)).toEqual(['私は本を読んでいる。']);
    expect(toLineUnits([], [0], 'ja')).toEqual([]);
  });
});

describe('readingUnits', () => {
  it('uses BudouX phrases for Japanese (PoC-4: phrases, not single particles)', () => {
    const units = readingUnits('私は本を読んでいる。', 'ja');
    expect(units.join('')).toBe('私は本を読んでいる。');
    expect(units).toContain('読んでいる。');
    // Intl.Segmenter would give "読ん" / "で" / "いる"
    expect(units).not.toContain('で');
  });

  it('does not join across line breaks or keep leading spaces in Japanese', () => {
    expect(readingUnits('東京\n京都', 'ja')).toEqual(['東京', '京都']);
    const units = readingUnits('AI が 生成', 'ja');
    expect(units.every((u) => u === u.trim() && u.length > 0)).toBe(true);
    expect(units.join('')).toBe('AIが生成');
  });

  it('splits space-separated languages into words', () => {
    expect(readingUnits('Hello,  big world.', 'en')).toEqual(['Hello,', 'big', 'world.']);
  });

  it('uses Intl.Segmenter for no-space languages without a BudouX model (zh)', () => {
    const text = '我们今天去公园散步。';
    expect(readingUnits(text, 'zh').join('')).toBe(text);
  });
});
