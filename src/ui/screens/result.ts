// Result screen (design-speed-reading.md §5): measured speed, accuracy, effective speed, each
// answer and its evidence highlighted in the passage; again / next. ?debug adds the tuning JSON.
import { highlightSegments } from '../../app/evidence';
import type { TrainerState } from '../../app/trainer';
import { h } from '../../shared/ui/dom';
import {
  button,
  fictionNotice,
  type Screen,
  type ScreenContext,
  screenHeading,
  setText,
} from './common';

function debugSection(ctx: ScreenContext): HTMLElement {
  const { t, trainer } = ctx;
  const json = JSON.stringify(trainer.debugInfo(), null, 2);
  const pre = h('pre', { class: 'debug-json', tabindex: '0', text: json });
  const status = h('span', { class: 'hint', role: 'status' });
  const copy = button(
    t('debug.copy'),
    () => {
      navigator.clipboard.writeText(json).then(
        () => setText(status, t('debug.copied')),
        () => {
          setText(status, t('debug.copyFailed'));
          const range = document.createRange();
          range.selectNodeContents(pre);
          const sel = window.getSelection();
          sel?.removeAllRanges();
          sel?.addRange(range);
        },
      );
    },
    { 'data-focus': 'debug-copy' },
  );
  return h(
    'section',
    { class: 'debug' },
    h('h3', { text: t('debug.title') }),
    h('div', { class: 'actions' }, copy, status),
    pre,
  );
}

export function createResultScreen(ctx: ScreenContext): Screen {
  const { t, trainer } = ctx;
  const state = trainer.state;
  const title = screenHeading(t('result.title'));
  const r = state.result;
  const unit = t(`speed.${state.reading.speedUnit}`);

  const summary = h('dl', { class: 'result-summary' });
  if (r) {
    summary.append(
      h('dt', { text: t('result.speed') }),
      h('dd', { text: t('result.speedValue', { speed: r.measuredSpeed, unit }) }),
      h('dt', { text: t('result.accuracy') }),
      h('dd', {
        text: t('result.accuracyValue', {
          percent: Math.round(r.accuracy * 100),
          correct: r.correctCount,
          total: r.total,
        }),
      }),
      h('dt', { text: t('result.effective') }),
      h('dd', {
        class: 'effective',
        text: t('result.speedValue', { speed: r.effectiveSpeed, unit }),
      }),
    );
  }

  const questions = state.questions.list;
  const answers = h(
    'ol',
    { class: 'result-answers' },
    ...questions.map((q, i) => {
      const chosen = state.questions.answers[i] ?? null;
      const ok = chosen === q.answerIndex;
      return h(
        'li',
        { class: ok ? 'ok' : 'ng' },
        h(
          'p',
          { class: 'q-text' },
          h('strong', { text: t(ok ? 'result.correct' : 'result.wrong') }),
          ' ',
          h('span', { lang: state.lang, text: q.question }),
        ),
        h('p', {
          text: t('result.yourAnswer', {
            answer: chosen === null ? t('result.noAnswer') : (q.choices[chosen] ?? '?'),
          }),
        }),
        ok
          ? null
          : h('p', { text: t('result.rightAnswer', { answer: q.choices[q.answerIndex] ?? '?' }) }),
        h('p', { class: 'evidence', text: t('result.evidence', { evidence: q.evidence }) }),
      );
    }),
  );

  const paragraphs = state.passage?.paragraphs ?? [];
  const segments = highlightSegments(
    paragraphs,
    questions.map((q) => q.evidence),
    state.lang,
  );
  const passage = h(
    'article',
    { class: 'result-passage', lang: state.lang },
    h('h4', { text: state.passage?.title ?? '' }),
    ...segments.map((segs) =>
      h(
        'p',
        {},
        ...segs.map((s) =>
          s.marks.length === 0
            ? s.text
            : h(
                'mark',
                {},
                s.text,
                // once per evidence, at its end (overlapping evidence would repeat it)
                s.labels.length > 0
                  ? h('sup', {
                      class: 'mark-label',
                      text: s.labels.map((q) => `Q${q + 1}`).join(','),
                    })
                  : null,
              ),
        ),
      ),
    ),
  );

  const again = button(t('result.again'), () => trainer.readAgain(), {
    class: 'primary',
    'data-focus': 'result-again',
  });
  const next = button(t('result.next'), () => trainer.newPassage(), {
    'data-focus': 'result-next',
  });
  const change = button(t('result.settings'), () => trainer.toSettings(), {
    'data-focus': 'result-settings',
  });

  const element = h(
    'section',
    { class: 'screen screen-result' },
    title,
    state.reread ? h('p', { class: 'result-reread notice', text: t('result.reread') }) : null,
    summary,
    h('div', { class: 'actions' }, again, next, change),
    h('h3', { text: t('result.answers') }),
    answers,
    h('h3', { text: t('result.passage') }),
    fictionNotice(t),
    passage,
    ctx.debug ? debugSection(ctx) : null,
  );

  return {
    element,
    update(_state: TrainerState) {
      // the result does not change while it is shown
    },
    focus() {
      title.focus();
    },
    destroy() {},
  };
}
