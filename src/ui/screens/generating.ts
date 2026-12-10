// Generating screen (design-speed-reading.md §2, design.md §7): the passage streams in, the
// steps (passage -> questions -> check) are shown, and generation can be cancelled.
import type { GenerationStep, TrainerState } from '../../app/trainer';
import { h } from '../../shared/ui/dom';
import {
  button,
  fictionNotice,
  type Screen,
  type ScreenContext,
  screenHeading,
  setHidden,
  setText,
} from './common';

const STEPS: GenerationStep[] = ['passage', 'questions', 'verify'];

export function createGeneratingScreen(ctx: ScreenContext): Screen {
  const { t, trainer } = ctx;
  const title = screenHeading(t('gen.title'));
  const status = h('p', { class: 'gen-status', role: 'status' });
  const retries = h('p', { class: 'hint', hidden: true });

  const stepItems = STEPS.map((step) => {
    const state = h('span', { class: 'step-state' });
    const li = h('li', {}, h('span', { text: t(`gen.stepName.${step}`) }), ' — ', state);
    return { step, li, state };
  });
  const stepList = h(
    'ol',
    { class: 'gen-steps', 'aria-label': t('gen.steps') },
    ...stepItems.map((s) => s.li),
  );

  const previewTitle = h('h4', { class: 'preview-title' });
  const previewBody = h('div', { class: 'preview-body' });
  const preview = h(
    'section',
    { class: 'gen-preview', 'aria-label': t('gen.preview') },
    previewTitle,
    previewBody,
  );

  const cancel = button(t('gen.cancel'), () => trainer.cancel(), { 'data-focus': 'gen-cancel' });

  const element = h(
    'section',
    { class: 'screen screen-generating' },
    title,
    fictionNotice(t),
    status,
    retries,
    stepList,
    preview,
    h('div', { class: 'actions' }, cancel),
  );

  return {
    element,
    update(state: TrainerState) {
      const g = state.generation;
      const counts = { valid: g.valid, target: g.target || '–' };
      setText(status, t(`gen.step.${g.step}`, counts));
      setHidden(retries, g.retries === 0);
      setText(retries, t('gen.retries', { count: g.retries }));

      // the question steps run in the background while reading unless "generate first" is on
      setHidden(stepList, !g.generateAllFirst);
      const current = STEPS.indexOf(g.step);
      for (const [i, item] of stepItems.entries()) {
        const key = i < current ? 'done' : i === current ? 'active' : 'pending';
        setText(item.state, t(`gen.state.${key}`));
        item.li.dataset.state = key;
      }

      // streamed passage: keep the paragraph nodes, change only their text
      const p = g.partial;
      setHidden(preview, p === null);
      setText(previewTitle, p?.title ?? '');
      const paragraphs = p?.paragraphs ?? [];
      while (previewBody.children.length > paragraphs.length)
        previewBody.lastElementChild?.remove();
      paragraphs.forEach((text, i) => {
        const el = previewBody.children[i] ?? previewBody.appendChild(h('p'));
        setText(el, text);
      });
    },
    focus() {
      // the cancel button is the only action here
      cancel.focus();
    },
    destroy() {},
  };
}
