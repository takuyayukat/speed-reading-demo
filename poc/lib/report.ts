import type { ErrorInfo } from './ai';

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

/** Keys whose values are long texts or lists; dropped from the paste-friendly summary. */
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

/** Paste-friendly copy of a report: bulky keys become "[omitted: N chars]". */
export function summarizeReport(value: unknown): unknown {
  const walk = (v: unknown): unknown => {
    if (Array.isArray(v)) return v.map(walk);
    if (typeof v !== 'object' || v === null) return v;
    const out: Record<string, unknown> = {};
    for (const [k, x] of Object.entries(v)) {
      out[k] =
        BULKY_KEYS.has(k) && x != null ? `[omitted: ${JSON.stringify(x).length} chars]` : walk(x);
    }
    return out;
  };
  return walk(toPlain(value));
}
