# speed-reading-demo

A speed reading trainer that generates passages and comprehension questions with **Chrome built-in AI (Gemini Nano, Prompt API)**. Everything runs in your browser; there is no server.

> Status: in development. The top page shows the environment check (built-in AI support, model download); the practice screens are not available yet.

Chrome 内蔵 AI（Gemini Nano / Prompt API）で文章と理解度問題を作る速読トレーニングのデモです。処理はすべてブラウザ内で行い、サーバーはありません。現在はトップページの環境チェック（対応状況・モデルのダウンロード）のみです。

## Requirements / 動作環境

- Desktop Chrome 148+ (Windows 10/11, macOS 13+, Linux, ChromeOS on Chromebook Plus)
- 22 GB free disk space on the Chrome profile volume, and a GPU with more than 4 GB VRAM or 16 GB RAM + 4 cores
- See <https://developer.chrome.com/docs/ai/get-started>

## Development / 開発

```sh
npm ci
npm run dev        # http://localhost:5173/speed-reading-demo/
npm run check      # Biome + tsc --noEmit + forbidden HTML sink check
npm test           # Vitest
npm run test:e2e   # Playwright against the production build (built-in AI is mocked)
npm run build      # dist/
npm run preview    # serve dist/
```

Before the first `npm run test:e2e`, install the browser once: `npx playwright install chromium`.

`src/shared/` is shared with the language learning demo by copying; see [`src/shared/SOURCE.md`](src/shared/SOURCE.md).

The feasibility-check (PoC) page lived in `poc/` until the tag `poc-final`; its results are documented separately. / 事前検証（PoC）ページはタグ `poc-final` まで `poc/` にありました。結果は別途まとめています。

Node.js 26 LTS is used in CI and recommended locally.

### Build settings / ビルド設定

| Variable          | Default                | Purpose                                                                             |
| ----------------- | ---------------------- | ----------------------------------------------------------------------------------- |
| `VITE_BASE`       | `/speed-reading-demo/` | Public base path (`/` for Firebase Hosting)                                         |
| `VITE_OT_TOKENS`  | empty                  | Origin trial tokens, comma separated; emitted as `<meta http-equiv="origin-trial">` |
| `VITE_SOURCE_URL` | this GitHub repository | Footer "source code" link (http/https only)                                         |

In GitHub Actions these come from repository variables (`vars.VITE_BASE`, `vars.VITE_OT_TOKENS`, `vars.VITE_SOURCE_URL`).

The production build adds a Content-Security-Policy `<meta>` (including `require-trusted-types-for 'script'`). AI output is rendered with `textContent` only; `npm run check` fails on `innerHTML` and similar HTML-string sinks.

## Deploy / デプロイ

Pushing to `main` runs `.github/workflows/ci.yml` (check, test, e2e, build) and deploys `dist/` to GitHub Pages. Set **Settings → Pages → Source** to **GitHub Actions** once.

## Notes / 注意

- AI output may be inaccurate. / AI の出力は誤りを含むことがあります。
- Do not use this demo in ways that violate Google's [Generative AI Prohibited Use Policy](https://policies.google.com/terms/generative-ai/use-policy). / Google の生成 AI 禁止用途ポリシーに反する使い方をしないでください。
