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

export interface BrowserInfo {
  /** name shown to the user, e.g. "Google Chrome", "Microsoft Edge", "Chrome / Chromium" */
  brand: string;
  version: string;
  /** true: Google Chrome; false: another browser; null: cannot tell (UA string only) */
  googleChrome: boolean | null;
  /** where the brand came from (diagnostics) */
  source: 'ua-ch' | 'ua';
}

/** GREASE brands ("Not.A/Brand", "Not)A;Brand", ...) carry no information. */
const GREASE = /^Not[^a-z]*A[^a-z]*Brand$/i;

/**
 * Chromium-based browsers that announce themselves in the UA string. Checked before "Chrome/",
 * which they all contain too. Brave (and other browsers that copy Chrome's UA string exactly)
 * cannot be told apart here; with UA-CH, Brave reports its own "Brave" brand.
 */
const UA_BROWSERS: readonly [RegExp, string][] = [
  [/\bEdg(?:e|A|iOS)?\/([\d.]+)/, 'Microsoft Edge'],
  [/\bOPR\/([\d.]+)/, 'Opera'],
  [/\bYaBrowser\/([\d.]+)/, 'Yandex Browser'],
  [/\bSamsungBrowser\/([\d.]+)/, 'Samsung Internet'],
  [/\bVivaldi\/([\d.]+)/, 'Vivaldi'],
  [/\bCriOS\/([\d.]+)/, 'Chrome for iOS'],
];

/**
 * Detects the browser from UA-CH brands (userAgentData.brands or the fullVersionList), falling
 * back to the UA string. Other Chromium browsers (Edge, Opera, Brave, ...) also list "Chromium"
 * and put "Chrome/" in the UA string, so only the "Google Chrome" brand counts as Chrome.
 */
export function parseBrowser(
  brands: readonly UADataBrand[] | undefined,
  userAgent: string,
): BrowserInfo | null {
  const meaningful = (brands ?? []).filter((b) => !GREASE.test(b.brand));
  if (meaningful.length > 0) {
    const chrome = meaningful.find((b) => b.brand === 'Google Chrome');
    if (chrome) return { ...pick(chrome), googleChrome: true, source: 'ua-ch' };
    // the browser's own brand (Microsoft Edge, Opera, Brave, ...), else plain Chromium
    const own = meaningful.find((b) => b.brand !== 'Chromium') ?? meaningful[0];
    if (own) return { ...pick(own), googleChrome: false, source: 'ua-ch' };
  }
  for (const [re, brand] of UA_BROWSERS) {
    const m = re.exec(userAgent);
    if (m?.[1]) return { brand, version: m[1], googleChrome: false, source: 'ua' };
  }
  const m = /\b(?:HeadlessChrome|Chrome)\/([\d.]+)/.exec(userAgent);
  return m?.[1]
    ? { brand: 'Chrome / Chromium', version: m[1], googleChrome: null, source: 'ua' }
    : null;
}

const pick = (b: UADataBrand): { brand: string; version: string } => ({
  brand: b.brand,
  version: b.version,
});

export interface MobileHints {
  userAgent?: string;
  userAgentData?: { mobile?: boolean };
  maxTouchPoints?: number;
}

/**
 * Phone / tablet detection. userAgentData exists only in Chromium browsers, so iOS (every iOS
 * browser, including Chrome "CriOS") and Firefox for Android fall back to the UA string.
 * null: nothing to go by.
 */
export function detectMobile(nav: MobileHints): boolean | null {
  const fromUaData = nav.userAgentData?.mobile;
  if (typeof fromUaData === 'boolean') return fromUaData;
  const ua = nav.userAgent;
  if (!ua) return null;
  if (/Android|iPhone|iPad|iPod|Mobile|CriOS|FxiOS|EdgiOS/i.test(ua)) return true;
  // iPadOS Safari presents a desktop Mac UA; only the touch points tell it apart
  if (/Macintosh/.test(ua) && (nav.maxTouchPoints ?? 0) > 1) return true;
  return false;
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

interface GlobalLike {
  navigator?: Partial<Navigator> & {
    userAgentData?: UAData;
    deviceMemory?: number;
    gpu?: { requestAdapter(): Promise<{ info?: GPUAdapterInfoLike } | null> };
  };
  location?: { origin: string; pathname: string };
  document?: { querySelectorAll(selector: string): { length: number } };
  isSecureContext?: boolean;
  crossOriginIsolated?: boolean;
}

/**
 * Collects environment information. Never triggers downloads or permission prompts.
 * `g` is the global object (tests pass a stub).
 */
export async function collectEnvironment(
  appVersion: string,
  g: object = globalThis,
): Promise<Record<string, unknown>> {
  const glob = g as GlobalLike;
  const nav = glob.navigator ?? {};
  const userAgent = nav.userAgent ?? '';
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
  const browser = parseBrowser(fullVersionList ?? uaData?.brands, userAgent);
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
  const storageManager = nav.storage;
  const storage = storageManager?.estimate
    ? await settle(async () => {
        const e = await storageManager.estimate();
        return { quota: e.quota, usage: e.usage, note: 'origin quota, not free disk space' };
      })
    : null;
  return {
    appVersion,
    collectedAt: new Date().toISOString(),
    page: glob.location ? { origin: glob.location.origin, pathname: glob.location.pathname } : null,
    // Origin trial tokens embedded via VITE_OT_TOKENS (0 = results are without any trial).
    originTrialMetaCount:
      glob.document?.querySelectorAll('meta[http-equiv="origin-trial" i]').length ?? 0,
    browser,
    chromeVersion: browser?.version ?? null,
    chromeMajor: majorVersion(browser?.version ?? null),
    mobile: detectMobile(nav),
    userAgent,
    uaData: uaData
      ? {
          brands: uaData.brands,
          mobile: uaData.mobile,
          platform: uaData.platform,
          highEntropy: high,
        }
      : null,
    languages: [...(nav.languages ?? [])],
    hardwareConcurrency: nav.hardwareConcurrency,
    deviceMemoryGB: nav.deviceMemory ?? null,
    gpu,
    storage,
    isSecureContext: glob.isSecureContext,
    crossOriginIsolated: glob.crossOriginIsolated,
    apis: detectApis(g),
  };
}
