// Environment check panel (design.md §3.1 / §5.3 shared/ui/env-panel). Renders an EnvView.
//
// The panel is built once and updated in place: the live regions (role="status"), the progress
// bar and the buttons stay the same nodes, so a click in the middle of a download is not lost,
// screen readers announce text changes, and focus is not dropped on every progress event.
import { h } from './dom';
import type { EnvView } from './env-view';
import { progressBar, setProgress } from './progress';

export interface EnvPanelHandlers {
  onPrepare(): void;
  onCancel(): void;
}

export interface EnvPanel {
  readonly element: HTMLElement;
  update(view: EnvView): void;
}

const ICON: Record<EnvView['tone'], string> = { checking: '…', ok: '✓', action: '!', ng: '✗' };

let panels = 0;

/** Sets the text only when it changed (rewriting a live region re-announces it). */
function setText(el: Element, text: string): void {
  if (el.textContent !== text) el.textContent = text;
}

/** The non-interactive part: rows, reasons, requirements, sample notice. */
function details(view: EnvView): Node[] {
  const out: Node[] = [];
  if (view.rows.length > 0) {
    const list = h('dl', { class: 'env-rows' });
    for (const row of view.rows) {
      list.append(h('dt', { text: row.label }), h('dd', { text: row.value }));
    }
    out.push(list);
  }
  if (view.reasons.length > 0) {
    out.push(h('ul', { class: 'env-reasons' }, ...view.reasons.map((r) => h('li', { text: r }))));
  }
  if (view.requirements) {
    out.push(
      h('h3', { text: view.requirements.title }),
      h(
        'ul',
        { class: 'env-requirements' },
        ...view.requirements.items.map((r) => h('li', { text: r })),
      ),
    );
  }
  if (view.sampleNotice) out.push(h('p', { class: 'env-sample', text: view.sampleNotice }));
  return out;
}

export function createEnvPanel(handlers: EnvPanelHandlers): EnvPanel {
  panels += 1;
  const titleId = `env-title-${panels}`;
  // tabindex -1: focus target when the cancel button disappears after a successful download
  const title = h('h2', { id: titleId, tabindex: '-1' });
  const icon = h('span', { class: 'env-icon', 'aria-hidden': 'true' });
  const headlineText = h('span');
  const headline = h('p', { class: 'env-headline', role: 'status' }, icon, ' ', headlineText);
  const detailBox = h('div', { class: 'env-details' });
  const prepare = h('button', { type: 'button', class: 'primary', hidden: true });
  prepare.addEventListener('click', () => handlers.onPrepare());
  const actions = h('div', { class: 'env-actions', hidden: true }, prepare);
  const note = h('p', { class: 'env-note', hidden: true });
  const bar = progressBar('');
  const status = h('span', { class: 'env-status', role: 'status' });
  const cancel = h('button', { type: 'button', hidden: true });
  cancel.addEventListener('click', () => handlers.onCancel());
  const progressBox = h('div', { class: 'env-progress', hidden: true }, bar, status, cancel);
  const element = h(
    'section',
    { class: 'env-panel', 'aria-labelledby': titleId },
    title,
    headline,
    detailBox,
    actions,
    note,
    progressBox,
  );

  let detailKey = '';
  let prev: EnvView | null = null;

  /** Moves focus only when it was in the panel (or lost), never away from elsewhere. */
  const focusWasHere = (): boolean => {
    const a = document.activeElement;
    return a === null || a === document.body || element.contains(a);
  };

  function moveFocus(before: EnvView, view: EnvView): void {
    if (!before.showCancel && view.showCancel) {
      // preparation started: the prepare button is gone, the cancel button is the next action
      if (focusWasHere()) cancel.focus();
    } else if (before.showCancel && !view.showCancel && focusWasHere()) {
      // cancelled / failed: back to the prepare button (retry); done: to the panel title
      if (view.prepareButton) prepare.focus();
      else title.focus();
    }
  }

  return {
    element,
    update(view) {
      element.className = `env-panel tone-${view.tone}`;
      element.dataset.tone = view.tone;
      setText(title, view.title);
      setText(icon, ICON[view.tone]);
      setText(headlineText, view.headline);

      const key = JSON.stringify([view.rows, view.reasons, view.requirements, view.sampleNotice]);
      if (key !== detailKey) {
        detailKey = key;
        detailBox.replaceChildren(...details(view));
      }

      actions.hidden = view.prepareButton === null;
      prepare.hidden = view.prepareButton === null;
      setText(prepare, view.prepareButton ?? '');
      note.hidden = view.prepareNote === null;
      setText(note, view.prepareNote ?? '');

      progressBox.hidden = view.status === null;
      bar.hidden = view.progress === undefined;
      if (view.progress !== undefined) setProgress(bar, view.progress);
      if (bar.getAttribute('aria-label') !== view.progressLabel) {
        bar.setAttribute('aria-label', view.progressLabel);
      }
      setText(status, view.status ?? '');
      cancel.hidden = !view.showCancel;
      setText(cancel, view.cancelLabel);

      if (prev) moveFocus(prev, view);
      prev = view;
    },
  };
}
