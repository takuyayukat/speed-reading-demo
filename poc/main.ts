import './style.css';
import {
  AUDIO_INPUT_OPTIONS,
  errorInfo,
  getLanguageModel,
  prepareModel,
  textLanguageOptions,
} from './lib/ai';
import { collectEnvironment } from './lib/env';
import { buildReport, type PocId, type PocResult, summarizeReport, toJson } from './lib/report';
import { getRecognitionCtor, loadVoices } from './lib/speech';
import { ESTIMATES, orderForRunAll, POCS } from './pocs';
import type { PocContext, PocDefinition } from './pocs/types';
import { downloadText, h, jsonBox } from './ui';

const APP_VERSION = __APP_VERSION__;
const SOURCE_URL = 'https://github.com/takuyayukat/speed-reading-demo';
const POLICY_URL = 'https://policies.google.com/terms/generative-ai/use-policy';

const state = {
  environment: null as unknown,
  modelAvailability: null as unknown,
  results: {} as Partial<Record<PocId, PocResult>>,
  running: false,
  controller: null as AbortController | null,
  shared: { passages: [] as { lang: string; text: string }[] },
};

const app = document.getElementById('app');
if (!app) throw new Error('#app not found');

// ---------- user prompt (instructions that wait for a click) ----------
const promptMessage = h('p', { class: 'prompt-message' });
const promptStart = h('button', { type: 'button', class: 'primary', text: '開始' });
const promptSkip = h('button', { type: 'button', text: 'スキップ' });
const promptPanel = h(
  'section',
  { class: 'prompt', hidden: true, 'aria-live': 'assertive' },
  h('h2', { text: '操作してください' }),
  promptMessage,
  h('div', { class: 'row' }, promptStart, promptSkip),
);
let resolvePrompt: ((v: boolean) => void) | null = null;

function waitForUser(message: string, startLabel = '開始'): Promise<boolean> {
  promptMessage.textContent = message;
  promptStart.textContent = startLabel;
  promptPanel.hidden = false;
  promptPanel.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
  promptStart.focus();
  return new Promise((resolve) => {
    resolvePrompt = resolve;
  });
}
function closePrompt(value: boolean): void {
  promptPanel.hidden = true;
  const r = resolvePrompt;
  resolvePrompt = null;
  r?.(value);
}
promptStart.addEventListener('click', () => closePrompt(true));
promptSkip.addEventListener('click', () => closePrompt(false));

// ---------- self-declaration (flags cannot be detected by the page) ----------
const noFlagsCheckbox = h('input', { type: 'checkbox', id: 'decl-no-flags' });
noFlagsCheckbox.addEventListener('change', () => refreshReport());

// ---------- combined report ----------
const reportBox = jsonBox('全結果の JSON');
const summaryBox = jsonBox('貼り付け用の要約 JSON');
function currentReport() {
  return buildReport({
    appVersion: APP_VERSION,
    generatedAt: new Date(),
    environment: state.environment,
    results: state.results,
    modelAvailability: state.modelAvailability,
    declarations: { noChromeFlagsChanged: noFlagsCheckbox.checked },
  });
}
function refreshReport(): string {
  const report = currentReport();
  const json = toJson(report);
  reportBox.set(json);
  summaryBox.set(toJson(summarizeReport(report)));
  return json;
}

// ---------- model preparation (the only place that may start a download) ----------
const modelStatus = h('p', { class: 'status', text: '確認中…' });
const progress = h('progress', { max: '1', value: '0', hidden: true });
const progressText = h('span', { class: 'progress-text' });
const prepareText = h('button', {
  type: 'button',
  class: 'primary',
  text: 'AI を準備する（テキスト。未ダウンロードなら数 GB をダウンロード）',
});
const prepareAudio = h('button', {
  type: 'button',
  text: '音声入力も準備する（任意。追加のダウンロードあり）',
});
const TEXT_OPTIONS = textLanguageOptions(['en', 'ja'], ['en', 'ja']);

