// Environment info (Chrome version, OS, UA-CH, hardware hints) for diagnostics and the
// environment check screen.

interface UADataBrand {
  brand: string;
  version: string;
}

interface UAData {
  brands: UADataBrand[];
  mobile: boolean;
  platform: string;
  getHighEntropyValues(hints: string[]): Promise<Record<string, unknown>>;
}

interface GPUAdapterInfoLike {
  vendor?: string;
  architecture?: string;
  device?: string;
  description?: string;
}

/**
 * Extracts the browser version from UA-CH fullVersionList (Google Chrome preferred, then
 * Chromium), falling back to the UA string. The brand is returned too, so Edge etc. are visible.
 */
export function parseChromeVersion(
  fullVersionList: readonly UADataBrand[] | undefined,
  userAgent: string,
): { brand: string; version: string } | null {
  const brand =
    fullVersionList?.find((b) => b.brand === 'Google Chrome') ??
    fullVersionList?.find((b) => b.brand === 'Chromium');
  if (brand) return { brand: brand.brand, version: brand.version };
  const m = /Chrome\/([\d.]+)/.exec(userAgent);
  return m?.[1] ? { brand: 'Chrome/Chromium (from UA string)', version: m[1] } : null;
}

export function majorVersion(version: string | null): number | null {
  if (!version) return null;
  const n = Number.parseInt(version.split('.')[0] ?? '', 10);
  return Number.isNaN(n) ? null : n;
}

const API_NAMES = [
  'LanguageModel',
  'Translator',
  'LanguageDetector',
  'Summarizer',
  'Writer',
  'Rewriter',
  'Proofreader',
  'SpeechRecognition',
  'webkitSpeechRecognition',
  'speechSynthesis',
  'MediaRecorder',
] as const;

export function detectApis(g: object): Record<string, boolean> {
  const out: Record<string, boolean> = {};
  for (const name of API_NAMES) out[name] = name in g;
  return out;
}

async function settle<T>(p: () => Promise<T>): Promise<T | { error: string }> {
  try {
    return await p();
  } catch (e) {
    return { error: String((e as Error)?.message ?? e) };
  }
}

/** Collects environment information. Never triggers downloads or permission prompts. */
export async function collectEnvironment(appVersion: string): Promise<Record<string, unknown>> {
  const nav = navigator as Navigator & {
    userAgentData?: UAData;
    deviceMemory?: number;
    gpu?: { requestAdapter(): Promise<{ info?: GPUAdapterInfoLike } | null> };
  };
  const uaData = nav.userAgentData;
  const high = uaData
    ? await settle(() =>
        uaData.getHighEntropyValues([
          'architecture',
          'bitness',
          'model',
          'platformVersion',
          'fullVersionList',
          'wow64',
        ]),
      )
    : null;
  const fullVersionList =
    high && 'fullVersionList' in high ? (high.fullVersionList as UADataBrand[]) : undefined;
  const chromeVersion = parseChromeVersion(fullVersionList, nav.userAgent);
  const gpu = nav.gpu
    ? await settle(async () => {
        const adapter = await nav.gpu?.requestAdapter();
        if (!adapter) return null;
        const i = adapter.info ?? {};
        return {
          vendor: i.vendor,
          architecture: i.architecture,
          device: i.device,
          description: i.description,
        };
      })
    : 'WebGPU not exposed';
  const storage = nav.storage?.estimate
    ? await settle(async () => {
        const e = await nav.storage.estimate();
        return { quota: e.quota, usage: e.usage, note: 'origin quota, not free disk space' };
      })
    : null;
  return {
    appVersion,
    collectedAt: new Date().toISOString(),
    page: { origin: location.origin, pathname: location.pathname },
    // Origin trial tokens embedded via VITE_OT_TOKENS (0 = results are without any trial).
    originTrialMetaCount: document.querySelectorAll('meta[http-equiv="origin-trial" i]').length,
    browser: chromeVersion,
    chromeVersion: chromeVersion?.version ?? null,
    chromeMajor: majorVersion(chromeVersion?.version ?? null),
    userAgent: nav.userAgent,
    uaData: uaData
      ? {
          brands: uaData.brands,
          mobile: uaData.mobile,
          platform: uaData.platform,
          highEntropy: high,
        }
      : null,
    languages: [...nav.languages],
    hardwareConcurrency: nav.hardwareConcurrency,
    deviceMemoryGB: nav.deviceMemory ?? null,
    gpu,
    storage,
    isSecureContext: globalThis.isSecureContext,
    crossOriginIsolated: globalThis.crossOriginIsolated,
    apis: detectApis(globalThis),
  };
}
