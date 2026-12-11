import { test as base, expect, type Page } from '@playwright/test';

// Training flow with a fake LanguageModel (design-speed-reading.md §8) and fake time for the
// RSVP playback (page.clock). The real built-in AI is never used.

const test = base.extend<{ pageErrors: string[] }>({
  pageErrors: [
    async ({ page }, use) => {
      const errors: string[] = [];
      page.on('pageerror', (e) => errors.push(e.message));
      page.on('console', (m) => {
        if (m.type() === 'error') errors.push(m.text());
      });
      await use(errors);
      expect(errors).toEqual([]);
    },
    { auto: true },
  ],
});

const PASSAGE = {
  title: 'The Lantern Shop',
  paragraphs: [
    'Mira opened a lantern shop in Varnholt. She sold twelve blue lanterns on the first Monday.',
    'Her brother Tobin painted the sign. The shop closed early on Friday because of a storm.',
  ],
};

/** Each correct answer is quoted word for word in the passage (evidence). */
const QUESTIONS = [
  [
    'Where did Mira open her shop?',
    'Varnholt',
    'Elmsford',
    'Quarry Bay',
    'Northmere',
    'Mira opened a lantern shop in Varnholt.',
  ],
  [
    'How many blue lanterns were sold on the first Monday?',
    'Twelve',
    'Three',
    'Twenty',
    'Seven',
    'She sold twelve blue lanterns on the first Monday.',
  ],
  [
    'Who painted the sign?',
    'Tobin',
    'Mira',
    'A neighbour',
    'The mayor',
    'Her brother Tobin painted the sign.',
  ],
  [
    'When did the shop close early?',
    'On Friday',
    'On Monday',
    'On Sunday',
    'On Wednesday',
    'The shop closed early on Friday because of a storm.',
  ],
  [
    'Why did the shop close early?',
    'A storm',
    'A festival',
    'A holiday',
    'A fire',
    'The shop closed early on Friday because of a storm.',
  ],
] as const;

const CORRECT = QUESTIONS.map((q) => q[1]);

interface FakeOptions {
  passage: typeof PASSAGE;
  questions: readonly (readonly string[])[];
  /** 'hang': the passage stream sends its first chunk and then never ends */
  mode?: 'ok' | 'hang';
  /** independent-solve calls answered wrong before answering right */
  wrongSolves?: number;
}

