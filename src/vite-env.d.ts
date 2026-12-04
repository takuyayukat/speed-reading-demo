/// <reference types="vite/client" />

/** package.json version, injected by vite.config.ts `define`. */
declare const __APP_VERSION__: string;

interface ImportMetaEnv {
  readonly VITE_BASE?: string;
  readonly VITE_OT_TOKENS?: string;
}

interface ImportMeta {
  readonly env: ImportMetaEnv;
}
