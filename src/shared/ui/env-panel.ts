// Environment check panel (design.md §3.1 / §5.3 shared/ui/env-panel). Renders an EnvView.
import { h } from './dom';
import type { EnvView } from './env-view';
import { progressBar } from './progress';

export interface EnvPanelHandlers {
  onPrepare(): void;
  onCancel(): void;
}

const ICON: Record<EnvView['tone'], string> = { checking: '…', ok: '✓', action: '!', ng: '✗' };

export function renderEnvPanel(view: EnvView, handlers: EnvPanelHandlers): HTMLElement {
  const section = h(
    'section',
    {
      class: `env-panel tone-${view.tone}`,
      'data-tone': view.tone,
      'aria-labelledby': 'env-title',
    },
    h('h2', { id: 'env-title', text: view.title }),
    h(
      'p',
      { class: 'env-headline', role: 'status' },
      h('span', { class: 'env-icon', 'aria-hidden': 'true', text: ICON[view.tone] }),
      ` ${view.headline}`,
    ),
  );

  if (view.rows.length > 0) {
    const list = h('dl', { class: 'env-rows' });
    for (const row of view.rows) {
      list.append(h('dt', { text: row.label }), h('dd', { text: row.value }));
    }
    section.append(list);
  }
  if (view.reasons.length > 0) {
    section.append(
      h('ul', { class: 'env-reasons' }, ...view.reasons.map((r) => h('li', { text: r }))),
    );
  }
  if (view.requirements) {
    section.append(
      h('h3', { text: view.requirements.title }),
      h(
        'ul',
        { class: 'env-requirements' },
        ...view.requirements.items.map((r) => h('li', { text: r })),
      ),
    );
  }
  if (view.sampleNotice) section.append(h('p', { class: 'env-sample', text: view.sampleNotice }));

  if (view.prepareButton) {
    const button = h('button', {
      type: 'button',
      class: 'primary',
      'data-focus': 'env-prepare',
      text: view.prepareButton,
    });
    button.addEventListener('click', () => handlers.onPrepare());
    section.append(h('div', { class: 'env-actions' }, button));
  }
  if (view.prepareNote) section.append(h('p', { class: 'env-note', text: view.prepareNote }));
  if (view.status !== null) {
    const status = h('div', { class: 'env-progress' });
    if (view.progress !== undefined) status.append(progressBar(view.progress, view.status));
    status.append(h('span', { class: 'env-status', role: 'status', text: view.status }));
    if (view.showCancel) {
      const cancel = h('button', {
        type: 'button',
        'data-focus': 'env-cancel',
        text: view.cancelLabel,
      });
      cancel.addEventListener('click', () => handlers.onCancel());
      status.append(cancel);
    }
    section.append(status);
  }
  return section;
}
