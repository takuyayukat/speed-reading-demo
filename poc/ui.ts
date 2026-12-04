// Tiny DOM helpers. Text is always set via textContent (never HTML strings; design.md §10).

type Child = Node | string | null | undefined | false;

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

export async function copyText(
  text: string,
  fallbackTarget?: HTMLTextAreaElement,
): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    if (fallbackTarget) {
      fallbackTarget.focus();
      fallbackTarget.select();
    }
    return false;
  }
}

export function downloadText(filename: string, text: string): void {
  const url = URL.createObjectURL(new Blob([text], { type: 'application/json' }));
  const a = h('a', { href: url, download: filename });
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

/** A JSON viewer: read-only textarea + copy button. */
export function jsonBox(label: string): { root: HTMLElement; set(text: string): void } {
  const area = h('textarea', {
    class: 'json',
    readonly: true,
    rows: '10',
    'aria-label': label,
    spellcheck: 'false',
  });
  const status = h('span', { class: 'copy-status', role: 'status' });
  const copy = h('button', { type: 'button', text: 'JSON をコピー' });
  copy.addEventListener('click', async () => {
    const ok = await copyText(area.value, area);
    status.textContent = ok ? 'コピーしました' : '選択しました。Ctrl+C / ⌘C でコピーしてください';
  });
  const root = h('div', { class: 'json-box' }, h('div', { class: 'row' }, copy, status), area);
  return {
    root,
    set(text: string) {
      area.value = text;
    },
  };
}