async function withFakeLM(page: Page, opts: Partial<FakeOptions> = {}): Promise<void> {
  const o: FakeOptions = { passage: PASSAGE, questions: QUESTIONS, ...opts };
  await page.addInitScript((o: FakeOptions) => {
    const w = window as unknown as { __fake: { destroyed: number } };
    w.__fake = { destroyed: 0 };
    let wrong = o.wrongSolves ?? 0;
    const correct = new Set(o.questions.map((q) => q[1]));
    type Msg = { content: string | { value: unknown }[] };
    const textOf = (input: string | Msg[]): string =>
      typeof input === 'string'
        ? input
        : input
            .map((m) =>
              typeof m.content === 'string'
                ? m.content
                : m.content.map((c) => (typeof c.value === 'string' ? c.value : '')).join(''),
            )
            .join('\n');
    const kindOf = (opts?: { responseConstraint?: unknown }): string => {
      const p = (opts?.responseConstraint as { properties?: Record<string, unknown> })?.properties;
      if (!p) return 'unknown';
      if ('title' in p) return 'passage';
      if ('questions' in p) return 'questions';
      if ('answers' in p) return 'answers';
      return 'unknown';
    };
    const respond = (input: string | Msg[], opts?: { responseConstraint?: unknown }): string => {
      const kind = kindOf(opts);
      if (kind === 'passage') return JSON.stringify(o.passage);
      if (kind === 'questions') {
        const schema = opts?.responseConstraint as
          | { properties: { questions: { minItems: number } } }
          | undefined;
        const n = schema?.properties.questions.minItems ?? 5;
        return JSON.stringify({
          questions: o.questions.slice(0, n).map((q) => ({
            question: q[0],
            correct: q[1],
            distractors: [q[2], q[3], q[4]],
            evidence: q[5],
          })),
        });
      }
      if (kind === 'answers') {
        const w = wrong > 0;
        if (w) wrong -= 1;
        const answers = textOf(input)
          .split(/^Q\d+\. /m)
          .slice(1)
          .map((block) => {
            const choices = block
              .split('\n')
              .map((l) => /^\s*(\d)\) (.*)$/.exec(l)?.[2])
              .filter((c): c is string => c !== undefined);
            const right = choices.findIndex((c) => correct.has(c));
            return w ? (right + 1) % 4 : right;
          });
        return JSON.stringify({ answers });
      }
      throw new Error(`unexpected prompt: ${kind}`);
    };
    const fake = {
      availability: async (c?: LanguageModelCreateCoreOptions) => {
        const lang = c?.expectedOutputs?.[0]?.languages?.[0] ?? 'en';
        return ['en', 'ja', 'es', 'de', 'fr'].includes(lang) ? 'available' : 'unavailable';
      },
      create: async (c?: LanguageModelCreateOptions) => {
        c?.signal?.throwIfAborted();
        return {
          contextWindow: 4096,
          contextUsage: 0,
          destroy() {
            w.__fake.destroyed += 1;
          },
          prompt: async (input: string | Msg[], opts?: LanguageModelPromptOptions) =>
            respond(input, opts),
          promptStreaming(input: string | Msg[], opts?: LanguageModelPromptOptions) {
            const text = respond(input, opts);
            const size = Math.ceil(text.length / 4);
            return new ReadableStream<string>({
              start(ctrl) {
                if (o.mode === 'hang') {
                  ctrl.enqueue(text.slice(0, Math.ceil(text.length / 2)));
                  return;
                }
                for (let i = 0; i < text.length; i += size) ctrl.enqueue(text.slice(i, i + size));
                ctrl.close();
              },
            });
          },
        };
      },
    };
    Object.defineProperty(window, 'LanguageModel', { value: fake, configurable: true });
  }, o);
}

const START = new Date('2026-12-10T09:00:00Z');

async function startExercise(
  page: Page,
  url = './',
  choose: (page: Page) => Promise<void> = async () => {},
): Promise<void> {
  await page.clock.install({ time: START });
  await page.goto(url);
  await expect(page.getByRole('heading', { name: '練習の設定' })).toBeVisible();
  await page.getByLabel('文章の言語').selectOption({ label: '英語' });
  await page.getByLabel('長さ').selectOption({ label: '短い' });
  await choose(page);
  await page.getByRole('button', { name: '文章を作って始める' }).click();
  await expect(page.getByRole('heading', { name: '読む' })).toBeVisible();
}

/** Starts the playback with paused fake time and reads to the end. */
async function readToEnd(page: Page): Promise<void> {
  await page.clock.pauseAt(new Date(START.getTime() + 120_000));
  await page.getByRole('button', { name: '読み始める' }).click();
  await page.clock.runFor(60_000);
  await expect(page.getByRole('heading', { name: '問題' })).toBeVisible();
}

async function answerAllCorrectly(page: Page): Promise<void> {
  const groups = page.locator('fieldset.question');
  await expect(groups).toHaveCount(5);
  for (const [i, answer] of CORRECT.entries()) {
    await groups.nth(i).getByLabel(answer, { exact: true }).check();
  }
}

const centered = async (page: Page): Promise<void> => {
  await page.getByLabel('配置').selectOption({ label: '中央（1 か所で切り替え）' });
};

/** Opacity of each unit span of the in-place display, and the text of the current ones. */
async function inPlaceState(page: Page) {
  return page.locator('.inplace .iu').evaluateAll((spans) => ({
    current: spans.filter((s) => s.classList.contains('current')).map((s) => s.textContent),
    opacities: spans.map((s) => Number(getComputedStyle(s).opacity)),
    currentOpacity: spans
      .filter((s) => s.classList.contains('current'))
      .map((s) => Number(getComputedStyle(s).opacity)),
    background: spans
      .filter((s) => s.classList.contains('current'))
      .map((s) => getComputedStyle(s).backgroundColor),
    /** visibility of the spans that are not current */
    othersVisibility: [
      ...new Set(
        spans
          .filter((s) => !s.classList.contains('current'))
          .map((s) => getComputedStyle(s).visibility),
      ),
    ],
  }));
}

