// Reading screen (design-speed-reading.md §4.3, design.md §7): flashing-text warning before the
// start, centered RSVP display, Space / ← / ↑↓ and the same operations as buttons.
import type { TrainerState } from '../../app/trainer';
import { h } from '../../shared/ui/dom';
import { progressBar, setProgress } from '../../shared/ui/progress';
import { createCenterPlacement } from '../placement/center';
import {
  button,
  fictionNotice,
  type Screen,
  type ScreenContext,
  screenHeading,
  setHidden,
  setText,
} from './common';

/** Keys of the reading screen (design §4.3). */
const KEYS = new Set([' ', 'ArrowLeft', 'ArrowUp', 'ArrowDown']);

const isTyping = (target: EventTarget | null): boolean =>
  target instanceof HTMLElement &&
  (target.isContentEditable || ['INPUT', 'SELECT', 'TEXTAREA'].includes(target.tagName));

export function createReadingScreen(ctx: ScreenContext): Screen {
  const { t, trainer } = ctx;
  const title = screenHeading(t('read.title'));
  const passageTitle = h('h3', { class: 'passage-title' });

  const start = button(t('read.start'), () => begin(), {
    class: 'primary',
    'data-focus': 'read-start',
  });
  const intro = h(
    'div',
    { class: 'read-intro' },
    h('p', { class: 'warning', role: 'note', text: t('read.warning') }),
    h('p', { class: 'hint', text: t('read.keys') }),
    h('div', { class: 'actions' }, start),
  );

  const placement = createCenterPlacement();
  // the text changes several times a second: not a live region (screen readers would flood)
  const stage = h(
    'div',
    { class: 'rsvp', tabindex: '-1', role: 'group', 'aria-label': t('read.display') },
    placement.element,
  );
  const stateText = h('p', { class: 'read-state', role: 'status' });
  const bar = progressBar(t('read.position'));
  const toggle = button(t('read.pause'), () => trainer.togglePause(), {
    'data-focus': 'read-toggle',
  });
  const back = button(t('read.back'), () => trainer.back(), { 'data-focus': 'read-back' });
  const slower = button(t('read.slower'), () => trainer.adjustSpeed(-1), {
    'aria-label': t('read.slowerLabel'),
    'data-focus': 'read-slower',
  });
  const faster = button(t('read.faster'), () => trainer.adjustSpeed(1), {
    'aria-label': t('read.fasterLabel'),
    'data-focus': 'read-faster',
  });
  const speed = h('span', { class: 'read-speed', role: 'status' });
  const controls = h(
    'div',
    { class: 'read-controls' },
    h('div', { class: 'actions' }, toggle, back, slower, faster, speed),
    bar,
    h('p', { class: 'hint', text: t('read.keys') }),
  );
  const player = h('div', { class: 'read-player', hidden: true }, stage, stateText, controls);
  const quit = button(t('read.quit'), () => trainer.toSettings(), { 'data-focus': 'read-quit' });

  const element = h(
    'section',
    { class: 'screen screen-reading' },
    title,
    passageTitle,
    fictionNotice(t),
    intro,
    player,
    h('div', { class: 'actions secondary' }, quit),
  );

  function begin(): void {
    trainer.play();
    stage.focus();
  }

  const onKeyDown = (e: KeyboardEvent): void => {
    if (trainer.state.screen !== 'reading' || e.altKey || e.ctrlKey || e.metaKey) return;
    if (isTyping(e.target)) return;
    const idle = trainer.state.reading.state === 'idle';
    if (KEYS.has(e.key) && e.repeat) {
      // a held key repeats: Space would toggle many times, ↑ would jump to the limit (review S8)
      e.preventDefault();
      return;
    }
    switch (e.key) {
      case ' ':
        // also when a control button has focus: Space always means pause / resume here
        if (idle) begin();
        else trainer.togglePause();
        break;
      case 'ArrowLeft':
        trainer.back();
        break;
      case 'ArrowUp':
        trainer.adjustSpeed(1);
        break;
      case 'ArrowDown':
        trainer.adjustSpeed(-1);
        break;
      default:
        return;
    }
    e.preventDefault();
  };
  // a button's own Space activation happens on keyup: suppress it (handled on keydown)
  const onKeyUp = (e: KeyboardEvent): void => {
    if (e.key === ' ' && e.target instanceof HTMLButtonElement && element.contains(e.target)) {
      e.preventDefault();
    }
  };
  document.addEventListener('keydown', onKeyDown);
  document.addEventListener('keyup', onKeyUp);

  let shown = -1;
  let wasIdle = true;

  return {
    element,
    update(state: TrainerState) {
      const r = state.reading;
      // the passage may be in another language than the UI (glyphs, screen readers; review S7)
      passageTitle.lang = state.lang;
      stage.lang = state.lang;
      setText(passageTitle, state.passage?.title ?? '');
      setHidden(passageTitle, !state.passage?.title);
      const idle = r.state === 'idle';
      setHidden(intro, !idle);
      setHidden(player, idle);
      if (idle !== wasIdle) {
        wasIdle = idle;
        if (idle) {
          shown = -1;
          placement.clear();
        }
      }
      if (r.unit && r.index !== shown) {
        shown = r.index;
        placement.show(r.unit.text, r.focusLetter);
      }
      const paused = r.state === 'paused';
      stage.classList.toggle('paused', paused);
      setText(toggle, paused ? t('read.resume') : t('read.pause'));
      setText(stateText, paused ? t('read.paused') : '');
      setText(speed, t('read.speed', { speed: r.speed, unit: t(`speed.${r.speedUnit}`) }));
      setProgress(bar, r.total > 0 ? (r.index + 1) / r.total : 0);
    },
    focus() {
      if (trainer.state.reading.state === 'idle') start.focus();
      else stage.focus();
    },
    destroy() {
      document.removeEventListener('keydown', onKeyDown);
      document.removeEventListener('keyup', onKeyUp);
    },
  };
}
