// Questions screen (design-speed-reading.md §2 / §3.2 ④): "preparing the questions" with the
// progress when reading ended first; "insufficient" lets the user recreate only the questions
// or start a new passage.

import type { TrainerState } from '../../app/trainer';
import type { Question } from '../../core/generate';
import { h } from '../../shared/ui/dom';
import { progressBar, setProgress } from '../../shared/ui/progress';
import {
  button,
  focusWithin,
  type Screen,
  type ScreenContext,
  screenHeading,
  setHidden,
  setText,
  uid,
} from './common';

export function createQuestionsScreen(ctx: ScreenContext): Screen {
  const { t, trainer } = ctx;
  const title = screenHeading(t('q.title'));
  const status = h('p', { class: 'q-status', role: 'status' });
  const hint = h('p', { class: 'hint', text: t('q.insufficientHint') });
  const bar = progressBar(t('q.waitingNoCount'));
  const regenerate = button(t('q.regenerate'), () => trainer.regenerateQuestions(), {
    class: 'primary',
    'data-focus': 'q-regenerate',
  });
  const newPassage = button(t('q.newPassage'), () => trainer.newPassage(), {
    'data-focus': 'q-new',
  });
  // "generate everything first": the questions failed before the passage was read (review S4)
  const notRead = h('p', { class: 'hint q-not-read', hidden: true, text: t('q.notReadYet') });
  const recovery = h(
    'div',
    { class: 'q-recovery' },
    hint,
    h('div', { class: 'actions' }, regenerate, newPassage),
  );
  const lead = h('p', { class: 'hint' });
  const list = h('div', { class: 'q-list' });
  const submit = h('button', {
    type: 'submit',
    class: 'primary',
    'data-focus': 'q-submit',
    text: t('q.submit'),
  });
  const form = h('form', { class: 'q-form' }, lead, list, h('div', { class: 'actions' }, submit));
  form.addEventListener('submit', (e) => {
    e.preventDefault();
    trainer.submit();
  });
  const quit = button(t('read.quit'), () => trainer.toSettings(), { 'data-focus': 'q-quit' });

  const element = h(
    'section',
    { class: 'screen screen-questions' },
    title,
    status,
    bar,
    notRead,
    recovery,
    form,
    h('div', { class: 'actions secondary' }, quit),
  );

  let builtFor: Question[] | null = null;
  let radios: HTMLInputElement[][] = [];
  let prevStatus: TrainerState['questions']['status'] | null = null;

  function build(questions: Question[]): void {
    builtFor = questions;
    setText(lead, t('q.lead', { count: questions.length }));
    radios = [];
    list.replaceChildren(
      ...questions.map((q, i) => {
        const name = uid('q');
        const inputs: HTMLInputElement[] = [];
        const fs = h(
          'fieldset',
          { class: 'question' },
          h(
            'legend',
            {},
            h('span', { class: 'q-number', text: t('q.number', { n: i + 1 }) }),
            ' ',
            q.question,
          ),
          ...q.choices.map((choice, j) => {
            const input = h('input', { type: 'radio', name, value: String(j) });
            input.addEventListener('change', () => trainer.answer(i, j));
            inputs.push(input);
            return h('label', { class: 'choice' }, input, ' ', choice);
          }),
        );
        radios.push(inputs);
        return fs;
      }),
    );
  }

  return {
    element,
    update(state: TrainerState) {
      const q = state.questions;
      const counts = { valid: q.valid, target: q.target || '–' };
      const text =
        q.status === 'waiting'
          ? q.target > 0
            ? t('q.waiting', counts)
            : t('q.waitingNoCount')
          : q.status === 'insufficient'
            ? t('q.insufficient')
            : q.status === 'error'
              ? t('q.error', { error: q.error ?? '?' })
              : '';
      setText(status, text);
      setHidden(status, text === '');
      setHidden(bar, q.status !== 'waiting');
      setProgress(bar, q.target > 0 ? q.valid / q.target : null);
      setHidden(recovery, q.status !== 'insufficient' && q.status !== 'error');
      setHidden(notRead, state.reading.elapsedMs !== null);
      setHidden(form, q.status !== 'ready');
      // questions and choices are in the passage language (review S7)
      list.lang = state.lang;
      if (q.status === 'ready' && builtFor !== q.list) build(q.list);
      q.answers.forEach((a, i) => {
        radios[i]?.forEach((r, j) => {
          const checked = a === j;
          if (r.checked !== checked) r.checked = checked;
        });
      });
      if (prevStatus !== null && prevStatus !== q.status) {
        // the buttons the user pressed may be gone: continue from the screen title
        if (q.status === 'insufficient' || q.status === 'error') focusWithin(element, regenerate);
        else focusWithin(element, title);
      }
      prevStatus = q.status;
    },
    focus() {
      // entering with "insufficient" / an error: the recovery action is the next step
      if (!recovery.hidden) regenerate.focus();
      else title.focus();
    },
    destroy() {},
  };
}
