// Tiny DOM helper. Text is always set via textContent (never HTML strings; design.md §10).

export type Child = Node | string | null | undefined | false;

/**
 * Replaces the children of `root` and moves focus back to the element with the same
 * `data-focus` key, so re-rendering (e.g. on a UI language switch) keeps keyboard focus.
 * Frequently changing parts (download progress) should be updated in place instead
 * (see env-panel.ts).
 */
export function replaceKeepingFocus(root: Element, ...nodes: Node[]): void {
  const key = document.activeElement?.getAttribute('data-focus');
  root.replaceChildren(...nodes);
  if (!key) return;
  const next = root.querySelector<HTMLElement>(`[data-focus="${CSS.escape(key)}"]`);
  next?.focus();
}

export function h<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  props: Partial<Record<string, string | boolean>> = {},
  ...children: Child[]
): HTMLElementTagNameMap[K] {
  const el = document.createElement(tag);
  for (const [key, value] of Object.entries(props)) {
    if (value === undefined || value === false) continue;
    if (key === 'text') el.textContent = String(value);
    else if (key === 'class') el.className = String(value);
    else el.setAttribute(key, value === true ? '' : String(value));
  }
  for (const c of children) {
    if (c === null || c === undefined || c === false) continue;
    el.append(typeof c === 'string' ? document.createTextNode(c) : c);
  }
  return el;
}
