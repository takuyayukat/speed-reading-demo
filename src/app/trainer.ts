// State and effects of the training screens (design-speed-reading.md §2):
// settings -> generating -> reading -> questions -> result -> again / next.
// DOM-free so the flow can be unit-tested with the LanguageModel mock and a fake frame clock;
// the screens (src/ui/screens) render TrainerState and call these actions.
import {
  type LengthKey,
  type Passage,
  passageText,
  type Question,
  targetLength,
} from '../core/generate';
import {
  createExercise,
  DEFAULT_QUESTION_COUNT,
  type Exercise,
  type PipelineLimits,
  type PipelineStats,
  type StageEvent,
} from '../core/pipeline';
import {
  createPlayer,
  type FrameClock,
  type Player,
  type PlayerState,
  SPEED_STEP,
} from '../core/player';
import { type ScoreResult, score } from '../core/score';
import {
  type DisplayUnit,
  toDisplayUnits,
  toLineUnits,
  type UnitSpec,
  validLineStarts,
} from '../core/segment';
import { clampSpeed, type SpeedUnit, speedUnitOf } from '../core/timing';
import type { KeyValueStore } from '../shared/ai/languages';
import type { LMStatic } from '../shared/ai/lm';
import { countUnits } from '../shared/text/segment';
import { errorInfo } from '../shared/util';
import {
  clampUnitN,
  loadSettings,
  normalizeSettings,
  type Placement,
  resolveLang,
  type Settings,
  type Surround,
  saveSettings,
} from './settings';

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
    /**
     * The passage while it streams in. Not shown to the reader (they would read it before speed
     * reading, review S3); only the ?debug screen shows it.
     */
    partial: Passage | null;
    /** length of the passage so far against the target (what the generating screen shows) */
    progress: GenerationProgress | null;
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
    /** placement and surroundings of the current exercise (§4.3) */
    placement: Placement;
    surround: Surround;
    /**
     * What the in-place placement lays out, one span each: the display units, or for "1 line"
     * the words (the lines come from that layout, see setLines).
     */
    layout: DisplayUnit[];
    /** "1 line" units: playing needs setLines first */
    lineUnits: boolean;
    /** spans [start, end) of `layout` that make the current unit; null before playing */
    range: [number, number] | null;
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
  /** the result is of a second (or later) reading of the same passage and questions */
  reread: boolean;
}

export interface GenerationProgress {
  /** words or characters so far */
  count: number;
  /** target length (core/generate targetLength) */
  target: number;
  unit: 'words' | 'chars';
  paragraphs: number;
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
    /** units passed over by frame drops (never painted) */
    skippedUnits: number;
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
  /**
   * "1 line" units: the index in reading.layout of the first word of each rendered line (from
   * the in-place layout; again after a resize). While reading, the line that holds the first
   * word of the current one is shown next.
   */
  setLines(starts: readonly number[]): void;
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

function freshGeneration(generateAllFirst: boolean): TrainerState['generation'] {
  return {
    step: 'passage',
    partial: null,
    progress: null,
    valid: 0,
    target: DEFAULT_QUESTION_COUNT,
    retries: 0,
    generateAllFirst,
  };
}

function freshQuestions(): TrainerState['questions'] {
  return {
    status: 'waiting',
    list: [],
    answers: [],
    valid: 0,
    target: DEFAULT_QUESTION_COUNT,
    error: null,
  };
}

/** Length of the streamed passage so far against the target (review S3: no text on screen). */
export function progressOf(partial: Passage, lang: string, length: LengthKey): GenerationProgress {
  const target = targetLength(lang, length);
  const now = countUnits(passageText(partial), lang);
  return {
    count: now.count,
    target: target.count,
    unit: target.unit,
    paragraphs: partial.paragraphs.filter((p) => p.trim().length > 0).length,
  };
}

export function createTrainer(deps: TrainerDeps): Trainer {
  let uiLang = deps.uiLang;
  const settings = loadSettings(deps.store);
  const lang0 = settings.lang ?? 'en';
  const state: TrainerState = {
    screen: 'settings',
    settings,
    languages: null,
    notice: null,
    generation: freshGeneration(false),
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
      placement: settings.placement,
      surround: settings.surround,
      layout: [],
      lineUnits: false,
      range: null,
    },
    questions: freshQuestions(),
    result: null,
    reread: false,
  };

  let run = 0;
  /** length setting of the current run (the settings may change meanwhile) */
  let runLength: LengthKey = settings.length;
  let ctrl: AbortController | null = null;
  let exercise: Exercise | null = null;
  let units: DisplayUnit[] = [];
  /** "1 line": first layout index of each line; null until the layout was measured */
  let lineStarts: number[] | null = null;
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

  /** the passage was read to the end (with this player) */
  const readYet = (): boolean => state.reading.elapsedMs !== null;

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

  /** layout spans of unit i */
  function rangeOf(i: number): [number, number] {
    if (!lineStarts) return [i, i + 1];
    return [lineStarts[i] ?? 0, lineStarts[i + 1] ?? state.reading.layout.length];
  }