/** Top of each unit span's line boxes (more than one: the span is broken across lines). */
async function spanTops(page: Page): Promise<number[][]> {
  return page
    .locator('.inplace .iu')
    .evaluateAll((spans) =>
      spans.map((s) => Array.from(s.getClientRects(), (r) => Math.round(r.top))),
    );
}

const PASSAGE_JA = {
  title: 'ランプの店',
  paragraphs: [
    'ミラはヴァルンホルトという港町で小さなランプの店を開いた。最初の月曜日には、青いランプを十二個も売ることができた。',
    '弟のトビンは店の看板を丁寧に描いた。金曜日は嵐が近づいていたので、店はいつもより早く閉まった。',
  ],
};

test('in place (default): settings -> generation -> reading -> answers -> result', async ({
  page,
}) => {
  await withFakeLM(page);
  await startExercise(page);
  const reading = page.locator('.screen-reading');
  await page.clock.pauseAt(new Date(START.getTime() + 120_000));
  // started from the keyboard: the stage gets :focus-visible
  await expect(page.getByRole('button', { name: '読み始める' })).toBeFocused();
  await page.keyboard.press('Space');

  // the whole passage is laid out as paragraphs, one span per word, marked with its language
  const stage = reading.locator('.inplace-stage');
  await expect(stage).toBeFocused();
  // the focus is shown by a bar at the side, not a frame around the whole passage (review nit 7)
  const focusStyle = await stage.evaluate((el) => ({
    visible: el.matches(':focus-visible'),
    outline: getComputedStyle(el).outlineStyle,
    shadow: getComputedStyle(el).boxShadow,
  }));
  expect(focusStyle.visible).toBe(true);
  expect(focusStyle.outline).toBe('none');
  expect(focusStyle.shadow).not.toBe('none');
  await expect(stage).toHaveAttribute('lang', 'en');
  await expect(stage.locator('p')).toHaveCount(2);
  await expect(stage.locator('p')).toHaveText(PASSAGE.paragraphs);
  await expect(reading.locator('.rsvp')).toHaveCount(0);

  // the current word is in the normal colour without a background band; the rest is dimmed
  let s = await inPlaceState(page);
  expect(s.current).toEqual(['Mira']);
  expect(s.currentOpacity).toEqual([1]);
  expect(s.background).toEqual(['rgba(0, 0, 0, 0)']);
  expect(s.opacities.filter((o) => o === 1)).toHaveLength(1);
  expect(s.opacities.filter((o) => Math.abs(o - 0.25) < 0.01)).toHaveLength(s.opacities.length - 1);

  // it moves through the passage in place: the second word, at its place in the text (page
  // coordinates: the page may be scrolling to keep the line at 1/3 of the window)
  const place = () =>
    stage.locator('.iu.current').evaluate((el: HTMLElement) => ({
      top: el.offsetTop,
      left: el.offsetLeft,
      right: el.offsetLeft + el.offsetWidth,
    }));
  const first = await place();
  await page.clock.runFor(300);
  s = await inPlaceState(page);
  expect(s.current).toEqual(['opened']);
  const second = await place();
  expect(second.top).toBe(first.top);
  expect(second.left).toBeGreaterThan(first.right);
  const word = stage.locator('.iu').nth(1);
  await expect(word).toHaveText('opened');
  await expect(word).toHaveClass(/current/);

  // the controls work the same way
  await page.keyboard.press('Space');
  await expect(reading.locator('.read-state')).toHaveText('一時停止中');
  await page.clock.runFor(2000);
  expect((await inPlaceState(page)).current).toEqual(['opened']);
  await page.keyboard.press('ArrowUp');
  await expect(reading.locator('.read-speed')).toHaveText('速度: 275 語/分');
  await page.keyboard.press('Space');

  await page.clock.runFor(60_000);
  await expect(page.getByRole('heading', { name: '問題' })).toBeVisible();
  await answerAllCorrectly(page);
  await page.getByRole('button', { name: '採点する' }).click();
  await expect(page.locator('.result-summary')).toContainText('100%（5 / 5 問）');
});

