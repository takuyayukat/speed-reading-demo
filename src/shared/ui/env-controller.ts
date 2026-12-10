// State and effects of the environment check screen (design.md §3.1). DOM-free so it can be
// unit-tested with the LanguageModel mock; the page renders the state (env-panel.ts).
// Shared by both demos: demo-specific checks are passed as options (e.g. audio input, P2).
import { BASE_TEXT_OPTIONS, type CheckOptions, checkEnvironment, type EnvCheck } from '../ai/env';
import {
  defaultCandidates,
  detectSupportedLanguages,
  getCachedLanguages,
  type KeyValueStore,
} from '../ai/languages';
import { boundedAvailability, getLanguageModel } from '../ai/lm';
import { prepareModel } from '../ai/session';
import { errorInfo } from '../util';
import type { PrepareState } from './env-view';

export interface EnvState {
  check: EnvCheck | null;
  languages: string[] | null;
  prepare: PrepareState;
}

export interface EnvControllerDeps {
  g: object;
  store?: KeyValueStore;
  /** localStorage key with the app prefix (design.md §8), e.g. "sr:langs" */
  cacheKey: string;
  /**
   * Demo-specific environment check (e.g. `audioInput: true` or the real `textOptions` for
   * language learning). `g` comes from above.
   */
  checkOptions?: Omit<CheckOptions, 'g'>;
  /** options of the explicit download; default: checkOptions.textOptions or BASE_TEXT_OPTIONS */
  prepareOptions?: LanguageModelCreateCoreOptions;
  onChange(state: EnvState): void;
}

export interface EnvController {
  /** Checks the environment and the languages. Never starts a download. */
  start(): Promise<void>;
  /** Explicit user action: download / load the model (design.md §2.2). */
  prepare(): Promise<void>;
  cancel(): void;
}

const usable = (c: EnvCheck | null): boolean =>
  c !== null &&
  (c.model === 'available' || c.model === 'downloadable' || c.model === 'downloading');

/** Progress is shown in whole percent; events that do not change it are not emitted. */
const percent = (loaded: number): number => Math.floor(Math.min(1, Math.max(0, loaded)) * 100);

export function createEnvController(deps: EnvControllerDeps): EnvController {
  const state: EnvState = {
    check: null,
    languages: null,
    prepare: { phase: 'idle' },
  };
  let running: AbortController | null = null;
  /** the latest refresh; an older one that finishes later is dropped */
  let refreshing: AbortController | null = null;
  const emit = (): void => deps.onChange(state);

  async function refresh(): Promise<void> {
    refreshing?.abort(new DOMException('superseded by a newer check', 'AbortError'));
    const ac = new AbortController();
    refreshing = ac;
    const check = await checkEnvironment({ ...deps.checkOptions, g: deps.g });
    if (ac.signal.aborted) return;
    state.check = check;
    emit();
    const lm = getLanguageModel(deps.g);
    if (!lm || !usable(check)) return;
    try {
      const languages = await detectSupportedLanguages(boundedAvailability(lm, ac.signal), {
        candidates: defaultCandidates(deps.g),
        store: deps.store,
        key: deps.cacheKey,
        signal: ac.signal,
      });
      if (ac.signal.aborted) return;
      state.languages = languages;
      emit();
    } catch (e) {
      // superseded: the newer refresh reports the languages
      if (!ac.signal.aborted) throw e;
    }
  }

  return {
    async start() {
      state.languages = getCachedLanguages(deps.store, deps.cacheKey);
      emit();
      await refresh();
    },

    async prepare() {
      const lm = getLanguageModel(deps.g);
      if (!lm || running) return;
      const ac = new AbortController();
      running = ac;
      state.prepare = { phase: 'running', progress: 0 };
      emit();
      const options = deps.prepareOptions ?? deps.checkOptions?.textOptions ?? BASE_TEXT_OPTIONS;
      try {
        await prepareModel(
          lm,
          options,
          (progress) => {
            if (ac.signal.aborted) return;
            if (percent(progress) === percent(state.prepare.progress ?? 0)) return;
            state.prepare = { phase: 'running', progress };
            emit();
          },
          ac.signal,
        );
        state.prepare = { phase: 'idle' };
        await refresh();
      } catch (e) {
        state.prepare = ac.signal.aborted
          ? { phase: 'cancelled' }
          : { phase: 'failed', error: errorInfo(e).name };
        emit();
      } finally {
        running = null;
      }
    },

    cancel() {
      running?.abort(new DOMException('cancelled by user', 'AbortError'));
    },
  };
}
