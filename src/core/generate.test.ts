import { describe, expect, it } from 'vitest';
import { GenerationError } from '../shared/ai/session';
import { createMockLM, promptText, steppingClock } from '../shared/testing/mock-lm';
import {
  CATEGORIES,
  generatePassage,
  generateQuestions,
  type LengthKey,
  parsePartialPassage,
  passagePrompt,
  pickSubtopic,
  type RawQuestion,
  SUBTOPICS,
  shuffleChoices,
  targetLength,
} from './generate';
import { mulberry32, schemaKind } from './test-helpers';

const never = <T>() => new Promise<T>(() => {});

const enPassage = {
  title: 'The Lantern Maker',
  paragraphs: ['Mia lives in Varnholt. She makes lanterns. [', 'She sold 12 lanterns on Monday.'],
};

describe('targetLength', () => {
  it('uses words for space languages and characters + paragraph/sentence counts for others', () => {
    expect(targetLength('en', 'short')).toMatchObject({ count: 200, unit: 'words' });
    expect(targetLength('de', 'long')).toMatchObject({ count: 700, unit: 'words' });
    const ja = targetLength('ja', 'long');
    expect(ja).toMatchObject({ count: 1400, unit: 'chars' });
    expect(ja.paragraphs).toBeGreaterThan(0);
    expect(ja.sentencesPerParagraph).toBeGreaterThan(0);
  });
});

describe('pickSubtopic', () => {
  it('picks one of the category subtopics with the injected rng', () => {
    for (const c of CATEGORIES) {
      expect(SUBTOPICS[c].length).toBeGreaterThanOrEqual(5);
      expect(pickSubtopic(c, () => 0)).toBe(SUBTOPICS[c][0]);
      expect(pickSubtopic(c, () => 0.9999)).toBe(SUBTOPICS[c][SUBTOPICS[c].length - 1]);
    }
  });
});

describe('passagePrompt', () => {
  it('is in English, limits content to fiction and names language, subtopic and length', () => {
    const p = passagePrompt({
      lang: 'en',
      category: 'fictional-history',
      length: 'short',
      subtopic: 'a lighthouse keeper',
    });
    expect(p.system).toMatch(/fictional/i);
    expect(p.system).toMatch(/real/i);
    expect(p.user).toContain('a lighthouse keeper');
    expect(p.user).toContain('200 words');
    expect(p.user).toContain('English');
  });
  it('gives paragraph and sentence counts for languages without spaces', () => {
    const p = passagePrompt({ lang: 'ja', category: 'story', length: 'medium', subtopic: 'x' });
    const t = targetLength('ja', 'medium');
    expect(p.user).toContain(`${t.paragraphs} paragraphs`);
    expect(p.user).toContain(`${t.sentencesPerParagraph} sentences`);
    expect(p.user).toContain('Japanese');
  });
});

describe('parsePartialPassage', () => {
  it('reads title and paragraphs from incomplete JSON', () => {
    expect(parsePartialPassage('')).toEqual({ title: '', paragraphs: [] });
    expect(parsePartialPassage('{"title": "The La')).toEqual({ title: 'The La', paragraphs: [] });
    expect(parsePartialPassage('{"title":"T","paragraphs":["One \\"a\\".","Tw')).toEqual({
      title: 'T',
      paragraphs: ['One "a".', 'Tw'],
    });
    expect(parsePartialPassage('{"title":"T","paragraphs":["a\\')).toEqual({
      title: 'T',
      paragraphs: ['a'],
    });
    expect(parsePartialPassage('{"title":"T","paragraphs":["a\\u00')).toEqual({
      title: 'T',
      paragraphs: ['a'],
    });
    expect(parsePartialPassage(JSON.stringify(enPassage))).toEqual(enPassage);
  });
});

