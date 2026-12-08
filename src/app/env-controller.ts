// State and effects of the environment check screen (design.md §3.1). DOM-free so it can be
// unit-tested with the LanguageModel mock; main.ts renders the state.
import { raceSignal } from '../shared/ai/abort';
import { BASE_TEXT_OPTIONS, checkEnvironment, type EnvCheck } from '../shared/ai/env';
import {
  defaultCandidates,
  detectSupportedLanguages,
  getCachedLanguages,
  type KeyValueStore,
} from '../shared/ai/languages';
import { boundedAvailability, getLanguageModel } from '../shared/ai/lm';
import { prepareModel } from '../shared/ai/session';
import type { PrepareState } from '../shared/ui/env-view';
import { errorInfo } from '../shared/util';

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

export function createEnvController(deps: EnvControllerDeps): EnvController {
  const state: EnvState = {
    check: null,
    languages: null,
    prepare: { phase: 'idle' },
  };
  let running: AbortController | null = null;
  const emit = (): void => deps.onChange(state);

  async function refresh(): Promise<void> {
    state.check = await checkEnvironment({ g: deps.g });
    emit();
    const lm = getLanguageModel(deps.g);
    if (!lm || !usable(state.check)) return;
    state.languages = await detectSupportedLanguages(
      boundedAvailability(lm, new AbortController().signal),
      { candidates: defaultCandidates(deps.g), store: deps.store, key: deps.cacheKey },
    );
    emit();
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
      try {
        await raceSignal(
          prepareModel(
            lm,
            BASE_TEXT_OPTIONS,
            (progress) => {
              if (ac.signal.aborted) return;
              state.prepare = { phase: 'running', progress };
              emit();
            },
            ac.signal,
          ),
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
