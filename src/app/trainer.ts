// State and effects of the training screens (design-speed-reading.md §2):
// settings -> generating -> reading -> questions -> result -> again / next.
// DOM-free so the flow can be unit-tested with the LanguageModel mock and a fake frame clock;
// the screens (src/ui/screens) render TrainerState and call these actions.
import type { Passage, Question } from '../core/generate';
import {
  createExercise,
  type Exercise,
  type PipelineLimits,
  type PipelineStats,
  type StageEvent,
} from '../core/pipeline';
import { createPlayer, type FrameClock, type Player, type PlayerState } from '../core/player';
import { type ScoreResult, score } from '../core/score';
import { type DisplayUnit, toDisplayUnits } from '../core/segment';
import { clampSpeed, type SpeedUnit, speedUnitOf } from '../core/timing';
import type { KeyValueStore } from '../shared/ai/languages';
import type { LMStatic } from '../shared/ai/lm';
import { errorInfo } from '../shared/util';
import { clampUnitN, loadSettings, resolveLang, type Settings, saveSettings } from './settings';

export type ScreenName = 'settings' | 'generating' | 'reading' | 'questions' | 'result';
export type GenerationStep = 'passage' | 'questions' | 'verify';
export type QuestionsStatus = 'waiting' | 'ready' | 'insufficient' | 'error';

export type Notice = { kind: 'aborted' } | { kind: 'error'; error: string };

export interface TrainerState {
  screen: ScreenName;
  settings: Settings;
  /** supported text languages (from the environment check); null while unknown */
  languages: string[] | null;
  /** shown on the settings screen after a run was cancelled or failed */
  notice: Notice | null;
  generation: {
    step: GenerationStep;
    /** the passage while it streams in */
    partial: Passage | null;
    /** valid questions so far / questions wanted */
    valid: number;
    target: number;
    /** AI calls retried after a timeout or invalid output */
    retries: number;
    generateAllFirst: boolean;
  };
  /** language of the current exercise */
  lang: string;
  passage: Passage | null;
  reading: {
    state: PlayerState;
    index: number;
    total: number;
    unit: DisplayUnit | null;
    speed: number;
    speedUnit: SpeedUnit;
    /** reading time without pauses, set when the passage was read to the end */
    elapsedMs: number | null;
    /** centered display with a focus letter (space-separated language, one word at a time) */
    focusLetter: boolean;
  };
  questions: {
    status: QuestionsStatus;
    list: Question[];
    answers: (number | null)[];
    valid: number;
    target: number;
    error: string | null;
  };
  result: ScoreResult | null;
}

export interface DebugInfo {
  settings: Settings;
  /** pipeline statistics of the current question set (core/pipeline stats()) */
  stats: PipelineStats;
  /** questions requested from the model in this set (first round + refills) */
  requested: number;
  /** passed / requested */
  passRate: number | null;
  reading: {
    units: number;
    speed: number;
    speedUnit: SpeedUnit;
    elapsedMs: number | null;
    measuredSpeed: number | null;
  };
}

export interface TrainerDeps {
  /** default: the browser's LanguageModel (resolved by core/pipeline) */
  lm?: LMStatic;
  store?: KeyValueStore;
  clock?: FrameClock;
  uiLang: string;
  rng?: () => number;
  limits?: Partial<PipelineLimits>;
  onChange(state: TrainerState): void;
}

export interface Trainer {
  readonly state: TrainerState;
  setLanguages(languages: string[] | null): void;
  setUiLang(uiLang: string): void;
  /** changes and saves the settings (sr:settings) */
  updateSettings(patch: Partial<Settings>): void;
  /** creates an exercise with the current settings */
  start(): void;
  /** the cancel button while generating: abort everything, back to the settings */
  cancel(): void;
  play(): void;
  pause(): void;
  togglePause(): void;
  back(): void;
  adjustSpeed(direction: 1 | -1): void;
  answer(question: number, choice: number): void;
  submit(): void;
  /** "insufficient": a new question set for the same passage */
  regenerateQuestions(): void;
  /** a new passage with the same settings */
  newPassage(): void;
  /** the same passage and questions once more */
  readAgain(): void;
  /** leave the current exercise */
  toSettings(): void;
  /** ?debug: data for tuning on a real device; null before the first exercise */
  debugInfo(): DebugInfo | null;
}

const abortReason = (why: string) => new DOMException(why, 'AbortError');

