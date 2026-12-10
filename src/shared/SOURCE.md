# src/shared — 両デモの共通モジュール

速読訓練（このリポジトリ）が**元**。語学学習（`language-learning-demo`）へは**コピー**で共有する（design.md §5.3「コピー（確定）」）。

## このディレクトリの記録

| 項目             | 値                                                                                  |
| ---------------- | ----------------------------------------------------------------------------------- |
| 元リポジトリ     | `speed-reading-demo`（このリポジトリが元）                                          |
| 作成             | 2026-12-09（P1-a。PoC の `poc/lib/` から移動 + 追加）                               |
| コピー先での記録 | コピー先の `src/shared/SOURCE.md` の「コピー元」表に、元のコミット SHA と日付を書く |

## 中身

| パス                                                                  | 内容                                                                                                                                                   | 依存                     |
| --------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------ |
| `util.ts`                                                             | `errorInfo` / `timed` / `Clock`                                                                                                                        | なし                     |
| `ai/abort.ts`                                                         | タイムアウト（`withTimeout`）・中断（`raceSignal`）・エラー判定                                                                                        | なし                     |
| `ai/lm.ts`                                                            | `LanguageModel` の構造的な型、`getLanguageModel`、言語オプション、`availability()` の上限つき呼び出し                                                  | `@types/dom-chromium-ai` |
| `ai/session.ts`                                                       | `streamPrompt` / `createIfAvailable` / `prepareModel`（ダウンロード進捗）/ `withSession` / `generateJson`（構造化出力 + 検証 + タイムアウト + 再試行） |                          |
| `ai/json.ts`                                                          | `parseJson` と検証結果の型                                                                                                                             |                          |
| `ai/languages.ts`                                                     | 対応言語の動的判定・キャッシュ・組み合わせ確認・表示名（design.md §3.3）                                                                               |                          |
| `ai/env.ts`                                                           | 環境チェック（`checkEnvironment`）と非対応の理由                                                                                                       | `speech/recognition.ts`  |
| `ai/env-info.ts`                                                      | ブラウザ判定（`parseBrowser`: Google Chrome と他の Chromium 系を区別）、モバイル判定（`detectMobile`）、診断用の環境情報                               |                          |
| `text/script.ts`                                                      | `usesSpaces`（文字体系の判定）                                                                                                                         |                          |
| `text/segment.ts`                                                     | 語数・文字数、文分割、読む単位への分割（文節パーサーは呼び出し側が渡す。速読は `src/core/segment.ts` で BudouX を渡す）                                | なし                     |
| `text/normalize.ts` / `text/similarity.ts`                            | 比較前の正規化、Dice 係数・編集距離                                                                                                                    |                          |
| `speech/recognition.ts` / `speech/synthesis.ts`                       | 音声認識・読み上げのラッパー                                                                                                                           |                          |
| `i18n/index.ts` / `i18n/env-messages.ts`                              | UI 文言の仕組み（ja / en）と環境チェックパネルの文言                                                                                                   |                          |
| `ui/dom.ts` / `ui/env-view.ts` / `ui/env-panel.ts` / `ui/progress.ts` | DOM ヘルパー、環境チェックパネル（表示内容の計算と、要素を保持したままの差分更新）、進捗バー                                                           |                          |
| `ui/env-controller.ts`                                                | 環境チェック画面の状態と処理（DOM なし）。デモ固有の確認は `checkOptions`（例: 語学の `audioInput`）/ `prepareOptions` で渡す                          |                          |
| `styles/base.css`                                                     | 共通の見た目（ダークモード対応）                                                                                                                       |                          |
| `testing/mock-lm.ts`                                                  | `LanguageModel` のモック（Vitest）                                                                                                                     |                          |

- テストは各ファイルの隣の `*.test.ts`（一緒にコピーする）
- **デモ固有の処理は書かない**（デモ固有は `src/core/` や `src/app/`）。例: 速読の根拠照合は `src/core/verify.ts`、BudouX による読む単位は `src/core/segment.ts`
- **実行時の npm 依存は 0**。型だけ `@types/dom-chromium-ai`（devDependencies）を使う。`boundary.test.ts` が `src/shared/` の外（npm パッケージ・`src/core/`・`src/app/`・`poc/`）の import を検出して失敗させる
- 音声系の確認（`audioInput` / `speechRecognition` / `speechSynthesis`）は `checkEnvironment` と `EnvController` の `checkOptions` で取得できる。パネルへの音声行の表示は語学デモ（P2）で追加する

## 語学デモへコピーする際の手順

1. 元（このリポジトリ）で検証ゲートがグリーンなことを確認し、コピー元のコミット SHA を控える

   ```sh
   cd speed-reading-demo
   npm run check && npm test
   git rev-parse HEAD
   ```
2. コピー先で `src/shared/` を丸ごと置き換える（コピー先で直接直した箇所がないか、先に差分を確認する）

   ```sh
   cd language-learning-demo
   diff -r ../speed-reading-demo/src/shared src/shared   # コピー先だけの変更があれば、先に元へ反映する
   rm -rf src/shared && cp -R ../speed-reading-demo/src/shared src/shared
   ```
3. 依存をそろえる: `@types/dom-chromium-ai` を元の `package.json` と同じ版で入れる（devDependencies）。`tsconfig.json` の `types` に `dom-chromium-ai` と（`boundary.test.ts` 用に）`node` を入れる。`budoux` は不要
4. コピー先の `src/shared/SOURCE.md` の冒頭に「コピー元」表を足す（元リポジトリ・コミット SHA・日付）。この表はコピー先だけに置き、次回のコピーでも残す（手順 2 の前に退避しておく）
5. コピー先で `npm run check && npm test && npm run build` を通す
6. 共通部分を**コピー先で**直したくなったら、まず元（このリポジトリ）で直してから手順 1 からやり直す（片方だけの修正を作らない）

## 未実装（必要になった時点で追加）

| 設計（design.md §5.3 / §9）                                  | 状況                                                                                                                   |
| ------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------- |
| `speech/locale.ts`（`resolveLocale`）                        | 未実装。速読訓練では使わないため、語学学習の P2 で追加する                                                             |
| `storage`（設定・履歴・書き出し / 読み込み）                 | 未実装。速読訓練の P1-c（履歴保存）で追加する                                                                          |
| `types.d.ts`（自前の型宣言）                                 | 置いていない。`LanguageModel` は `@types/dom-chromium-ai`、音声認識は `speech/recognition.ts` の構造的な型で足りている |
| `testing/` の `SpeechRecognition` / `speechSynthesis` モック | 各テスト内の小さなモックで足りているため未作成                                                                         |
| zh / th の BudouX モデル                                     | 同梱しない（gzip で約 60 KB 増えるため）。Prompt API が対応したら `src/core/segment.ts`（速読側）に足す                |
| 環境チェックパネルの音声行（音声認識・読み上げ・音声入力）   | 未実装。判定と `checkOptions` はあり、表示（`env-view.ts`）は語学デモの P2 で追加する                                  |
