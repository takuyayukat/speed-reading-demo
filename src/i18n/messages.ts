// UI messages of the speed reading app (design.md §7). Shared panel messages are in
// src/shared/i18n/env-messages.ts.
import type { UiLang } from '../shared/i18n/index';

const ja = {
  'app.title': '速読トレーニング',
  'app.lead':
    'Chrome 内蔵 AI（Gemini Nano）で文章と理解度問題を作り、表示方式を選んで速読を練習するデモです。AI の処理はすべてこのブラウザの中で行われます。',
  'app.wip': '練習画面は準備中です。',
  'ui.switchLang': 'English',
  'ui.switchLangLabel': 'Switch the UI language to English',
  'footer.version': 'バージョン {version}',
  'footer.aiNotice': 'AI の出力は誤りを含むことがあります。',
  'footer.policy': 'Google の生成 AI の禁止用途ポリシーに反する使い方をしないでください:',
  'footer.policyLink': '禁止用途ポリシー',
  'footer.poc': 'PoC ページ（開発用）',
} as const;

export type AppMessageKey = keyof typeof ja;

const en: Record<AppMessageKey, string> = {
  'app.title': 'Speed Reading Trainer',
  'app.lead':
    'A demo that uses Chrome built-in AI (Gemini Nano) to write passages and comprehension questions so you can practise speed reading with different display modes. All AI processing happens inside this browser.',
  'app.wip': 'The practice screens are coming soon.',
  'ui.switchLang': '日本語',
  'ui.switchLangLabel': 'UI の言語を日本語に切り替える',
  'footer.version': 'Version {version}',
  'footer.aiNotice': 'AI output may contain mistakes.',
  'footer.policy': "Do not use this demo in ways that violate Google's Generative AI policy:",
  'footer.policyLink': 'Prohibited Use Policy',
  'footer.poc': 'PoC page (for development)',
};

export const APP_MESSAGES: Record<UiLang, Record<AppMessageKey, string>> = { ja, en };

/** Google Generative AI Prohibited Use Policy (design.md §7 footer). */
export const POLICY_URL = 'https://policies.google.com/terms/generative-ai/use-policy';
