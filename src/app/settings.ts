// Settings of the trainer (design-speed-reading.md §6 Settings), saved in localStorage
// `sr:settings`. Every field is validated on load; a broken or blocked storage gives the defaults.
import {
  CATEGORIES,
  type Category,
  DIFFICULTIES,
  type Difficulty,
  LENGTHS,
  type LengthKey,
} from '../core/generate';
import { DEFAULT_SPEED, MAX_SPEED, MIN_SPEED, type SpeedUnit } from '../core/timing';
import type { KeyValueStore } from '../shared/ai/languages';

export const SETTINGS_KEY = 'sr:settings';

/** Display units of P1-b ("1 line" is P1-c). "1 word" is { kind: 'words', n: 1 }. */
export type UnitKind = 'words' | 'chars';
export interface UnitSetting {
  kind: UnitKind;
  n: number;
}

/** Range of N per unit kind. */
export const UNIT_N: Readonly<Record<UnitKind, { min: number; max: number; default: number }>> = {
  words: { min: 1, max: 5, default: 1 },
  chars: { min: 1, max: 30, default: 8 },
};

export interface Settings {
  /** text language; null until resolved from the supported languages */
  lang: string | null;
  category: Category;
  length: LengthKey;
  difficulty: Difficulty;
  unit: UnitSetting;
  /** remembered separately for WPM and CPM languages */
  speed: Record<SpeedUnit, number>;
  /** generate the questions before reading (design §2; default: read while generating) */
  generateAllFirst: boolean;
}

export const DEFAULT_SETTINGS: Readonly<Settings> = Object.freeze<Settings>({
  lang: null,
  category: 'story',
  length: 'short',
  difficulty: 'intermediate',
  unit: { kind: 'words', n: UNIT_N.words.default },
  speed: { ...DEFAULT_SPEED },
  generateAllFirst: false,
});

const isObj = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v);

function oneOf<T extends string>(list: readonly T[], v: unknown, fallback: T): T {
  return list.includes(v as T) ? (v as T) : fallback;
}

function clampInt(v: unknown, min: number, max: number, fallback: number): number {
  if (typeof v !== 'number' || !Number.isFinite(v)) return fallback;
  return Math.min(max, Math.max(min, Math.round(v)));
}

/** N clamped to the range of its unit kind. */
export function clampUnitN(kind: UnitKind, n: unknown): number {
  const r = UNIT_N[kind];
  return clampInt(n, r.min, r.max, r.default);
}

/** Valid settings from any value (each invalid field falls back to its default). */
export function parseSettings(raw: unknown): Settings {
  const d = DEFAULT_SETTINGS;
  if (!isObj(raw)) return structuredClone({ ...d });
  const unitRaw = isObj(raw.unit) ? raw.unit : {};
  const kind = oneOf<UnitKind>(['words', 'chars'], unitRaw.kind, d.unit.kind);
  const unit = unitRaw.kind === kind ? { kind, n: clampUnitN(kind, unitRaw.n) } : { ...d.unit };
  const speedRaw = isObj(raw.speed) ? raw.speed : {};
  const speed = {
    wpm: clampInt(speedRaw.wpm, MIN_SPEED.wpm, MAX_SPEED.wpm, d.speed.wpm),
    cpm: clampInt(speedRaw.cpm, MIN_SPEED.cpm, MAX_SPEED.cpm, d.speed.cpm),
  };
  return {
    lang: typeof raw.lang === 'string' && raw.lang.length > 0 ? raw.lang : null,
    category: oneOf(CATEGORIES, raw.category, d.category),
    length: oneOf(LENGTHS, raw.length, d.length),
    difficulty: oneOf(DIFFICULTIES, raw.difficulty, d.difficulty),
    unit,
    speed,
    generateAllFirst: typeof raw.generateAllFirst === 'boolean' ? raw.generateAllFirst : false,
  };
}

export function loadSettings(store: KeyValueStore | undefined): Settings {
  try {
    const text = store?.getItem(SETTINGS_KEY);
    return parseSettings(text ? JSON.parse(text) : null);
  } catch {
    return parseSettings(null);
  }
}

/** false when the settings could not be saved (no or blocked storage): they last for this page. */
export function saveSettings(store: KeyValueStore | undefined, settings: Settings): boolean {
  if (!store) return false;
  try {
    store.setItem(SETTINGS_KEY, JSON.stringify(settings));
    return true;
  } catch {
    return false;
  }
}

/**
 * The text language: the saved one if supported, else the UI language, English, or the first
 * supported one. null while the supported languages are unknown or empty.
 */
export function resolveLang(
  preferred: string | null,
  available: readonly string[] | null,
  uiLang: string,
): string | null {
  if (!available || available.length === 0) return null;
  for (const lang of [preferred, uiLang, 'en']) {
    if (lang && available.includes(lang)) return lang;
  }
  return available[0] ?? null;
}
