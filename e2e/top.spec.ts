import { expect, type Page, test } from '@playwright/test';

// The built-in AI is never used for real: each test replaces window.LanguageModel before the page
// scripts run (design.md §13). Only the page behaviour around it is checked.

/** No Prompt API at all (other browsers, old Chrome). */
async function withoutLanguageModel(page: Page): Promise<void> {
  await page.addInitScript(() => {
    Object.defineProperty(window, 'LanguageModel', { value: undefined, configurable: true });
  });
}

/** A fake LanguageModel whose availability() returns `state` until create() has run. */
async function withFakeLanguageModel(page: Page, state: Availability): Promise<void> {
  await page.addInitScript((initial: Availability) => {
    let downloaded = initial === 'available';
    const fake = {
      availability: async (o?: LanguageModelCreateCoreOptions) => {
        const lang = o?.expectedOutputs?.[0]?.languages?.[0] ?? 'en';
        if (!['en', 'ja', 'es', 'de', 'fr'].includes(lang)) return 'unavailable';
        return downloaded ? 'available' : initial;
      },
      create: async (o?: LanguageModelCreateOptions) => {
        (window as unknown as { __creates: number }).__creates += 1;
        const monitor = new EventTarget();
        o?.monitor?.(monitor as CreateMonitor);
        for (const loaded of [0, 0.5, 1]) {
          await new Promise((r) => setTimeout(r, 50));
          monitor.dispatchEvent(Object.assign(new Event('downloadprogress'), { loaded }));
        }
        downloaded = true;
        return {
          destroy() {},
          prompt: async () => '',
          promptStreaming: () => new ReadableStream(),
        };
      },
    };
    (window as unknown as { __creates: number }).__creates = 0;
    Object.defineProperty(window, 'LanguageModel', { value: fake, configurable: true });
  }, state);
}

const createCalls = (page: Page): Promise<number> =>
  page.evaluate(() => (window as unknown as { __creates: number }).__creates);

/** Fails the test on uncaught errors and console errors (e.g. CSP / Trusted Types violations). */
let pageErrors: string[] = [];
test.beforeEach(({ page }) => {
  pageErrors = [];
  page.on('pageerror', (e) => pageErrors.push(e.message));
  page.on('console', (m) => {
    if (m.type() === 'error') pageErrors.push(m.text());
  });
});
test.afterEach(() => {
  expect(pageErrors).toEqual([]);
});

test('the top page opens with the title, version and footer notices', async ({ page }) => {
  await withoutLanguageModel(page);
  await page.goto('./');
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('速読トレーニング');
  await expect(page.getByText(/バージョン \d+\.\d+\.\d+/)).toBeVisible();
  await expect(page.getByText('AI の出力は誤りを含むことがあります。')).toBeVisible();
  await expect(page.getByRole('link', { name: '禁止用途ポリシー' })).toHaveAttribute(
    'href',
    /policies\.google\.com/,
  );
});

test('an environment without built-in AI shows the guidance and requirements', async ({ page }) => {
  await withoutLanguageModel(page);
  await page.goto('./');
  const panel = page.locator('.env-panel');
  await expect(panel).toHaveAttribute('data-tone', 'ng');
  await expect(panel).toContainText('この環境では内蔵 AI を使えません');
  await expect(panel).toContainText('このブラウザでは内蔵 AI（Prompt API）が使えません。');
  await expect(panel.getByRole('heading', { name: '必要な環境' })).toBeVisible();
  await expect(panel.locator('.env-requirements li')).toHaveCount(4);
  await expect(panel.getByRole('button')).toHaveCount(0);
});

test('a downloadable model is only downloaded after pressing the button', async ({ page }) => {
  await withFakeLanguageModel(page, 'downloadable');
  await page.goto('./');
  const panel = page.locator('.env-panel');
  await expect(panel).toHaveAttribute('data-tone', 'action');
  await expect(panel).toContainText('英語、日本語、スペイン語、ドイツ語、フランス語');
  expect(await createCalls(page)).toBe(0);
  await panel.getByRole('button', { name: 'AI を準備する（モデルをダウンロード）' }).click();
  await expect(panel).toHaveAttribute('data-tone', 'ok');
  await expect(panel).toContainText('内蔵 AI を使えます');
  expect(await createCalls(page)).toBe(1);
});

test('the UI language can be switched to English and is remembered', async ({ page }) => {
  await withoutLanguageModel(page);
  await page.goto('./');
  await page.getByRole('button', { name: 'Switch the UI language to English' }).click();
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Speed Reading Trainer');
  await expect(page.locator('.env-panel')).toContainText(
    'Built-in AI is not available in this environment',
  );
  await page.reload();
  await expect(page.locator('html')).toHaveAttribute('lang', 'en');
});
