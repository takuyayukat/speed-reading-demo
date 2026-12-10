import { describe, expect, it } from 'vitest';
import { cleanOutput, cleanTitle, hasForeignScript } from './postprocess';

describe('cleanOutput', () => {
  it('removes a dangling bracket at the end (PoC: " [")', () => {
    expect(cleanOutput('She went home. [', 'en')).toBe('She went home.');
    expect(cleanOutput('彼女は家に帰った。「', 'ja')).toBe('彼女は家に帰った。');
  });

  it('removes a trailing fragment made only of symbols', () => {
    expect(cleanOutput('The end.  ** --', 'en')).toBe('The end.');
    expect(cleanOutput('終わり。、', 'ja')).toBe('終わり。');
  });

  it('removes an unclosed bracket fragment after the last sentence', () => {
    expect(cleanOutput('Mia smiled. (and then', 'en')).toBe('Mia smiled.');
    expect(cleanOutput('花子は笑った。（そして', 'ja')).toBe('花子は笑った。');
  });

  it('keeps closed brackets, quotes and normal endings', () => {
    expect(cleanOutput('He said "yes."', 'en')).toBe('He said "yes."');
    expect(cleanOutput('「はい」と言った。', 'ja')).toBe('「はい」と言った。');
    expect(cleanOutput('It cost 300 euros (about 330 dollars).', 'en')).toBe(
      'It cost 300 euros (about 330 dollars).',
    );
    expect(cleanOutput('Is it true?!', 'en')).toBe('Is it true?!');
    expect(cleanOutput('No ending', 'en')).toBe('No ending');
  });

  it('keeps units and symbols that end a value (review S1)', () => {
    expect(cleanOutput('気温は約25℃', 'ja')).toBe('気温は約25℃');
    expect(cleanOutput('距離は3㎞', 'ja')).toBe('距離は3㎞');
    expect(cleanOutput('気温は −5°', 'ja')).toBe('気温は −5°');
    expect(cleanOutput('She learned C++', 'en')).toBe('She learned C++');
    expect(cleanOutput('It rose by 50%', 'en')).toBe('It rose by 50%');
    expect(cleanOutput('Price: 30 €', 'fr')).toBe('Price: 30 €');
  });

  it('keeps German closing quotes, even in a later sentence (review S1)', () => {
    expect(cleanOutput('Er sagte: „Hallo.“', 'de')).toBe('Er sagte: „Hallo.“');
    expect(cleanOutput('Sie lachte. Er sagte: „Hallo“', 'de')).toBe(
      'Sie lachte. Er sagte: „Hallo“',
    );
    expect(cleanOutput('He said “yes.”', 'en')).toBe('He said “yes.”');
  });

  it('still removes an opening quote dangling after a space', () => {
    expect(cleanOutput('The end. “', 'en')).toBe('The end.');
    expect(cleanOutput('La fin. «', 'fr')).toBe('La fin.');
  });

  it('trims whitespace', () => {
    expect(cleanOutput('  hello.\n\n', 'en')).toBe('hello.');
  });
});

describe('cleanTitle', () => {
  it('drops a romanized gloss after a title in a non-Latin language (PoC)', () => {
    expect(cleanTitle('星の庭 (Hoshi no Niwa)', 'ja')).toBe('星の庭');
    expect(cleanTitle('星の庭（Hoshi no Niwa）', 'ja')).toBe('星の庭');
  });
  it('keeps parentheses in Latin-script titles and mixed glosses', () => {
    expect(cleanTitle('The Garden (Part 1)', 'en')).toBe('The Garden (Part 1)');
    expect(cleanTitle('星の庭（第一部）', 'ja')).toBe('星の庭（第一部）');
  });
});

describe('hasForeignScript', () => {
  it('rejects Hangul in Japanese output (PoC)', () => {
    expect(hasForeignScript('彼女は학교に行った。', 'ja')).toBe(true);
  });
  it('accepts Japanese with kanji, kana, Latin letters and digits', () => {
    expect(hasForeignScript('花子はAIの研究所で２０２０年からカタカナー語を学んだ。', 'ja')).toBe(
      false,
    );
  });
  it('rejects CJK or Cyrillic in Latin-script languages', () => {
    expect(hasForeignScript('Mia went to 東京.', 'en')).toBe(true);
    expect(hasForeignScript('Er sagte привет.', 'de')).toBe(true);
  });
  it('accepts accented Latin letters', () => {
    expect(hasForeignScript('Él compró una bicicleta. Ça coûte 30 €. Straße.', 'es')).toBe(false);
  });
  it('accepts Hangul and Hanja in Korean', () => {
    expect(hasForeignScript('그는 學校에 갔다.', 'ko')).toBe(false);
    expect(hasForeignScript('그는 がっこう에 갔다.', 'ko')).toBe(true);
  });
  it('accepts Greek letters used as symbols in any language (review S5)', () => {
    expect(hasForeignScript('The Ω crystal emits β rays.', 'en')).toBe(false);
    expect(hasForeignScript('Ω結晶はβ線を出す。', 'ja')).toBe(false);
  });
  it('falls back to Latin only for an invalid language code', () => {
    expect(hasForeignScript('hello', 'not a lang!')).toBe(false);
    expect(hasForeignScript('こんにちは', 'not a lang!')).toBe(true);
  });
});
