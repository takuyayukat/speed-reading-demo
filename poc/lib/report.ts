import type { ErrorInfo } from './ai';

export const POC_IDS = ['poc1', 'poc2', 'poc3', 'poc4', 'poc5', 'poc6', 'poc7'] as const;
export type PocId = (typeof POC_IDS)[number];

export interface PocResult {
  status: 'ok' | 'error' | 'skipped' | 'aborted';
  startedAt: string;
  durationMs: number;
  data?: unknown;
  error?: ErrorInfo;
}

export interface Report {
  schema: 'chrome-ai-poc-report';
  schemaVersion: 1;
  appVersion: string;
  generatedAt: string;
  environment: unknown;
  results: Partial<Record<PocId, PocResult>>;
  notRun: PocId[];
}

export function buildReport(args: {
  appVersion: string;
  generatedAt: Date;
  environment: unknown;
  results: Partial<Record<PocId, PocResult>>;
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
    environment: args.environment,
    results,
    notRun: POC_IDS.filter((id) => !args.results[id]),
  };
}

/** JSON.stringify that survives Errors, bigint, Maps/Sets and cycles. */
export function toJson(value: unknown, indent = 2): string {
  const seen = new WeakSet<object>();
  return JSON.stringify(
    value,
    (_key, v: unknown) => {
      if (typeof v === 'bigint') return v.toString();
      if (v instanceof Error) return { name: v.name, message: v.message };
      if (v instanceof Map) return Object.fromEntries(v);
      if (v instanceof Set) return [...v];
      if (typeof v === 'object' && v !== null) {
        if (seen.has(v)) return '[circular]';
        seen.add(v);
      }
      return v;
    },
    indent,
  );
}
