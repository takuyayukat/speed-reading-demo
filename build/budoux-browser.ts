import type { Plugin } from 'vite';

// budoux maps its Node DOM module to a browser one in package.json:
//   "browser": { "./module/dom.js": "./module/dom-browser.js", "./dist/dom.js": "./dist/dom-browser.js" }
// Vite 8's build does not apply that mapping, so `linkedom` (a DOM for Node, ~150 KB gzip) ended
// up in the page bundle. This plugin applies exactly that one mapping and nothing else.

const BUDOUX_FILE = /^(.*\/node_modules\/budoux\/(?:module|dist)\/)[^/]+\.js$/;

/** dom-browser.js for budoux's own `./dom.js` import; null for every other import. */
export function mapBudouxDom(source: string, importer: string | undefined): string | null {
  if (source !== './dom.js' || !importer) return null;
  const m = BUDOUX_FILE.exec(importer.replaceAll('\\', '/'));
  return m ? `${m[1]}dom-browser.js` : null;
}

export function budouxBrowserDom(): Plugin {
  return {
    name: 'budoux-browser-dom',
    enforce: 'pre',
    resolveId(source, importer) {
      return mapBudouxDom(source, importer);
    },
  };
}