export function createTrainer(deps: TrainerDeps): Trainer {
  let uiLang = deps.uiLang;
  const settings = loadSettings(deps.store);
  const lang0 = settings.lang ?? 'en';
  const state: TrainerState = {
    screen: 'settings',
    settings,
    languages: null,
    notice: null,
    generation: {
      step: 'passage',
      partial: null,
      valid: 0,
      target: 0,
      retries: 0,
      generateAllFirst: false,
    },
    lang: lang0,
    passage: null,
    reading: {
      state: 'idle',
      index: 0,
      total: 0,
      unit: null,
      speed: settings.speed[speedUnitOf(lang0)],
      speedUnit: speedUnitOf(lang0),
      elapsedMs: null,
      focusLetter: false,
    },
    questions: { status: 'waiting', list: [], answers: [], valid: 0, target: 0, error: null },
    result: null,
  };

  let run = 0;
  let ctrl: AbortController | null = null;
  let exercise: Exercise | null = null;
  let units: DisplayUnit[] = [];
  let player: Player | null = null;
  let questionsToken = 0;
  let requested = 0;

  const emit = (): void => deps.onChange(state);

  function persist(): void {
    saveSettings(deps.store, state.settings);
  }

  function resolveSettingsLang(): void {
    const lang = resolveLang(state.settings.lang, state.languages, uiLang);
    if (lang !== null) state.settings.lang = lang;
  }

  function stopPlayer(): void {
    player?.destroy();
    player = null;
  }

  function abortRun(why: string): void {
    run += 1;
    questionsToken += 1;
    ctrl?.abort(abortReason(why));
    ctrl = null;
    stopPlayer();
  }

  function newPlayer(): void {
    stopPlayer();
    const lang = state.lang;
    const unit = state.settings.speed[speedUnitOf(lang)];
    const p = createPlayer(units, { lang, speed: unit }, deps.clock);
    player = p;
    state.reading = {
      state: 'idle',
      index: 0,
      total: units.length,
      unit: null,
      speed: p.speed,
      speedUnit: speedUnitOf(lang),
      elapsedMs: null,
      focusLetter: state.reading.focusLetter,
    };
    p.on('unit', ({ unit: u, index }) => {
      state.reading.unit = u;
      state.reading.index = index;
      emit();
    });
    p.on('state', ({ state: s }) => {
      state.reading.state = s;
      state.reading.index = p.index;
      emit();
    });
    p.on('speed', ({ speed }) => {
      state.reading.speed = speed;
      state.settings.speed[speedUnitOf(lang)] = speed;
      persist();
      emit();
    });
    p.on('end', ({ elapsedMs }) => {
      state.reading.elapsedMs = elapsedMs;
      exercise?.readingDone();
      state.screen = 'questions';
      emit();
    });
  }

  function trackQuestions(
    promise: Promise<{ status: 'ready' | 'insufficient'; questions: Question[] }>,
  ): void {
    const token = ++questionsToken;
    const signal = ctrl?.signal;
    state.questions = {
      status: 'waiting',
      list: [],
      answers: [],
      valid: 0,
      target: state.questions.target,
      error: null,
    };
    promise.then(
      (set) => {
        if (token !== questionsToken) return;
        state.questions.status = set.status;
        state.questions.list = set.questions;
        state.questions.answers = set.questions.map(() => null);
        state.questions.valid = set.questions.length;
        emit();
      },
      (e: unknown) => {
        if (token !== questionsToken || signal?.aborted) return;
        state.questions.status = 'error';
        state.questions.error = errorInfo(e).name;
        emit();
      },
    );
  }

  function onStage(myRun: number, event: StageEvent): void {
    if (myRun !== run) return;
    const g = state.generation;
    switch (event.stage) {
      case 'passage':
        g.step = 'passage';
        break;
      case 'passage-partial':
        g.partial = event.partial;
        break;
      case 'questions':
        g.step = 'questions';
        requested += event.needed;
        break;
      case 'verify':
        g.step = 'verify';
        break;
      case 'questions-progress':
        g.valid = event.valid;
        g.target = event.target;
        state.questions.valid = event.valid;
        state.questions.target = event.target;
        break;
      case 'retry':
        g.retries += 1;
        break;
      default:
        return;
    }
    emit();
  }

  function start(): void {
    resolveSettingsLang();
    const lang = state.settings.lang;
    if (lang === null || !state.languages?.includes(lang)) return;
    abortRun('replaced by a new exercise');
    const myRun = run;
    const ac = new AbortController();
    ctrl = ac;
    requested = 0;
    const s = state.settings;
    state.screen = 'generating';
    state.notice = null;
    state.lang = lang;
    state.passage = null;
    state.result = null;
    units = [];
    state.generation = {
      step: 'passage',
      partial: null,
      valid: 0,
      target: 0,
      retries: 0,
      generateAllFirst: s.generateAllFirst,
    };
    state.reading.focusLetter =
      s.unit.kind === 'words' && s.unit.n === 1 && speedUnitOf(lang) === 'wpm';
    state.reading.speedUnit = speedUnitOf(lang);
    state.reading.speed = clampSpeed(s.speed[speedUnitOf(lang)], lang);
    const ex = createExercise(
      {
        lang,
        category: s.category,
        length: s.length,
        difficulty: s.difficulty,
        mode: s.generateAllFirst ? 'generate-all-first' : 'read-while-generating',
      },
      {
        lm: deps.lm,
        rng: deps.rng,
        limits: deps.limits,
        signal: ac.signal,
        onStage: (e) => onStage(myRun, e),
      },
    );
    exercise = ex;
    trackQuestions(ex.questions);
    ex.passage.then(
      (passage) => {
        if (myRun !== run) return;
        state.passage = passage;
        units = toDisplayUnits(passage.paragraphs, lang, {
          kind: s.unit.kind,
          n: clampUnitN(s.unit.kind, s.unit.n),
        });
        newPlayer();
        state.screen = 'reading';
        emit();
      },
      (e: unknown) => {
        if (myRun !== run) return;
        abortRun('the passage failed');
        state.screen = 'settings';
        state.notice = { kind: 'error', error: errorInfo(e).name };
        emit();
      },
    );
    emit();
  }

  return {
    state,
    setLanguages(languages) {
      state.languages = languages;
      resolveSettingsLang();
      emit();
    },
    setUiLang(next) {
      uiLang = next;
      resolveSettingsLang();
      emit();
    },
    updateSettings(patch) {
      const next = { ...state.settings, ...patch };
      if (patch.lang !== undefined && !state.languages?.includes(patch.lang ?? '')) {
        next.lang = state.settings.lang;
      }
      next.unit = { kind: next.unit.kind, n: clampUnitN(next.unit.kind, next.unit.n) };
      next.speed = {
        wpm: clampSpeed(next.speed.wpm, 'en'),
        cpm: clampSpeed(next.speed.cpm, 'ja'),
      };
      state.settings = next;
      resolveSettingsLang();
      persist();
      emit();
    },
    start,
    cancel() {
      if (state.screen !== 'generating') return;
      abortRun('cancelled by user');
      state.screen = 'settings';
      state.notice = { kind: 'aborted' };
      emit();
    },
    play() {
      if (state.screen === 'reading') player?.play();
    },
    pause() {
      player?.pause();
    },
    togglePause() {
      if (state.screen === 'reading') player?.toggle();
    },
    back() {
      if (state.screen === 'reading') player?.back();
    },
    adjustSpeed(direction) {
      if (state.screen === 'reading') player?.adjustSpeed(direction);
    },
    answer(question, choice) {
      if (state.questions.status !== 'ready') return;
      if (question < 0 || question >= state.questions.list.length) return;
      state.questions.answers[question] = choice;
      emit();
    },
    submit() {
      if (state.screen !== 'questions' || state.questions.status !== 'ready') return;
      state.result = score({
        lang: state.lang,
        units,
        elapsedMs: state.reading.elapsedMs ?? 0,
        answers: state.questions.answers,
        answerKey: state.questions.list.map((q) => q.answerIndex),
      });
      state.screen = 'result';
      emit();
    },
    regenerateQuestions() {
      if (!exercise || state.screen !== 'questions') return;
      if (state.questions.status !== 'insufficient' && state.questions.status !== 'error') return;
      requested = 0;
      trackQuestions(exercise.regenerateQuestions());
      emit();
    },
    newPassage() {
      start();
    },
    readAgain() {
      if (!state.passage) return;
      newPlayer();
      state.questions.answers = state.questions.list.map(() => null);
      state.result = null;
      state.screen = 'reading';
      emit();
    },
    toSettings() {
      abortRun('left the exercise');
      state.screen = 'settings';
      state.notice = null;
      emit();
    },
    debugInfo() {
      if (!exercise) return null;
      const stats = exercise.stats();
      const r = state.reading;
      return {
        settings: structuredClone(state.settings),
        stats,
        requested,
        passRate: requested > 0 ? Math.round((stats.passed / requested) * 1000) / 1000 : null,
        reading: {
          units: units.length,
          speed: r.speed,
          speedUnit: r.speedUnit,
          elapsedMs: r.elapsedMs === null ? null : Math.round(r.elapsedMs),
          measuredSpeed: state.result?.measuredSpeed ?? null,
        },
      };
    },
  };
}