test('in place: invisible surroundings and 1-line units', async ({ page }) => {
  await withFakeLM(page);
  await page.setViewportSize({ width: 520, height: 700 });
  await startExercise(page, './', async (p) => {
    await p.getByLabel('周りの文字').selectOption({ label: '見えない' });
    await p.getByLabel('表示単位').selectOption({ label: '1 行（元の位置のみ）' });
    await expect(p.getByLabel('一度に表示する数（N）')).toBeDisabled();
  });
  await page.clock.pauseAt(new Date(START.getTime() + 120_000));
  await page.getByRole('button', { name: '読み始める' }).click();

  const stage = page.locator('.inplace-stage');
  const s = await inPlaceState(page);
  // the first rendered line: several words, all on the same y; the rest is invisible, also to
  // find in page, selection and screen readers (visibility: hidden; review nit 6)
  expect(s.current.length).toBeGreaterThan(1);
  expect(s.currentOpacity.every((o) => o === 1)).toBe(true);
  expect(s.othersVisibility).toEqual(['hidden']);
  await expect(stage.getByText('storm.', { exact: true })).toBeHidden();
  await expect(stage.getByText(s.current[0] ?? '', { exact: true }).first()).toBeVisible();
  const tops = await stage
    .locator('.iu')
    .evaluateAll((spans) => spans.map((sp) => Math.round(sp.getBoundingClientRect().top)));
  const lineTop = tops[0];
  expect(tops.slice(0, s.current.length).every((t) => t === lineTop)).toBe(true);
  expect(tops[s.current.length]).toBeGreaterThan(lineTop ?? 0);

  // a wider window: the lines are measured again and the reading goes on
  await page.setViewportSize({ width: 1100, height: 700 });
  await expect
    .poll(async () => (await inPlaceState(page)).current.length)
    .toBeGreaterThan(s.current.length);
  // re-wrapped without a width change (larger text): measured again too (review nit 4)
  const wide = (await inPlaceState(page)).current.length;
  // (CSSOM: the CSP blocks inline <style>)
  await page.locator('.inplace').evaluate((el: HTMLElement) => {
    el.style.fontSize = '2.6rem';
  });
  await expect.poll(async () => (await inPlaceState(page)).current.length).toBeLessThan(wide);
  await page.clock.runFor(60_000);
  await expect(page.getByRole('heading', { name: '問題' })).toBeVisible();
});

test('in place, Japanese at a narrow width: phrases are never broken across lines (review S1)', async ({
  page,
}) => {
  await withFakeLM(page, { passage: PASSAGE_JA });
  await page.setViewportSize({ width: 320, height: 700 });
  await page.clock.install({ time: START });
  await page.goto('./');
  await page.getByLabel('文章の言語').selectOption({ label: '日本語' });
  await page.getByLabel('表示単位').selectOption({ label: '1 行（元の位置のみ）' });
  await page.getByRole('button', { name: '文章を作って始める' }).click();
  await page.clock.pauseAt(new Date(START.getTime() + 120_000));
  await page.getByRole('button', { name: '読み始める' }).click();

  const stage = page.locator('.inplace-stage');
  await expect(stage).toHaveAttribute('lang', 'ja');
  // the text is still the passage (break opportunities add no visible characters)
  const texts = await stage
    .locator('p')
    .evaluateAll((ps) => ps.map((p) => (p.textContent ?? '').replaceAll('​', '')));
  expect(texts).toEqual(PASSAGE_JA.paragraphs);
  const tops = await spanTops(page);
  // every phrase is on one line, and there are several lines
  expect(tops.filter((t) => t.length !== 1)).toEqual([]);
  expect(new Set(tops.map((t) => t[0])).size).toBeGreaterThan(4);

  // each "line" unit is exactly one rendered line: the same top, and the next span is lower
  const currentSpans = () =>
    stage
      .locator('.iu')
      .evaluateAll((spans) =>
        spans.flatMap((s, i) => (s.classList.contains('current') ? [i] : [])),
      );
  for (let line = 0; line < 3; line += 1) {
    const current = await currentSpans();
    expect(current.length).toBeGreaterThan(0);
    const lineTops = new Set(current.map((i) => tops[i]?.[0]));
    expect(lineTops.size).toBe(1);
    const next = (current.at(-1) ?? 0) + 1;
    if (next < tops.length)
      expect(tops[next]?.[0]).toBeGreaterThan(tops[current[0] ?? 0]?.[0] ?? 0);
    // fake time in small steps until the next line is shown
    const before = current.join();
    for (let step = 0; step < 100 && (await currentSpans()).join() === before; step += 1) {
      await page.clock.runFor(100);
    }
    expect((await currentSpans()).join()).not.toBe(before);
  }
});