async function refreshModelStatus(): Promise<void> {
  const lm = getLanguageModel();
  if (!lm) {
    state.modelAvailability = { api: false, checkedAt: new Date().toISOString() };
    modelStatus.textContent =
      '✗ LanguageModel（Prompt API）がこのページでは使えません。デスクトップ版 Chrome 148 以降が必要です。';
    prepareText.disabled = true;
    prepareAudio.disabled = true;
    refreshReport();
    return;
  }
  const check = async (o: LanguageModelCreateCoreOptions): Promise<string> => {
    try {
      return await lm.availability(o);
    } catch (e) {
      return `error: ${errorInfo(e).name}`;
    }
  };
  const [text, audio] = await Promise.all([check(TEXT_OPTIONS), check(AUDIO_INPUT_OPTIONS)]);
  state.modelAvailability = { text, audio, checkedAt: new Date().toISOString() };
  modelStatus.textContent = `テキスト（en/ja）: ${text} ／ 音声入力: ${audio}（available = 使える、downloadable / downloading = 準備ボタンが必要、unavailable = この端末では不可）`;
  refreshReport();
}

async function prepare(options: LanguageModelCreateCoreOptions, label: string): Promise<void> {
  const lm = getLanguageModel();
  if (!lm || state.running) return;
  setRunning(true);
  progress.hidden = false;
  progress.value = 0;
  progressText.textContent = `${label}: 開始…`;
  const controller = new AbortController();
  state.controller = controller;
  try {
    const r = await prepareModel(
      lm,
      options,
      (loaded) => {
        progress.value = loaded;
        progressText.textContent =
          loaded >= 1
            ? `${label}: ダウンロード完了。モデルを読み込み中…（数十秒〜数分かかることがあります）`
            : `${label}: ${Math.round(loaded * 100)}%`;
      },
      controller.signal,
    );
    progressText.textContent = `${label}: 完了（${r.availabilityBefore} → ${r.availabilityAfter}）`;
  } catch (e) {
    const err = errorInfo(e);
    progressText.textContent = `${label}: 失敗 ${err.name}: ${err.message}`;
  } finally {
    setRunning(false);
    await refreshModelStatus();
  }
}
prepareText.addEventListener('click', () => void prepare(TEXT_OPTIONS, 'テキスト'));
prepareAudio.addEventListener('click', () => void prepare(AUDIO_INPUT_OPTIONS, '音声入力'));

// ---------- PoC cards ----------
interface Card {
  def: PocDefinition;
  runButton: HTMLButtonElement;
  include: HTMLInputElement;
  status: HTMLElement;
  log: HTMLElement;
  inputs: Map<string, HTMLInputElement>;
  json: ReturnType<typeof jsonBox>;
}
const cards: Card[] = [];
const rsvp = h('div', { class: 'rsvp', 'aria-hidden': 'true', text: '—' });
const RSVP_WORDS = ['速読', 'reading', 'の', 'テスト', 'frame', '表示', 'speed', '中です'];

function buildCard(def: PocDefinition): HTMLElement {
  const runButton = h('button', {
    type: 'button',
    class: 'primary',
    text: `${def.title.split(' ')[0]} を実行`,
  });
  const include = h('input', { type: 'checkbox', checked: true, name: `${def.id}-include` });
  const status = h('span', { class: 'badge', text: '未実行' });
  const log = h('p', { class: 'log', role: 'status' });
  const inputs = new Map<string, HTMLInputElement>();
  const optionRows = (def.options ?? []).map((o) => {
    const input = h('input', { type: 'text', value: o.defaultValue, name: `${def.id}-${o.key}` });
    inputs.set(o.key, input);
    return h('label', { class: 'option' }, h('span', { text: o.label }), input);
  });
  const json = jsonBox(`${def.title} の結果 JSON`);
  const card: Card = { def, runButton, include, status, log, inputs, json };
  cards.push(card);
  runButton.addEventListener('click', () => void runSingle(card));
  return h(
    'section',
    { class: 'card', id: def.id },
    h(
      'h3',
      {},
      def.title,
      ' ',
      status,
      def.interactive ? h('span', { class: 'badge warn', text: '操作が必要' }) : null,
    ),
    h('p', { text: def.summary }),
    h('p', { class: 'muted', text: `目安: ${ESTIMATES[def.id]}` }),
    def.instructions?.length
      ? h('ul', { class: 'instructions' }, ...def.instructions.map((t) => h('li', { text: t })))
      : null,
    ...optionRows,
    def.id === 'poc2' ? rsvp : null,
    h('div', { class: 'row' }, runButton, h('label', {}, include, ' 「まとめて実行」に含める')),
    log,
    json.root,
  );
}

