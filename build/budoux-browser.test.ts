import { describe, expect, it } from 'vitest';
import { budouxBrowserDom, mapBudouxDom } from './budoux-browser';

describe('mapBudouxDom', () => {
  it("maps budoux's own ./dom.js to dom-browser.js (its package.json browser field)", () => {
    expect(mapBudouxDom('./dom.js', '/repo/node_modules/budoux/module/html_processor.js')).toBe(
      '/repo/node_modules/budoux/module/dom-browser.js',
    );
    expect(
      mapBudouxDom('./dom.js', 'C:\\repo\\node_modules\\budoux\\dist\\html_processor.js'),
    ).toBe('C:/repo/node_modules/budoux/dist/dom-browser.js');
  });

  it('leaves every other import alone', () => {
    expect(mapBudouxDom('./dom.js', '/repo/src/ui/screens/reading.ts')).toBeNull();
    expect(mapBudouxDom('./dom.js', '/repo/node_modules/other/module/x.js')).toBeNull();
    expect(mapBudouxDom('linkedom', '/repo/node_modules/budoux/module/dom.js')).toBeNull();
    expect(mapBudouxDom('./parser.js', '/repo/node_modules/budoux/module/index.js')).toBeNull();
    expect(mapBudouxDom('./dom.js', undefined)).toBeNull();
  });

  it('is a pre-resolve plugin', () => {
    const plugin = budouxBrowserDom();
    expect(plugin.enforce).toBe('pre');
    expect(plugin.name).toBe('budoux-browser-dom');
  });
});