test('in place: auto-scroll keeps the line at 1/3 and comes back on resume (review nit 5)', async ({
  page,
}) => {
  const long = {
    ...PASSAGE,
    paragraphs: Array.from({ length: 8 }, (_, i) => PASSAGE.paragraphs[i % 2] ?? ''),
  };
  await withFakeLM(page, { passage: long });
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.setViewportSize({ width: 700, height: 420 });
  await startExercise(page);
  await page.clock.pauseAt(new Date(START.getTime() + 120_000));
  await page.getByRole('button', { name: '読み始める' }).click();
  const lineAt = () =>
    page
      .locator('.inplace .iu.current')
      .first()
      .evaluate((el) => el.getBoundingClientRect().top / window.innerHeight);
  await page.clock.runFor(15_000);
  await expect.poll(() => page.evaluate(() => window.scrollY)).toBeGreaterThan(0);
  expect(Math.abs((await lineAt()) - 1 / 3)).toBeLessThan(0.1);

  // the reader scrolls away while paused; resuming brings the current line back
  await page.keyboard.press('Space');
  await expect(page.locator('.read-state')).toHaveText('一時停止中');
  await page.evaluate(() => window.scrollTo(0, 0));
  await page.keyboard.press('Space');
  await expect(page.locator('.read-state')).toHaveText('');
  await expect.poll(() => page.evaluate(() => window.scrollY)).toBeGreaterThan(0);
  expect(Math.abs((await lineAt()) - 1 / 3)).toBeLessThan(0.1);
});

test('the "1 line" unit is only offered in place; centered falls back to one word', async ({
  page,
}) => {
  await withFakeLM(page);
  await page.goto('./');
  await page.getByLabel('表示単位').selectOption({ label: '1 行（元の位置のみ）' });
  await centered(page);
  await expect(page.getByLabel('表示単位')).toHaveValue('words');
  await expect(page.getByLabel('周りの文字')).toBeDisabled();
  await expect(page.getByLabel('表示単位').locator('option[value="line"]')).toBeDisabled();
});

