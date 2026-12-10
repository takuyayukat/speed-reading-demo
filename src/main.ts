// Top page: environment check (design.md §3.1 / §3.2), then the training screens
// (design-speed-reading.md §2). Paths are built from BASE_URL (§12.1).
import './shared/styles/base.css';
import './styles/app.css';
import { createTrainer, type TrainerState } from './app/trainer';
import { APP_MESSAGES, POLICY_URL, sourceUrl } from './i18n/messages';
import { ENV_MESSAGES } from './shared/i18n/env-messages';
import { createTranslate, resolveUiLang, type UiLang } from './shared/i18n/index';
import { h, replaceKeepingFocus } from './shared/ui/dom';
import { createEnvController, type EnvState } from './shared/ui/env-controller';
import { createEnvPanel } from './shared/ui/env-panel';
import { envView } from './shared/ui/env-view';
import { createFlowView, type FlowView } from './ui/flow-view';

const SOURCE_URL = sourceUrl(import.meta.env.VITE_SOURCE_URL);

const UI_LANG_KEY = 'sr:ui-lang';
const LANG_CACHE_KEY = 'sr:langs';

/** ?debug shows the tuning JSON on the result screen (P1-b real-device tuning). */
const DEBUG = new URLSearchParams(location.search).has('debug');

/** localStorage may be blocked (privacy settings); the app works without it. */
function safeStorage(): Storage | undefined {
  try {
    return globalThis.localStorage;
  } catch {
    return undefined;
  }
}

const storage = safeStorage();
let uiLang: UiLang = (() => {
  try {
    return resolveUiLang(storage?.getItem(UI_LANG_KEY));
  } catch {
    return 'ja';
  }
})();
let envState: EnvState = { check: null, languages: null, prepare: { phase: 'idle' } };

let flow: FlowView | null = null;
const trainer = createTrainer({
  store: storage,
  uiLang,
  onChange: (s: TrainerState) => flow?.update(s),
});

/** The training screens need the model downloaded and the languages known. */
const aiReady = (): boolean => envState.check?.model === 'available';

let languagesKey = '';
function syncLanguages(): void {
  const languages = aiReady() ? envState.languages : null;
  const key = JSON.stringify(languages);
  if (key === languagesKey) return;
  languagesKey = key;
  trainer.setLanguages(languages);
}

const controller = createEnvController({
  g: globalThis,
  store: storage,
  cacheKey: LANG_CACHE_KEY,
  onChange: (s) => {
    envState = s;
    renderPanel();
    syncLanguages();
    renderFlowHost();
  },
});

// Built once: state changes (e.g. every download progress event) only update the panel in place.
const panel = createEnvPanel({
  onPrepare: () => void controller.prepare(),
  onCancel: () => controller.cancel(),
});

/** Holds the training screens, or a note while the AI is not usable. */
const flowHost = h('div', { class: 'flow-host' });
let waitNote: HTMLElement | null = null;

function renderPanel(): void {
  panel.update(envView({ ...envState, uiLang }, createTranslate(ENV_MESSAGES[uiLang])));
}

/** Switches between the note and the screens only when readiness changes. */
function renderFlowHost(): void {
  const showFlow = aiReady() && flow !== null;
  const current = flowHost.firstElementChild;
  if (showFlow && flow && current !== flow.element) {
    flowHost.replaceChildren(flow.element);
    flow.update(trainer.state);
  } else if (!showFlow && waitNote && current !== waitNote) {
    flowHost.replaceChildren(waitNote);
  }
}

function setUiLang(next: UiLang): void {
  uiLang = next;
  try {
    storage?.setItem(UI_LANG_KEY, next);
  } catch {
    // not saved: the choice lasts for this page view only
  }
  trainer.setUiLang(next);
  renderPage();
}

/** The whole page; runs only at start and when the UI language changes. */
function renderPage(): void {
  const app = document.getElementById('app');
  if (!app) return;
  const t = createTranslate(APP_MESSAGES[uiLang]);
  document.documentElement.lang = uiLang;
  document.title = t('app.title');

  const switchLang = h('button', {
    type: 'button',
    class: 'lang-switch',
    'data-focus': 'lang-switch',
    lang: uiLang === 'ja' ? 'en' : 'ja',
    'aria-label': t('ui.switchLangLabel'),
    text: t('ui.switchLang'),
  });
  switchLang.addEventListener('click', () => setUiLang(uiLang === 'ja' ? 'en' : 'ja'));

  const footer = h(
    'footer',
    { class: 'muted' },
    h('p', { text: t('footer.aiNotice') }),
    h(
      'p',
      {},
      `${t('footer.policy')} `,
      h('a', { href: POLICY_URL, rel: 'noopener', target: '_blank', text: t('footer.policyLink') }),
    ),
    h(
      'p',
      {},
      t('footer.version', { version: __APP_VERSION__ }),
      ' · ',
      h('a', { href: SOURCE_URL, rel: 'noopener', target: '_blank', text: t('footer.source') }),
    ),
  );

  flow?.destroy();
  flow = createFlowView({ trainer, t, uiLang, debug: DEBUG });
  waitNote = h('p', { class: 'muted', text: t('app.waitEnv') });
  flowHost.replaceChildren();
  // filled before the page is swapped in, so focus can return to a button of the screen
  renderFlowHost();

  replaceKeepingFocus(
    app,
    h(
      'div',
      { class: 'page' },
      h('header', { class: 'app-header' }, h('h1', { text: t('app.title') }), switchLang),
      h('p', { text: t('app.lead') }),
      panel.element,
      flowHost,
      footer,
    ),
  );
  renderPanel();
}

// leaving the tab pauses reading (design-speed-reading.md §4.3)
document.addEventListener('visibilitychange', () => {
  if (document.hidden) trainer.pause();
});

renderPage();
void controller.start();
