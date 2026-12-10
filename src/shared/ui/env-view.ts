// What the environment check panel shows (design.md §3.1 / §3.2), as plain data so it can be
// unit-tested without a DOM. env-panel.ts turns it into elements.
import { type EnvCheck, MIN_CHROME_MAJOR, unsupportedReasons } from '../ai/env';
import { displayName } from '../ai/languages';
import type { EnvMessageKey } from '../i18n/env-messages';
import type { Translate, UiLang } from '../i18n/index';

export type PreparePhase = 'idle' | 'running' | 'failed' | 'cancelled';

export interface PrepareState {
  phase: PreparePhase;
  /** download progress 0..1 while running */
  progress?: number;
  /** error name when failed */
  error?: string;
}

export interface EnvViewInput {
  check: EnvCheck | null;
  /** supported languages (cached or detected); null while unknown */
  languages: string[] | null;
  uiLang: UiLang;
  prepare: PrepareState;
}

export type Tone = 'checking' | 'ok' | 'action' | 'ng';

export interface EnvView {
  title: string;
  tone: Tone;
  headline: string;
  rows: { label: string; value: string }[];
  reasons: string[];
  requirements: { title: string; items: string[] } | null;
  sampleNotice: string | null;
  prepareButton: string | null;
  prepareNote: string | null;
  /** progress / result text of the preparation */
  status: string | null;
  /** 0..1 for a determinate bar, null for an indeterminate one; undefined: no bar */
  progress?: number | null;
  /** fixed accessible name of the bar (its value carries the percentage) */
  progressLabel: string;
  showCancel: boolean;
  cancelLabel: string;
}

type Common = Omit<EnvView, 'tone' | 'headline'>;

const empty = (t: Translate<EnvMessageKey>): Common => ({
  title: t('env.title'),
  cancelLabel: t('env.prepare.cancel'),
  progressLabel: t('env.prepare.progressLabel'),
  rows: [],
  reasons: [],
  requirements: null,
  sampleNotice: null,
  prepareButton: null,
  prepareNote: null,
  status: null,
  showCancel: false,
});

function prepareStatus(
  p: PrepareState,
  t: Translate<EnvMessageKey>,
): Pick<EnvView, 'status' | 'progress' | 'showCancel'> {
  switch (p.phase) {
    case 'running': {
      const loaded = p.progress ?? 0;
      // progress reaches 1 before create() returns (the model still has to load, ~11 s)
      if (loaded >= 1)
        return { status: t('env.prepare.loading'), progress: null, showCancel: true };
      return {
        status: t('env.prepare.progress', { percent: Math.floor(loaded * 100) }),
        progress: loaded,
        showCancel: true,
      };
    }
    case 'failed':
      return {
        status: t('env.prepare.failed', { error: p.error ?? '?' }),
        showCancel: false,
      };
    case 'cancelled':
      return { status: t('env.prepare.cancelled'), showCancel: false };
    default:
      return { status: null, showCancel: false };
  }
}

export function envView(input: EnvViewInput, t: Translate<EnvMessageKey>): EnvView {
  const { check } = input;
  const base = empty(t);
  if (!check) return { ...base, tone: 'checking', headline: t('env.checking') };

  const browser = check.browser ? `${check.browser.brand} ${check.browser.version}` : null;
  const rows = [
    { label: t('env.row.browser'), value: browser ?? t('env.unknown') },
    { label: t('env.row.model'), value: t(`env.model.${check.model}`) },
  ];
  const reasonKeys = unsupportedReasons(check);
  if (reasonKeys.length > 0) {
    const vars = {
      min: MIN_CHROME_MAJOR,
      version: check.browser?.version ?? '?',
      error: check.modelError?.name ?? '?',
    };
    return {
      ...base,
      tone: 'ng',
      headline: t('env.status.unsupported'),
      rows,
      reasons: reasonKeys.map((k) => t(k, vars)),
      requirements: {
        title: t('req.title'),
        items: [
          t('req.browser', { min: MIN_CHROME_MAJOR }),
          t('req.storage'),
          t('req.hardware'),
          t('req.network'),
        ],
      },
      sampleNotice: t('sample.notice'),
    };
  }

  const languages =
    input.languages === null
      ? t('env.languages.checking')
      : input.languages.length === 0
        ? t('env.languages.none')
        : input.languages
            .map((l) => displayName(l, input.uiLang))
            .join(input.uiLang === 'ja' ? '、' : ', ');
  rows.push({ label: t('env.row.languages'), value: languages });

  if (check.model === 'available') {
    return { ...base, tone: 'ok', headline: t('env.status.available'), rows };
  }
  // downloadable / downloading: download only when the user presses the button (design.md §2.2)
  const status = prepareStatus(input.prepare, t);
  const running = input.prepare.phase === 'running';
  return {
    ...base,
    tone: 'action',
    headline: t(
      check.model === 'downloading' ? 'env.status.downloading' : 'env.status.downloadable',
    ),
    rows,
    prepareButton: running
      ? null
      : t(check.model === 'downloading' ? 'env.prepare.resume' : 'env.prepare'),
    prepareNote: t('env.prepare.note'),
    ...status,
  };
}
