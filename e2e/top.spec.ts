import { test as base, expect, type Page } from '@playwright/test';

// The built-in AI is never used for real: each test replaces window.LanguageModel before the page
// scripts run (design.md §13). Only the page behaviour around it is checked.

/**
 * Every test fails on uncaught errors and console errors (e.g. CSP / Trusted Types violations).
 * The errors are collected per test by an automatic fixture, so tests cannot leak into each other.
 */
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

/** No Prompt API at all (other browsers, old Chrome). */
async function withoutLanguageModel(page: Page): Promise<void> {
  await page.addInitScript(() => {
    Object.defineProperty(window, 'LanguageModel', { value: undefined, configurable: true });
  });
}

interface FakeOptions {
  /** availability() until a create() has succeeded */
  state: Availability;
  /** 'quick': 0 → 0.5 → 1 then done; 'endless': progress keeps coming until aborted */
  download?: 'quick' | 'endless';
  /** reject the first create() with this DOMException name */
  failFirstCreate?: string;
}

/** A fake LanguageModel; create() honours its AbortSignal like Chrome. */
async function withFakeLanguageModel(page: Page, opts: FakeOptions): Promise<void> {
  await page.addInitScript((o: FakeOptions) => {
    const w = window as unknown as { __creates: number };
    let downloaded = o.state === 'available';
    const sleep = (ms: number, signal?: AbortSignal) =>
      new Promise<void>((resolve, reject) => {
        const t = setTimeout(resolve, ms);
        signal?.addEventListener('abort', () => {
          clearTimeout(t);
          reject(signal.reason);
        });
      });
    const fake = {
      availability: async (c?: LanguageModelCreateCoreOptions) => {
        const lang = c?.expectedOutputs?.[0]?.languages?.[0] ?? 'en';
        if (!['en', 'ja', 'es', 'de', 'fr'].includes(lang)) return 'unavailable';
        return downloaded ? 'available' : o.state;
      },
      create: async (c?: LanguageModelCreateOptions) => {
        w.__creates += 1;
        const signal = c?.signal;
        signal?.throwIfAborted();
        if (o.failFirstCreate && w.__creates === 1) {
          await sleep(50, signal);
          throw new DOMException('fake failure', o.failFirstCreate);
        }
        const monitor = new EventTarget();
        c?.monitor?.(monitor as CreateMonitor);
        const progress = (loaded: number) =>
          monitor.dispatchEvent(Object.assign(new Event('downloadprogress'), { loaded }));
        if (o.download === 'endless') {
          for (let i = 0; ; i += 1) {
            await sleep(20, signal);
            progress(Math.min(0.99, i / 200));
          }
        }
        for (const loaded of [0, 0.5, 1]) {
          await sleep(50, signal);
          progress(loaded);
        }
        downloaded = true;
        return {
          destroy() {},
          prompt: async () => '',
          promptStreaming: () => new ReadableStream(),
        };
      },
    };
    w.__creates = 0;
    Object.defineProperty(window, 'LanguageModel', { value: fake, configurable: true });
  }, opts);
}

const createCalls = (page: Page): Promise<number> =>
  page.evaluate(() => (window as unknown as { __creates: number }).__creates);

const PREPARE = 'AI を準備する（モデルをダウンロード）';

test('the top page opens with the title, version and footer links', async ({ page }) => {
  await withoutLanguageModel(page);
  await page.goto('./');
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('速読トレーニング');
  await expect(page.getByText(/バージョン \d+\.\d+\.\d+/)).toBeVisible();
  await expect(page.getByText('AI の出力は誤りを含むことがあります。')).toBeVisible();
  await expect(page.getByRole('link', { name: '禁止用途ポリシー' })).toHaveAttribute(
    'href',
    /policies\.google\.com/,
  );
  await expect(page.getByRole('link', { name: 'ソースコード' })).toHaveAttribute(
    'href',
    /^https:\/\/github\.com\//,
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
  await withFakeLanguageModel(page, { state: 'downloadable' });
  await page.goto('./');
  const panel = page.locator('.env-panel');
  await expect(panel).toHaveAttribute('data-tone', 'action');
  await expect(panel).toContainText('英語、日本語、スペイン語、ドイツ語、フランス語');
  expect(await createCalls(page)).toBe(0);
  await panel.getByRole('button', { name: PREPARE }).click();
  await expect(panel).toHaveAttribute('data-tone', 'ok');
  await expect(panel).toContainText('内蔵 AI を使えます');
  expect(await createCalls(page)).toBe(1);
});

test('the download can be cancelled, and the prepare button comes back', async ({ page }) => {
  await withFakeLanguageModel(page, { state: 'downloadable', download: 'endless' });
  await page.goto('./');
  const panel = page.locator('.env-panel');
  await panel.getByRole('button', { name: PREPARE }).click();

  const cancel = panel.getByRole('button', { name: '中止' });
  await expect(cancel).toBeFocused();
  const bar = panel.getByRole('progressbar', { name: 'モデルのダウンロード' });
  await expect(bar).toBeVisible();
  await expect(panel.locator('.env-status')).toContainText(/ダウンロード中… \d+%/);

  // progress events update the panel in place: the same button and live region stay attached
  const cancelNode = await cancel.elementHandle();
  const statusNode = await panel.locator('.env-status').elementHandle();
  await expect(panel.locator('.env-status')).toContainText(/ダウンロード中… [1-9]\d*%/);
  expect(await cancelNode?.evaluate((el) => el.isConnected)).toBe(true);
  expect(await statusNode?.evaluate((el) => el.isConnected)).toBe(true);

  await cancel.click();
  await expect(panel.locator('.env-status')).toHaveText('中止しました');
  await expect(bar).toBeHidden();
  await expect(cancel).toBeHidden();
  const prepare = panel.getByRole('button', { name: PREPARE });
  await expect(prepare).toBeVisible();
  await expect(prepare).toBeFocused();
  await expect(panel).toHaveAttribute('data-tone', 'action');
});

test('a failed preparation shows the error and can be retried', async ({ page }) => {
  await withFakeLanguageModel(page, { state: 'downloadable', failFirstCreate: 'NetworkError' });
  await page.goto('./');
  const panel = page.locator('.env-panel');
  await panel.getByRole('button', { name: PREPARE }).click();
  await expect(panel.locator('.env-status')).toHaveText('準備に失敗しました（NetworkError）');
  const retry = panel.getByRole('button', { name: PREPARE });
  await expect(retry).toBeFocused();
  await retry.click();
  await expect(panel).toHaveAttribute('data-tone', 'ok');
  expect(await createCalls(page)).toBe(2);
});

test('the UI language can be switched to English and is remembered', async ({ page }) => {
  await withoutLanguageModel(page);
  await page.goto('./');
  await page.getByRole('button', { name: 'Switch the UI language to English' }).click();
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Speed Reading Trainer');
  await expect(page.locator('.env-panel')).toContainText(
    'Built-in AI is not available in this environment',
  );
  await expect(page.getByRole('link', { name: 'Source code' })).toBeVisible();
  await page.reload();
  await expect(page.locator('html')).toHaveAttribute('lang', 'en');
});
