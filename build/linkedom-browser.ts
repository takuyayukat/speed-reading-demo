// Browser stand-in for `linkedom` (aliased in vite.config.ts).
//
// budoux's index imports its HTML processor, which imports `linkedom` (a DOM for Node). budoux maps
// that file to a browser version through the package.json "browser" field, but Vite 8's build does
// not apply that mapping, so linkedom (~150 KB gzip) ended up in the page bundle. The demo only
// uses budoux's Parser (no HTML processing); this mirrors budoux's own dom-browser.js.
export const DOMParser = globalThis.DOMParser;