  function newPlayer(): void {
    stopPlayer();
    const lang = state.lang;
    const speed = clampSpeed(state.settings.speed[speedUnitOf(lang)], lang);
    const r = state.reading;
    state.reading = {
      ...r,
      state: 'idle',
      index: 0,
      total: units.length,
      unit: null,
      speed,
      speedUnit: speedUnitOf(lang),
      elapsedMs: null,
      range: null,
    };
    // "1 line" waits for the layout (setLines)
    if (r.lineUnits && lineStarts === null) return;
    const p = createPlayer(units, { lang, speed }, deps.clock);
    player = p;
    p.on('unit', ({ unit: u, index }) => {
      state.reading.unit = u;
      state.reading.index = index;
      state.reading.range = rangeOf(index);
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
    state.questions = freshQuestions();
    promise.then(
      (set) => {
        if (token !== questionsToken) return;
        state.questions.status = set.status;
        state.questions.list = set.questions;
        state.questions.answers = set.questions.map(() => null);
        state.questions.valid = set.questions.length;
        // "generate everything first": recreated before reading -> now the reading can start
        if (set.status === 'ready' && state.screen === 'questions' && !readYet()) {
          state.screen = 'reading';
        }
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
        g.progress = progressOf(event.partial, state.lang, runLength);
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
        // the rejected passage is replaced by a new one from the start
        if (event.step === 'passage') {
          g.partial = null;
          g.progress = null;
        }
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
    state.reread = false;
    units = [];
    lineStarts = null;
    runLength = s.length;
    state.generation = freshGeneration(s.generateAllFirst);
    const center = s.placement === 'center';
    state.reading.placement = s.placement;
    state.reading.surround = s.surround;
    state.reading.lineUnits = !center && s.unit.kind === 'line';
    state.reading.layout = [];
    state.reading.range = null;
    state.reading.focusLetter =
      center && s.unit.kind === 'words' && s.unit.n === 1 && speedUnitOf(lang) === 'wpm';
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
        // "1 line": the words are laid out; the lines come from the layout (setLines)
        const spec: UnitSpec =
          state.reading.lineUnits || s.unit.kind === 'line'
            ? { kind: 'words', n: 1 }
            : { kind: s.unit.kind, n: clampUnitN(s.unit.kind, s.unit.n) };
        state.reading.layout = toDisplayUnits(passage.paragraphs, lang, spec);
        units = state.reading.lineUnits ? [] : state.reading.layout;
        newPlayer();
        // "generate everything first" already knows the questions failed: ask before reading
        // (review S4); reading starts once recreated questions are ready (trackQuestions)
        const failed =
          state.questions.status === 'insufficient' || state.questions.status === 'error';
        state.screen = s.generateAllFirst && failed ? 'questions' : 'reading';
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
      next.speed = {
        wpm: clampSpeed(next.speed.wpm, 'en'),
        cpm: clampSpeed(next.speed.cpm, 'ja'),
      };
      state.settings = normalizeSettings(next);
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
    setLines(starts) {
      const r = state.reading;
      if (!r.lineUnits || state.screen !== 'reading' || r.state === 'finished') return;
      const next = validLineStarts(starts, r.layout.length);
      if (lineStarts && next.join() === lineStarts.join()) return;
      // the line that holds the first word of the current line
      const first = r.range?.[0] ?? 0;
      const at = Math.max(
        0,
        next.findLastIndex((s) => s <= first),
      );
      lineStarts = next;
      units = toLineUnits(r.layout, next, state.lang);
      if (!player || player.state === 'idle') {
        newPlayer();
        emit();
        return;
      }
      r.total = units.length;
      player.setUnits(units, at);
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
      if (state.screen !== 'reading') return;
      if (player) {
        player.adjustSpeed(direction);
        return;
      }
      // "1 line" before the layout is known: no player yet, but ↑↓ work as in the other modes
      // (review nit 2); the player is created with the saved speed
      const lang = state.lang;
      const r = state.reading;
      const next = clampSpeed(Math.round(r.speed * (1 + direction * SPEED_STEP)), lang);
      if (next === r.speed) return;
      r.speed = next;
      state.settings.speed[speedUnitOf(lang)] = next;
      persist();
      emit();
    },
    answer(question, choice) {
      if (state.questions.status !== 'ready') return;
      if (question < 0 || question >= state.questions.list.length) return;
      state.questions.answers[question] = choice;
      emit();
    },
    submit() {
      if (state.screen !== 'questions' || state.questions.status !== 'ready') return;
      if (!readYet()) return;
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
      state.generation.valid = 0;
      state.generation.target = DEFAULT_QUESTION_COUNT;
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
      // the reader now knows the questions and answers: the score is only a reference
      state.reread = true;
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
          skippedUnits: player?.skippedUnits() ?? 0,
        },
      };
    },
  };
}