function setRunning(running: boolean): void {
  state.running = running;
  for (const c of cards) c.runButton.disabled = running;
  runAll.disabled = running;
  prepareText.disabled = running || !getLanguageModel();
  prepareAudio.disabled = running || !getLanguageModel();
  abortButton.disabled = !running;
}

async function voiceLanguages(): Promise<string[]> {
  const synth = globalThis.speechSynthesis as SpeechSynthesis | undefined;
  if (!synth) return [];
  return [...new Set((await loadVoices(synth)).map((v) => v.lang.replace('_', '-')))];
}

async function execute(card: Card, controller: AbortController): Promise<void> {
  const startedAt = new Date();
  const t0 = performance.now();
  card.status.textContent = '実行中…';
  card.log.textContent = '';
  const options: Record<string, string> = {};
  for (const [k, input] of card.inputs) options[k] = input.value;
  let wordIndex = 0;
  let lastSwap = 0;
  let partial: Record<string, unknown> | undefined;
  const ctx: PocContext = {
    log: (m) => {
      card.log.textContent = m;
    },
    partial: (data) => {
      partial = data;
      card.json.set(toJson({ status: 'running', partial: data }));
    },
    waitForUser,
    signal: controller.signal,
    now: () => performance.now(),
    lm: getLanguageModel(),
    recognition: getRecognitionCtor() ?? undefined,
    voiceLanguages,
    options,
    shared: state.shared,
    onFrame: (t) => {
      if (t - lastSwap < 150) return;
      lastSwap = t;
      wordIndex = (wordIndex + 1) % RSVP_WORDS.length;
      rsvp.textContent = RSVP_WORDS[wordIndex] ?? '';
    },
  };
  let result: PocResult;
  try {
    const data = await card.def.run(ctx);
    const skipped = typeof data.skipped === 'string';
    result = {
      status: skipped ? 'skipped' : 'ok',
      startedAt: startedAt.toISOString(),
      durationMs: Math.round(performance.now() - t0),
      data,
    };
  } catch (e) {
    const err = errorInfo(e);
    result = {
      status: err.name === 'AbortError' ? 'aborted' : 'error',
      startedAt: startedAt.toISOString(),
      durationMs: Math.round(performance.now() - t0),
      // keep whatever the PoC collected before it stopped
      ...(partial ? { data: partial } : {}),
      error: err,
    };
  }
  state.results[card.def.id] = result;
  card.status.textContent = result.status;
  card.log.textContent = result.error ? `${result.error.name}: ${result.error.message}` : '完了';
  card.json.set(toJson(result));
  await refreshModelStatus();
}

async function runSingle(card: Card): Promise<void> {
  if (state.running) return;
  const controller = new AbortController();
  state.controller = controller;
  setRunning(true);
  try {
    await execute(card, controller);
  } finally {
    setRunning(false);
  }
}

const runAll = h('button', { type: 'button', class: 'primary', text: '選んだ PoC をまとめて実行' });
const abortButton = h('button', { type: 'button', text: '中断', disabled: true });
runAll.addEventListener('click', async () => {
  if (state.running) return;
  const selected = new Set(cards.filter((c) => c.include.checked).map((c) => c.def.id));
  const order = orderForRunAll(selected);
  const controller = new AbortController();
  state.controller = controller;
  setRunning(true);
  try {
    for (const id of order) {
      if (controller.signal.aborted) break;
      const card = cards.find((c) => c.def.id === id);
      if (card) await execute(card, controller);
    }
  } finally {
    setRunning(false);
  }
});
abortButton.addEventListener('click', () => {
  state.controller?.abort();
  closePrompt(false);
});