describe('generatePassage', () => {
  const opts = {
    lang: 'en',
    category: 'story' as const,
    length: 'short' as LengthKey,
    subtopic: 'a baker',
  };

  it('streams partial passages and returns the cleaned passage', async () => {
    const lm = createMockLM({ respond: () => JSON.stringify(enPassage) });
    const partials: string[][] = [];
    const r = await generatePassage(lm, opts, {
      now: steppingClock(5),
      onPartial: (p) => partials.push(p.paragraphs),
    });
    expect(r.passage).toEqual({
      title: 'The Lantern Maker',
      paragraphs: ['Mia lives in Varnholt. She makes lanterns.', 'She sold 12 lanterns on Monday.'],
    });
    expect(partials.length).toBeGreaterThan(0);
    expect(r.continuations).toBe(0);
    expect(r.timings.passageMs).toBeGreaterThan(0);
    const create = lm.calls.create[0];
    expect(create?.expectedOutputs).toEqual([{ type: 'text', languages: ['en'] }]);
    expect(JSON.stringify(create?.initialPrompts)).toMatch(/fictional/i);
    expect(lm.calls.destroy).toBe(lm.calls.create.length);
  });

  it('drops empty paragraphs and fails validation when nothing is left', async () => {
    let n = 0;
    const lm = createMockLM({
      respond: () => {
        n += 1;
        return JSON.stringify(
          n === 1
            ? { title: 'T', paragraphs: [' [ ', ''] }
            : { title: 'T', paragraphs: ['', 'ok.'] },
        );
      },
    });
    const r = await generatePassage(lm, opts, {});
    expect(r.passage.paragraphs).toEqual(['ok.']);
    expect(n).toBe(2);
  });

  it('regenerates a passage with foreign script (retry) and reports the retry', async () => {
    let n = 0;
    const lm = createMockLM({
      respond: () => {
        n += 1;
        return JSON.stringify(
          n === 1 ? { title: 'T', paragraphs: ['Mia went to 東京.'] } : enPassage,
        );
      },
    });
    const retries: string[] = [];
    const r = await generatePassage(lm, opts, {
      onRetry: (step, f) => retries.push(`${step}:${f.validation?.join(',')}`),
    });
    expect(r.passage.title).toBe('The Lantern Maker');
    expect(retries).toEqual(['passage:foreign script']);
  });

  it('retries after a timeout', async () => {
    let n = 0;
    const lm = createMockLM({
      respond: () => {
        n += 1;
        return n === 1 ? never<string>() : JSON.stringify(enPassage);
      },
    });
    const r = await generatePassage(lm, opts, { timeoutMs: 30 });
    expect(r.passage.title).toBe('The Lantern Maker');
    expect(lm.calls.destroy).toBe(2);
  });

  it('throws GenerationError when every attempt fails', async () => {
    const lm = createMockLM({ respond: () => 'not json' });
    await expect(generatePassage(lm, opts, { retries: 1 })).rejects.toBeInstanceOf(GenerationError);
    expect(lm.calls.create.length).toBe(2);
  });

  it('stops at once and destroys the session on abort', async () => {
    const lm = createMockLM({ respond: () => never<string>() });
    const ac = new AbortController();
    const p = generatePassage(lm, opts, { signal: ac.signal });
    await new Promise((r) => setTimeout(r, 5));
    ac.abort(new DOMException('stop', 'AbortError'));
    await expect(p).rejects.toMatchObject({ name: 'AbortError' });
    expect(lm.calls.destroy).toBe(lm.calls.create.length);
  });

  describe('ja continuation', () => {
    const sentence = '花子は森の小道を歩いた。'; // 11 counted characters
    const ja = {
      lang: 'ja',
      category: 'story' as const,
      length: 'short' as LengthKey,
      subtopic: 'x',
    };

    it('generates a continuation until the target length is reached', async () => {
      const prompts: string[] = [];
      const lm = createMockLM({
        respond: (input, options) => {
          prompts.push(promptText(input));
          if (schemaKind(options) === 'passage')
            return JSON.stringify({ title: '森', paragraphs: [sentence.repeat(10)] });
          return JSON.stringify({ paragraphs: [sentence.repeat(15), sentence.repeat(10)] });
        },
      });
      const partials: number[] = [];
      const r = await generatePassage(lm, ja, {
        onPartial: (p) => partials.push(p.paragraphs.length),
      });
      expect(r.continuations).toBe(1);
      expect(r.passage.paragraphs).toHaveLength(3);
      expect(r.units).toEqual({ unit: 'chars', count: 35 * 11 });
      expect(prompts[1]).toContain(sentence.repeat(10));
      expect(prompts[1]).toMatch(/continue/i);
      expect(Math.max(...partials)).toBe(3);
    });

    it('stops after maxContinuations even when still short', async () => {
      const lm = createMockLM({
        respond: (_i, options) =>
          JSON.stringify(
            schemaKind(options) === 'passage'
              ? { title: '森', paragraphs: [sentence] }
              : { paragraphs: [sentence] },
          ),
      });
      const r = await generatePassage(lm, ja, { maxContinuations: 2 });
      expect(r.continuations).toBe(2);
      expect(r.passage.paragraphs).toHaveLength(3);
    });

    it('keeps the passage when a continuation fails', async () => {
      const lm = createMockLM({
        respond: (_i, options) =>
          schemaKind(options) === 'passage'
            ? JSON.stringify({ title: '森', paragraphs: [sentence] })
            : 'broken',
      });
      const r = await generatePassage(lm, ja, { maxContinuations: 1 });
      expect(r.passage.paragraphs).toEqual([sentence]);
      expect(r.continuations).toBe(0);
    });

    it('records the time of a failed continuation (review nit)', async () => {
      let t = 0;
      const lm = createMockLM({
        respond: (_i, options) => {
          t += 100;
          return schemaKind(options) === 'passage'
            ? JSON.stringify({ title: '森', paragraphs: [sentence] })
            : 'broken';
        },
      });
      const r = await generatePassage(lm, ja, { maxContinuations: 1, retries: 0, now: () => t });
      expect(r.continuations).toBe(0);
      expect(r.timings.continuationMs).toBe(100);
    });

    it('does not continue space languages', async () => {
      const lm = createMockLM({
        respond: () => JSON.stringify({ title: 'T', paragraphs: ['Short.'] }),
      });
      const r = await generatePassage(lm, opts, {});
      expect(r.continuations).toBe(0);
      expect(lm.calls.create.length).toBe(1);
    });
  });
});

