// Environment check (design.md §3.1): is the Prompt API there, what state is the model in, and
// why not. Never starts a download or a permission prompt.

import { getRecognitionCtor } from '../speech/recognition';
import { type ErrorInfo, errorInfo } from '../util';
import { raceSignal } from './abort';
import { majorVersion, parseChromeVersion } from './env-info';
import {
  AUDIO_INPUT_OPTIONS,
  AVAILABILITY_CHECK_MS,
  getLanguageModel,
  type LMStatic,
  textLanguageOptions,
} from './lm';

/** Prompt API on web pages: Chrome 148+ (design.md §2.1). */
export const MIN_CHROME_MAJOR = 148;

/** Options of the base check; the system prompt is English, so inputs/outputs are ['en']. */
export const BASE_TEXT_OPTIONS = textLanguageOptions(['en'], ['en']);

/** `no-api`: no LanguageModel global; `error`: availability() threw or timed out. */
export type ModelStatus = Availability | 'no-api' | 'error';

export interface EnvCheck {
  model: ModelStatus;
  modelError?: ErrorInfo;
  /** only when `audioInput: true` was requested (language learning, method B) */
  audioInput?: ModelStatus;
  browser: { brand: string; version: string } | null;
  chromeMajor: number | null;
  mobile: boolean | null;
  speechRecognition: boolean;
  speechSynthesis: boolean;
}

export interface CheckOptions {
  /** global object (tests pass a stub) */
  g?: object;
  /** same expectedInputs / expectedOutputs as the real prompt() (design.md §3.1) */
  textOptions?: LanguageModelCreateCoreOptions;
  audioInput?: boolean;
  timeoutMs?: number;
}

interface NavigatorLike {
  userAgent?: string;
  userAgentData?: { brands?: { brand: string; version: string }[]; mobile?: boolean };
}

async function statusOf(
  lm: LMStatic | undefined,
  options: LanguageModelCreateCoreOptions,
  ms: number,
): Promise<{ status: ModelStatus; error?: ErrorInfo }> {
  if (!lm) return { status: 'no-api' };
  try {
    return { status: await raceSignal(lm.availability(options), AbortSignal.timeout(ms)) };
  } catch (e) {
    return { status: 'error', error: errorInfo(e) };
  }
}

export async function checkEnvironment(opts: CheckOptions = {}): Promise<EnvCheck> {
  const g = opts.g ?? globalThis;
  const ms = opts.timeoutMs ?? AVAILABILITY_CHECK_MS;
  const lm = getLanguageModel(g);
  const nav = (g as { navigator?: NavigatorLike }).navigator ?? {};
  const browser = parseChromeVersion(nav.userAgentData?.brands, nav.userAgent ?? '');
  const [text, audio] = await Promise.all([
    statusOf(lm, opts.textOptions ?? BASE_TEXT_OPTIONS, ms),
    opts.audioInput ? statusOf(lm, AUDIO_INPUT_OPTIONS, ms) : Promise.resolve(undefined),
  ]);
  const check: EnvCheck = {
    model: text.status,
    browser,
    chromeMajor: majorVersion(browser?.version ?? null),
    mobile: nav.userAgentData?.mobile ?? null,
    speechRecognition: getRecognitionCtor(g) !== null,
    speechSynthesis: 'speechSynthesis' in g,
  };
  if (text.error) check.modelError = text.error;
  if (audio) check.audioInput = audio.status;
  return check;
}

/** Why the built-in AI cannot be used, most specific first (keys of the i18n dictionary). */
export type EnvReason =
  | 'reason.mobile'
  | 'reason.oldChrome'
  | 'reason.notChrome'
  | 'reason.noApi'
  | 'reason.device'
  | 'reason.error';

export function unsupportedReasons(check: EnvCheck): EnvReason[] {
  if (check.model !== 'no-api' && check.model !== 'unavailable' && check.model !== 'error') {
    return [];
  }
  const reasons: EnvReason[] = [];
  if (check.mobile) reasons.push('reason.mobile');
  if (check.model === 'no-api') {
    if (check.chromeMajor === null) reasons.push('reason.notChrome');
    else if (check.chromeMajor < MIN_CHROME_MAJOR) reasons.push('reason.oldChrome');
    reasons.push('reason.noApi');
  } else if (check.model === 'unavailable') {
    reasons.push('reason.device');
  } else {
    reasons.push('reason.error');
  }
  return reasons;
}