test('centered (RSVP): settings -> generation -> RSVP -> answers -> result (?debug)', async ({
  page,
  context,
}) => {
  await context.grantPermissions(['clipboard-read', 'clipboard-write']);
  await withFakeLM(page);
  await startExercise(page, './?debug', centered);

  // before reading: the fictional-text notice, the flashing-text warning and the start button
  const reading = page.locator('.screen-reading');
  await expect(
    reading.getByText('AI が生成した架空の文章です（事実とは異なります）。'),
  ).toBeVisible();
  await expect(reading.getByRole('note')).toContainText('文字が高速に切り替わります');
  await expect(reading.getByRole('heading', { name: 'The Lantern Shop' })).toBeVisible();
  await expect(page.getByRole('button', { name: '読み始める' })).toBeFocused();

  await page.clock.pauseAt(new Date(START.getTime() + 120_000));
  await page.getByRole('button', { name: '読み始める' }).click();
  // one word at a time with the focus letter about 35% from the left: "Mira" -> M | i | ra
  const line = reading.locator('.rsvp-line');
  await expect(line).toHaveClass(/with-focus/);
  await expect(line.locator('.rsvp-left')).toHaveText('M');
  await expect(line.locator('.rsvp-focus')).toHaveText('i');
  await expect(line.locator('.rsvp-right')).toHaveText('ra');
  await expect(reading.locator('.rsvp')).toBeFocused();

  // the focus letter stays at the same x position for every word
  const x0 = await line.locator('.rsvp-focus').boundingBox();
  await page.clock.runFor(300);
  await expect(line.locator('.rsvp-focus')).not.toHaveText('i');
  const x1 = await line.locator('.rsvp-focus').boundingBox();
  expect(
    Math.abs((x1?.x ?? 0) + (x1?.width ?? 0) / 2 - ((x0?.x ?? 0) + (x0?.width ?? 0) / 2)),
  ).toBeLessThan(12);

  // Space pauses and resumes, ↑ is +10%, buttons do the same
  await page.keyboard.press('Space');
  await expect(reading.locator('.read-state')).toHaveText('一時停止中');
  const word = await line.textContent();
  await page.clock.runFor(2000);
  expect(await line.textContent()).toBe(word);
  await page.keyboard.press('ArrowUp');
  await expect(reading.locator('.read-speed')).toHaveText('速度: 275 語/分');
  await reading.getByRole('button', { name: '速度を 10% 下げる' }).click();
  await expect(reading.locator('.read-speed')).toHaveText('速度: 248 語/分');
  await reading.getByRole('button', { name: '再開' }).click();
  await expect(reading.locator('.read-state')).toHaveText('');

  // holding Space: the key repeat does not toggle again and again (review S8)
  await page.keyboard.down('Space');
  await page.keyboard.down('Space');
  await page.keyboard.down('Space');
  await page.keyboard.up('Space');
  await expect(reading.locator('.read-state')).toHaveText('一時停止中');
  await page.keyboard.press('Space');
  await expect(reading.locator('.read-state')).toHaveText('');

  // the passage text is marked with its language (review S7)
  await expect(reading.locator('.rsvp')).toHaveAttribute('lang', 'en');

  await page.clock.runFor(60_000);
  await expect(page.getByRole('heading', { name: '問題' })).toBeVisible();
  await expect(page.locator('.q-list')).toHaveAttribute('lang', 'en');
  await answerAllCorrectly(page);
  await page.getByRole('button', { name: '採点する' }).click();

  const result = page.locator('.screen-result');
  await expect(page.getByRole('heading', { name: '結果' })).toBeFocused();
  await expect(result.locator('.result-summary')).toContainText('100%（5 / 5 問）');
  await expect(result.locator('.result-summary')).toContainText('語/分');
  await expect(
    result.getByText('AI が生成した架空の文章です（事実とは異なります）。'),
  ).toBeVisible();
  await expect(result.locator('.result-answers li.ok')).toHaveCount(5);
  // evidence highlighted in the passage (Q4 and Q5 share a sentence)
  await expect(result.locator('.result-passage mark')).toHaveCount(4);
  await expect(result.locator('.result-passage mark').last()).toContainText('Q4,Q5');
  await expect(result.locator('.result-passage .mark-label')).toHaveCount(4);
  await expect(result.locator('.result-reread')).toHaveCount(0);

  // ?debug: the stats JSON and a copy button
  const json = result.locator('.debug-json');
  await expect(json).toContainText('"passRate": 1');
  await expect(json).toContainText('"category": "story"');
  await result.getByRole('button', { name: 'JSON をコピー' }).click();
  await expect(result.locator('.debug')).toContainText('コピーしました。');
  const copied = await page.evaluate(() => navigator.clipboard.readText());
  expect(JSON.parse(copied).stats.finalCount).toBe(5);

  // settings were saved (sr:settings)
  const saved = await page.evaluate(() => localStorage.getItem('sr:settings'));
  expect(JSON.parse(saved ?? '{}')).toMatchObject({ lang: 'en', speed: { wpm: 248 } });

  // again: the same passage from the start; the result is marked as a re-read (review nit)
  await result.getByRole('button', { name: '同じ文章をもう一度' }).click();
  await page.getByRole('button', { name: '読み始める' }).click();
  await page.clock.runFor(60_000);
  await answerAllCorrectly(page);
  await page.getByRole('button', { name: '採点する' }).click();
  await expect(page.locator('.result-reread')).toContainText('2 回目以降');
});

