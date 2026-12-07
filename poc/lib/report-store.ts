// Holds everything the combined report is built from and re-renders it on every change, so the
// "全結果の JSON" box can never lag behind the PoC results (task-poc-fixes B3).
import { buildReport, type PocId, type PocResult, type Report } from './report';

export interface ReportStore {
  /** Stores a PoC result and re-renders immediately (before any further await). */
  setResult(id: PocId, result: PocResult): void;
  setEnvironment(environment: unknown): void;
  setModelAvailability(availability: unknown): void;
  /** Rebuilds the report with a fresh generatedAt and renders it. */
  refresh(): Report;
  readonly results: Readonly<Partial<Record<PocId, PocResult>>>;
}

export function createReportStore(opts: {
  appVersion: string;
  render: (report: Report) => void;
  declarations?: () => Record<string, boolean>;
  clock?: () => Date;
}): ReportStore {
  const results: Partial<Record<PocId, PocResult>> = {};
  let environment: unknown = null;
  let modelAvailability: unknown = null;
  const clock = opts.clock ?? (() => new Date());
  const refresh = (): Report => {
    const report = buildReport({
      appVersion: opts.appVersion,
      generatedAt: clock(),
      environment,
      results,
      modelAvailability,
      declarations: opts.declarations?.() ?? {},
    });
    opts.render(report);
    return report;
  };
  return {
    results,
    refresh,
    setResult(id, result) {
      results[id] = result;
      refresh();
    },
    setEnvironment(env) {
      environment = env;
      refresh();
    },
    setModelAvailability(a) {
      modelAvailability = a;
      refresh();
    },
  };
}