describe('generateQuestions', () => {
  const passage = { title: 'T', paragraphs: ['Mia sold 12 lanterns on Monday.'] };
  const good = {
    question: 'How many lanterns did Mia sell?',
    correct: '12',
    distractors: ['10', '15', '20'],
    evidence: 'Mia sold 12 lanterns on Monday.',
  };

  it('returns one result per item, marks invalid items and cleans strings', async () => {
    let schema: unknown;
    const lm = createMockLM({
      respond: (_i, options) => {
        schema = options?.responseConstraint;
        return JSON.stringify({
          questions: [
            { ...good, question: 'How many lanterns did Mia sell? [' },
            { ...good, distractors: ['10', '15'] },
            { ...good, correct: '' },
          ],
        });
      },
    });
    const r = await generateQuestions(lm, passage, 'en', 3, {});
    expect(r).toHaveLength(3);
    expect(r[0]).toEqual({ ok: true, raw: good });
    expect(r[1]?.ok).toBe(false);
    expect(r[2]?.ok).toBe(false);
    const s = JSON.stringify(schema);
    expect(s).toContain('"distractors"');
    expect(s).toContain('"minItems":3');
    expect(s).not.toContain('answerIndex');
  });

  it('asks for the passage language, includes the passage and the questions to avoid', async () => {
    let text = '';
    const lm = createMockLM({
      respond: (input) => {
        text = promptText(input);
        return JSON.stringify({ questions: [good] });
      },
    });
    await generateQuestions(lm, passage, 'en', 1, { avoid: ['What color is the lantern?'] });
    expect(text).toContain('Mia sold 12 lanterns on Monday.');
    expect(text).toContain('What color is the lantern?');
    expect(text).toMatch(/English/);
  });

  it('ignores extra items beyond n', async () => {
    const lm = createMockLM({
      respond: () => JSON.stringify({ questions: [good, good, good] }),
    });
    expect(await generateQuestions(lm, passage, 'en', 2, {})).toHaveLength(2);
  });
});

describe('shuffleChoices', () => {
  const raw: RawQuestion = {
    question: 'Q',
    correct: 'right',
    distractors: ['w1', 'w2', 'w3'],
    evidence: 'E',
  };

  it('answerIndex always points to the correct answer', () => {
    const rng = mulberry32(1);
    for (let i = 0; i < 200; i += 1) {
      const q = shuffleChoices(raw, rng);
      expect(q.choices).toHaveLength(4);
      expect(q.choices[q.answerIndex]).toBe('right');
      expect([...q.choices].sort()).toEqual(['right', 'w1', 'w2', 'w3']);
      expect(q.question).toBe('Q');
      expect(q.evidence).toBe('E');
    }
  });

  it('does not bias the correct position', () => {
    const rng = mulberry32(42);
    const counts = [0, 0, 0, 0];
    const n = 4000;
    for (let i = 0; i < n; i += 1) {
      const idx = shuffleChoices(raw, rng).answerIndex;
      counts[idx] = (counts[idx] ?? 0) + 1;
    }
    for (const c of counts) expect(Math.abs(c - n / 4)).toBeLessThan(n * 0.04);
  });

  it('tracks the correct position even when a distractor has the same text', () => {
    const q = shuffleChoices({ ...raw, distractors: ['right', 'w2', 'w3'] }, () => 0);
    expect(q.choices[q.answerIndex]).toBe('right');
  });
});
