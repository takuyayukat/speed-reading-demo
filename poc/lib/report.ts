import { type ErrorInfo, errorInfo } from '../../src/shared/util';

export const POC_IDS = ['poc1', 'poc2', 'poc3', 'poc4', 'poc5', 'poc6', 'poc7'] as const;
export type PocId = (typeof POC_IDS)[number];

export interface PocResult {
  status: 'ok' | 'error' | 'skipped' | 'aborted';
  startedAt: string;
  durationMs: number;
  /** On error / abort this holds the partial data collected so far. */
  data?: unknown;
  error?: ErrorInfo;
}

/**
 * Classifies how a PoC run ended. A run counts as 'aborted' when the user's abort signal fired,
 * even if run() returned normally (e.g. "中断" while waiting for the user, or during a
 * recognition that resolves instead of throwing). Data collected so far is always kept.
 */
export function toPocResult(args: {
  outcome: { data: Record<string, unknown> } | { error: unknown };
  aborted: boolean;
  partial?: Record<string, unknown>;
  startedAt: Date;
  durationMs: number;
}): PocResult {
  const base = { startedAt: args.startedAt.toISOString(), durationMs: args.durationMs };
  if ('data' in args.outcome) {
    const data = args.outcome.data;
    if (args.aborted) {
      return { status: 'aborted', ...base, data, error: ABORTED_BY_USER };
    }
    return { status: typeof data.skipped === 'string' ? 'skipped' : 'ok', ...base, data };
  }
  const error = errorInfo(args.outcome.error);
  return {
    status: args.aborted || error.name === 'AbortError' ? 'aborted' : 'error',
    ...base,
    ...(args.partial ? { data: args.partial } : {}),
    error,
  };
}

const ABORTED_BY_USER: ErrorInfo = { name: 'AbortError', message: 'aborted by user' };

export interface Report {
  schema: 'chrome-ai-poc-report';
  schemaVersion: 1;
  appVersion: string;
  generatedAt: string;
  /** User's self-declaration (e.g. "no chrome://flags changed"); the page cannot detect flags. */
  declarations: Record<string, boolean>;
  /** Model availability checked when the report was last refreshed. */
  modelAvailability: unknown;
  environment: unknown;
  results: Partial<Record<PocId, PocResult>>;
  notRun: PocId[];
}

export function buildReport(args: {
  appVersion: string;
  generatedAt: Date;
  environment: unknown;
  results: Partial<Record<PocId, PocResult>>;
  declarations?: Record<string, boolean>;
  modelAvailability?: unknown;
}): Report {
  const results: Partial<Record<PocId, PocResult>> = {};
  for (const id of POC_IDS) {
    const r = args.results[id];
    if (r) results[id] = r;
  }
  return {
    schema: 'chrome-ai-poc-report',
    schemaVersion: 1,
    appVersion: args.appVersion,
    generatedAt: args.generatedAt.toISOString(),
    declarations: args.declarations ?? {},
    modelAvailability: args.modelAvailability ?? null,
    environment: args.environment,
    results,
    notRun: POC_IDS.filter((id) => !args.results[id]),
  };
}

/**
 * Converts a value into plain JSON data. Only real cycles (an object that is its own ancestor)
 * become "[circular]"; the same object referenced from two places is serialized twice.
 */
export function toPlain(value: unknown, ancestors: object[] = []): unknown {
  if (typeof value === 'bigint') return value.toString();
  if (typeof value === 'number' && !Number.isFinite(value)) return null;
  if (typeof value !== 'object' || value === null) return value;
  if (ancestors.includes(value)) return '[circular]';
  const next = [...ancestors, value];
  if (value instanceof Error) return { name: value.name, message: value.message };
  if (value instanceof Map) {
    return Object.fromEntries([...value].map(([k, v]) => [String(k), toPlain(v, next)]));
  }
  if (value instanceof Set) return [...value].map((v) => toPlain(v, next));
  if (Array.isArray(value)) return value.map((v) => toPlain(v, next));
  const toJSON = (value as { toJSON?: () => unknown }).toJSON;
  if (typeof toJSON === 'function') return toPlain(toJSON.call(value), next);
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(value)) {
    if (v === undefined || typeof v === 'function') continue;
    out[k] = toPlain(v, next);
  }
  return out;
}

export function toJson(value: unknown, indent = 2): string {
  try {
    return JSON.stringify(toPlain(value), null, indent);
  } catch (e) {
    return JSON.stringify({ unserializable: String((e as Error)?.message ?? e) });
  }
}

/** Keys whose values tend to be long texts or lists; dropped from the summary when long. */
export const BULKY_KEYS = new Set([
  'text',
  'raw',
  'items',
  'voices',
  'segments',
  'sentences',
  'probes',
  'checks',
  'output',
]);

/**
 * Strings longer than this (in characters), and lists / objects under BULKY_KEYS whose JSON is
 * longer than this, are omitted from the summary. Exactly this length is kept.
 */
export const SUMMARY_MAX_CHARS = 200;

/**
 * Paste-friendly copy of a report. Only long values become "[omitted: N chars]" (N = string
 * length, or JSON length for lists / objects): any string longer than SUMMARY_MAX_CHARS (generated text), and lists / objects under
 * BULKY_KEYS that are that long. Short values (availability, error names, language tags) are
 * always kept, whatever their key.
 */
export function summarizeReport(value: unknown): unknown {
  const omitted = (x: unknown): string | null => {
    const len = typeof x === 'string' ? x.length : (JSON.stringify(x)?.length ?? 0);
    return len > SUMMARY_MAX_CHARS ? `[omitted: ${len} chars]` : null;
  };
  const walk = (v: unknown, key: string | null): unknown => {
    if (typeof v === 'string') return omitted(v) ?? v;
    if (typeof v !== 'object' || v === null) return v;
    if (key !== null && BULKY_KEYS.has(key)) {
      const o = omitted(v);
      if (o) return o;
    }
    if (Array.isArray(v)) return v.map((x) => walk(x, null));
    const out: Record<string, unknown> = {};
    for (const [k, x] of Object.entries(v)) out[k] = walk(x, k);
    return out;
  };
  return walk(toPlain(value), null);
}
