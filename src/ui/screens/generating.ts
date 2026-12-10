// Generating screen (design-speed-reading.md §2, design.md §7): the steps (passage -> questions
// -> check), the title and the length so far, and a cancel button. The passage text itself is not
// shown: the reader would read it before speed reading (user decision 2026-12-10, review S3).
// Only ?debug shows the streamed text.
import type { GenerationStep, TrainerState } from '../../app/trainer';
import { h } from '../../shared/ui/dom';
import { progressBar, setProgress } from '../../shared/ui/progress';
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

/** ?debug only: the streamed passage, updated in place (paragraph nodes are kept). */
function createPreview(ctx: ScreenContext) {
  const title = h('h4', { class: 'preview-title' });
  const body = h('div', { class: 'preview-body' });
  const element = h(
    'section',
    { class: 'gen-preview', 'aria-label': ctx.t('gen.preview') },
    h('p', { class: 'hint', text: ctx.t('gen.preview') }),
    title,
    body,
  );
  return {
    element,
    update(state: TrainerState) {
      const p = state.generation.partial;
      setHidden(element, p === null);
      title.lang = state.lang;
      body.lang = state.lang;
      setText(title, p?.title ?? '');
      const paragraphs = p?.paragraphs ?? [];
      while (body.children.length > paragraphs.length) body.lastElementChild?.remove();
      paragraphs.forEach((text, i) => {
        setText(body.children[i] ?? body.appendChild(h('p')), text);
      });
    },
  };
}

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

  const passageTitle = h('h3', { class: 'gen-title' });
  const lengthText = h('span', { class: 'gen-progress' });
  const bar = progressBar(t('gen.progressLabel'));
  const progress = h(
    'div',
    { class: 'gen-length', hidden: true },
    passageTitle,
    h('div', { class: 'gen-length-row' }, bar, lengthText),
    h('p', { class: 'hint', text: t('gen.hidden') }),
  );
  const preview = ctx.debug ? createPreview(ctx) : null;

  const cancel = button(t('gen.cancel'), () => trainer.cancel(), { 'data-focus': 'gen-cancel' });

  const element = h(
    'section',
    { class: 'screen screen-generating' },
    title,
    fictionNotice(t),
    status,
    retries,
    stepList,
    progress,
    preview?.element,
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

      // title and length only (not the text)
      const p = g.progress;
      setHidden(progress, p === null);
      passageTitle.lang = state.lang;
      setText(passageTitle, g.partial?.title ?? '');
      setHidden(passageTitle, !g.partial?.title);
      if (p) {
        setProgress(bar, p.target > 0 ? Math.min(1, p.count / p.target) : null);
        setText(
          lengthText,
          t('gen.progress', {
            count: p.count,
            target: p.target,
            unit: t(`gen.unit.${p.unit}`),
            paragraphs: p.paragraphs,
          }),
        );
      }

      preview?.update(state);
    },
    focus() {
      // the cancel button is the only action here
      cancel.focus();
    },
    destroy() {},
  };
}
