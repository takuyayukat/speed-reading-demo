// Reading screen (design-speed-reading.md §4.3, design.md §7): flashing-text warning before the
// start, the in-place (default) or centered RSVP display, Space / ← / ↑↓ and the same
// operations as buttons.
import type { TrainerState } from '../../app/trainer';
import { h } from '../../shared/ui/dom';
import { progressBar, setProgress } from '../../shared/ui/progress';
import { createCenterPlacement } from '../placement/center';
import { createInPlacePlacement } from '../placement/inplace';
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

  const center = createCenterPlacement();
  const inplace = createInPlacePlacement();
  // the text changes several times a second: not a live region (screen readers would flood)
  const stage = h('div', {
    class: 'read-stage',
    tabindex: '-1',
    role: 'group',
    'aria-label': t('read.display'),
  });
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

  /** "1 line" units: the lines of the in-place layout as it is laid out now */
  function measureLines(): void {
    const r = trainer.state.reading;
    if (r.placement === 'inplace' && r.lineUnits) trainer.setLines(inplace.measureLines());
  }

  function begin(): void {
    // the layout needs the player shown to be measured
    setHidden(player, false);
    measureLines();
    trainer.play();
    stage.focus();
  }

  // re-measure the lines when the text may have re-wrapped (§4.3): any size change of the passage
  // (a new width, or a new height after a text-size change; review nit 4) and loaded web fonts.
  // Unchanged lines are ignored by setLines.
  const remeasure = (): void => {
    if (trainer.state.reading.state !== 'idle') measureLines();
  };
  const resize = typeof ResizeObserver === 'function' ? new ResizeObserver(remeasure) : null;
  resize?.observe(inplace.element);
  const fonts = typeof document.fonts === 'object' ? document.fonts : null;
  fonts?.addEventListener('loadingdone', remeasure);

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

  let shown = '';
  let wasIdle = true;
  let lastState: TrainerState['reading']['state'] = 'idle';

  return {
    element,
    update(state: TrainerState) {
      const r = state.reading;
      // the passage may be in another language than the UI (glyphs, screen readers; review S7)
      passageTitle.lang = state.lang;
      stage.lang = state.lang;
      setText(passageTitle, state.passage?.title ?? '');
      setHidden(passageTitle, !state.passage?.title);
      const isCenter = r.placement === 'center';
      const el = isCenter ? center.element : inplace.element;
      if (stage.firstChild !== el) stage.replaceChildren(el);
      stage.classList.toggle('rsvp', isCenter);
      stage.classList.toggle('inplace-stage', !isCenter);
      player.classList.toggle('inplace-player', !isCenter);
      if (!isCenter) {
        inplace.render(r.layout, state.lang);
        inplace.setSurround(r.surround);
      }
      const idle = r.state === 'idle';
      setHidden(intro, !idle);
      setHidden(player, idle);
      if (idle !== wasIdle) {
        wasIdle = idle;
        if (idle) {
          shown = '';
          center.clear();
          inplace.clear();
        }
      }
      if (isCenter && r.unit) {
        const key = String(r.index);
        if (key !== shown) {
          shown = key;
          center.show(r.unit.text, r.focusLetter);
        }
      } else if (!isCenter && r.range) {
        const key = r.range.join(':');
        if (key !== shown) {
          shown = key;
          inplace.show(r.range[0], r.range[1]);
        }
        // resumed: the reader may have scrolled away while paused (review nit 5)
        if (lastState === 'paused' && r.state === 'playing') inplace.recenter();
      }
      lastState = r.state;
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
      resize?.disconnect();
      fonts?.removeEventListener('loadingdone', remeasure);
    },
  };
}