test('generate everything first: too few questions are reported before reading (review S4)', async ({
  page,
}) => {
  await withFakeLM(page, { wrongSolves: 7 });
  await page.goto('./');
  await page.getByLabel('文章の言語').selectOption({ label: '英語' });
  await page.getByLabel('問題まで全部作ってから読み始める').check();
  await page.getByRole('button', { name: '文章を作って始める' }).click();
  const screen = page.locator('.screen-questions');
  await expect(screen.getByRole('status').first()).toHaveText('問題を作れませんでした。');
  await expect(screen).toContainText('文章はまだ読んでいません');
  await screen.getByRole('button', { name: '問題だけ作り直す' }).click();
  await expect(page.getByRole('heading', { name: '読む' })).toBeVisible();
  await expect(page.getByRole('button', { name: '読み始める' })).toBeVisible();
});

test('too few questions: recreate only the questions', async ({ page }) => {
  // every independent answer of the first question set is wrong -> fewer than 3 questions
  await withFakeLM(page, { wrongSolves: 7 });
  await startExercise(page);
  await readToEnd(page);
  const screen = page.locator('.screen-questions');
  await expect(screen.getByRole('status').first()).toHaveText('問題を作れませんでした。');
  const regenerate = screen.getByRole('button', { name: '問題だけ作り直す' });
  await expect(regenerate).toBeFocused();
  await expect(screen.getByRole('button', { name: '新しい文章' })).toBeVisible();
  await regenerate.click();
  await answerAllCorrectly(page);
  await page.getByRole('button', { name: '採点する' }).click();
  await expect(page.locator('.result-summary')).toContainText('100%');
  // not ?debug: no tuning data
  await expect(page.locator('.debug')).toHaveCount(0);
});

test('generation can be cancelled while the passage streams in', async ({ page }) => {
  await withFakeLM(page, { mode: 'hang' });
  await page.goto('./');
  await page.getByLabel('文章の言語').selectOption({ label: '英語' });
  await page.getByRole('button', { name: '文章を作って始める' }).click();

  const screen = page.locator('.screen-generating');
  await expect(page.getByRole('heading', { name: '文章を作成中' })).toBeVisible();
  await expect(
    screen.getByText('AI が生成した架空の文章です（事実とは異なります）。'),
  ).toBeVisible();
  await expect(screen.locator('.gen-status')).toHaveText('文章を作成中…');
  // only the title and the length so far: the text itself is not shown before speed reading
  // (user decision 2026-12-10, review S3)
  await expect(screen.locator('.gen-title')).toHaveText('The Lantern Shop');
  await expect(screen.locator('.gen-progress')).toHaveText(/^\d+ \/ 200 語（1 段落）$/);
  await expect(screen.getByRole('progressbar', { name: '文章の長さ' })).toBeVisible();
  await expect(page.getByText(/Mira opened/)).toHaveCount(0);
  await expect(screen.locator('.gen-preview')).toHaveCount(0);
  const cancel = screen.getByRole('button', { name: '中断' });
  await expect(cancel).toBeFocused();
  await cancel.click();

  await expect(page.getByRole('heading', { name: '練習の設定' })).toBeVisible();
  await expect(page.locator('.screen-settings .notice')).toHaveText('中断しました。');
  await expect
    .poll(() =>
      page.evaluate(
        () => (window as unknown as { __fake: { destroyed: number } }).__fake.destroyed,
      ),
    )
    .toBeGreaterThan(0);
});

test('?debug shows the streamed passage while generating', async ({ page }) => {
  await withFakeLM(page, { mode: 'hang' });
  await page.goto('./?debug');
  await page.getByLabel('文章の言語').selectOption({ label: '英語' });
  await page.getByRole('button', { name: '文章を作って始める' }).click();
  const preview = page.locator('.screen-generating .gen-preview');
  await expect(preview).toContainText('Mira opened');
  await expect(preview.locator('.preview-body')).toHaveAttribute('lang', 'en');
});

test('the settings screen follows the UI language and keeps the choices', async ({ page }) => {
  await withFakeLM(page);
  await page.goto('./');
  await page.getByLabel('カテゴリ').selectOption({ label: '架空の歴史風' });
  await page.getByRole('button', { name: 'Switch the UI language to English' }).click();
  await expect(page.getByRole('heading', { name: 'Practice settings' })).toBeVisible();
  await expect(page.getByLabel('Category')).toHaveValue('fictional-history');
  await expect(page.getByLabel('Passage language').locator('option')).toHaveText([
    'English',
    'Japanese',
    'Spanish',
    'German',
    'French',
  ]);
});