const downloadButton = h('button', {
  type: 'button',
  class: 'primary',
  text: '全結果の JSON をファイルに保存（推奨）',
});
downloadButton.addEventListener('click', () => {
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  downloadText(`chrome-ai-poc-${stamp}.json`, refreshReport());
});

// ---------- page ----------
app.append(
  h(
    'header',
    {},
    h('h1', { text: 'Chrome 内蔵 AI PoC' }),
    h('p', {
      class: 'muted',
      text: `speed-reading-demo / language-learning-demo の事前検証ページ v${APP_VERSION}`,
    }),
  ),
  h(
    'section',
    { class: 'card' },
    h('h2', { text: '使い方' }),
    h(
      'ol',
      {},
      h('li', {
        text: 'デスクトップ版 Chrome（148 以降）で、chrome://flags を変更していない通常のプロファイルで開きます。',
      }),
      h('li', {
        text: '「AI を準備する」を押してモデルを準備します（未ダウンロードの場合のみ数 GB をダウンロード。従量課金でない回線で）。このボタンを押さない限りダウンロードは始まりません。',
      }),
      h('li', {
        text: '「選んだ PoC をまとめて実行」または各 PoC のボタンを押します。マイクや音が必要な PoC（3・5・6・7）を先に実行し、その後に時間のかかる PoC-2 を実行します。指示は画面上部に出ます（スキップ可）。',
      }),
      h('li', {
        text: '一番下の「全結果の JSON をファイルに保存」でファイルにして渡してください。チャットに貼る場合は、長い文章を省いた「貼り付け用の要約」を使えます。',
      }),
    ),
    h(
      'p',
      {},
      h(
        'label',
        {},
        noFlagsCheckbox,
        ' chrome://flags を変更していない（結果の JSON に記録します）',
      ),
    ),
    h('p', {
      class: 'muted',
      text: '結果はこの画面の中だけで扱い、どこにも送信しません（音声認識がクラウドで行われる場合を除く）。貼る・渡す前に、JSON に含まれる端末の情報（OS のバージョン、GPU、ブラウザの言語など）を確認してください。マイクのデバイス名は既定で伏せています。',
    }),
  ),
  promptPanel,
  h(
    'section',
    { class: 'card' },
    h('h2', { text: 'AI モデルの準備' }),
    modelStatus,
    h('div', { class: 'row' }, prepareText, prepareAudio),
    h('div', { class: 'row' }, progress, progressText),
  ),
  h('section', { class: 'card sticky-actions' }, h('div', { class: 'row' }, runAll, abortButton)),
  ...POCS.map(buildCard),
  h(
    'section',
    { class: 'card', id: 'report' },
    h('h2', { text: '全結果の JSON（環境情報を含む）' }),
    h('div', { class: 'row' }, downloadButton),
    reportBox.root,
    h('h3', { text: '貼り付け用の要約（長い文章・一覧を省略）' }),
    summaryBox.root,
  ),
  h(
    'footer',
    {},
    h('p', { text: `v${APP_VERSION} ／ AI の出力は誤りを含むことがあります。` }),
    h(
      'p',
      {},
      'Google の ',
      h('a', {
        href: POLICY_URL,
        target: '_blank',
        rel: 'noopener',
        text: '生成 AI の使用禁止に関するポリシー',
      }),
      ' に反する使い方をしないでください。 ／ ',
      h('a', { href: SOURCE_URL, target: '_blank', rel: 'noopener', text: 'ソースコード' }),
    ),
  ),
);

refreshReport();
void refreshModelStatus();
void collectEnvironment(APP_VERSION)
  .then((env) => {
    state.environment = env;
  })
  .catch((e) => {
    state.environment = { error: errorInfo(e) };
  })
  .finally(refreshReport);
