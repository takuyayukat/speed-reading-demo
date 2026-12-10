import { describe, expect, it } from 'vitest';
import type { EnvCheck } from '../ai/env';
import { ENV_MESSAGES } from '../i18n/env-messages';
import { createTranslate } from '../i18n/index';
import { type EnvViewInput, envView } from './env-view';

const t = createTranslate(ENV_MESSAGES.ja);
const tEn = createTranslate(ENV_MESSAGES.en);

const check = (over: Partial<EnvCheck> = {}): EnvCheck => ({
  model: 'available',
  browser: { brand: 'Google Chrome', version: '158.0.1.2', googleChrome: true, source: 'ua-ch' },
  chromeMajor: 158,
  mobile: false,
  speechRecognition: true,
  speechSynthesis: true,
  ...over,
});
const input = (over: Partial<EnvViewInput> = {}): EnvViewInput => ({
  check: check(),
  languages: ['en', 'ja'],
  uiLang: 'ja',
  prepare: { phase: 'idle' },
  ...over,
});

describe('envView', () => {
  it('shows a checking state before the first result', () => {
    const v = envView(input({ check: null, languages: null }), t);
    expect(v).toMatchObject({
      title: '環境チェック',
      tone: 'checking',
      headline: '確認中…',
      prepareButton: null,
      cancelLabel: '中止',
    });
  });

  it('lists browser, model state and language names when available', () => {
    const v = envView(input(), t);
    expect(v.tone).toBe('ok');
    expect(v.headline).toBe('内蔵 AI を使えます');
    expect(v.rows).toEqual([
      { label: 'ブラウザ', value: 'Google Chrome 158.0.1.2' },
      { label: '内蔵 AI（Prompt API）', value: '利用可' },
      { label: '使える言語', value: '英語、日本語' },
    ]);
    expect(v.prepareButton).toBeNull();
    expect(v.requirements).toBeNull();
  });

  it('names languages in English for the English UI', () => {
    const v = envView(input({ uiLang: 'en' }), tEn);
    expect(v.rows[2]).toEqual({ label: 'Languages', value: 'English, Japanese' });
  });

  it('offers the prepare button only for downloadable / downloading', () => {
    const d = envView(input({ check: check({ model: 'downloadable' }) }), t);
    expect(d).toMatchObject({
      tone: 'action',
      prepareButton: 'AI を準備する（モデルをダウンロード）',
    });
    expect(d.prepareNote).toMatch(/ボタンを押すまでダウンロードは始まりません/);
    const g = envView(input({ check: check({ model: 'downloading' }) }), t);
    expect(g.prepareButton).toBe('ダウンロードの進み具合を表示');
  });

  it('shows progress, loading, failure and cancel states of the preparation', () => {
    const running = envView(
      input({
        check: check({ model: 'downloadable' }),
        prepare: { phase: 'running', progress: 0.42 },
      }),
      t,
    );
    expect(running).toMatchObject({
      status: 'ダウンロード中… 42%',
      progress: 0.42,
      showCancel: true,
      prepareButton: null,
    });
    const loading = envView(
      input({
        check: check({ model: 'downloadable' }),
        prepare: { phase: 'running', progress: 1 },
      }),
      t,
    );
    expect(loading.status).toMatch(/モデルを読み込み中/);
    expect(loading.progress).toBeNull();
    const failed = envView(
      input({
        check: check({ model: 'downloadable' }),
        prepare: { phase: 'failed', error: 'NetworkError' },
      }),
      t,
    );
    expect(failed).toMatchObject({
      status: '準備に失敗しました（NetworkError）',
      showCancel: false,
    });
    expect(failed.prepareButton).not.toBeNull();
    const cancelled = envView(
      input({ check: check({ model: 'downloadable' }), prepare: { phase: 'cancelled' } }),
      t,
    );
    expect(cancelled.status).toBe('中止しました');
  });

  it('explains why and lists requirements when unsupported', () => {
    const v = envView(
      input({
        check: check({
          model: 'no-api',
          chromeMajor: 140,
          browser: { brand: 'Google Chrome', version: '140', googleChrome: true, source: 'ua-ch' },
        }),
        languages: null,
      }),
      t,
    );
    expect(v.tone).toBe('ng');
    expect(v.headline).toBe('この環境では内蔵 AI を使えません');
    expect(v.reasons).toEqual([
      'Chrome 148 以降が必要です（このブラウザは 140）。',
      'このブラウザでは内蔵 AI（Prompt API）が使えません。',
    ]);
    expect(v.requirements?.title).toBe('必要な環境');
    expect(v.requirements?.items[0]).toMatch(/Chrome 148 以降/);
    expect(v.requirements?.items).toHaveLength(4);
    expect(v.sampleNotice).toMatch(/サンプル/);
    expect(v.rows.map((r) => r.label)).not.toContain('使える言語');
  });

  it('shows unknown browser and the error name', () => {
    const v = envView(
      input({
        check: check({
          model: 'error',
          browser: null,
          modelError: { name: 'TimeoutError', message: '' },
        }),
      }),
      t,
    );
    expect(v.rows[0]).toEqual({ label: 'ブラウザ', value: '不明' });
    expect(v.reasons).toEqual(['内蔵 AI の状態を確認できませんでした（TimeoutError）。']);
  });

  it('shows a plain browser name (no diagnostic notes) when only the UA string is known', () => {
    const v = envView(
      input({
        check: check({
          browser: {
            brand: 'Chrome / Chromium',
            version: '158.0.0.0',
            googleChrome: null,
            source: 'ua',
          },
        }),
      }),
      t,
    );
    expect(v.rows[0]).toEqual({ label: 'ブラウザ', value: 'Chrome / Chromium 158.0.0.0' });
  });

  it('gives the progress bar a fixed label (the percentage is read from its value)', () => {
    const v = envView(
      input({
        check: check({ model: 'downloadable' }),
        prepare: { phase: 'running', progress: 0.42 },
      }),
      t,
    );
    expect(v.progressLabel).toBe('モデルのダウンロード');
    expect(v.progressLabel).not.toMatch(/42/);
  });

  it('shows "checking" and "none" for the language row', () => {
    expect(envView(input({ languages: null }), t).rows[2]?.value).toBe('確認中…');
    expect(envView(input({ languages: [] }), t).rows[2]?.value).toBe('なし');
  });
});
