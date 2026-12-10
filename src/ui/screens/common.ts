// Shared pieces of the training screens. Each screen is built once when it is entered and then
// updated in place (fixed elements are kept; only text / value / hidden change), so progress
// and playback updates never rebuild the page (same policy as the env panel, P1-a review S2).
import type { Trainer, TrainerState } from '../../app/trainer';
import type { AppMessageKey } from '../../i18n/messages';
import type { Translate, UiLang } from '../../shared/i18n/index';
import { h } from '../../shared/ui/dom';

export interface ScreenContext {
  trainer: Trainer;
  t: Translate<AppMessageKey>;
  uiLang: UiLang;
  /** ?debug: show the tuning JSON on the result screen */
  debug: boolean;
}

export interface Screen {
  readonly element: HTMLElement;
  update(state: TrainerState): void;
  /** moves focus to the screen's heading (after a screen change) */
  focus(): void;
  destroy(): void;
}

/** Sets the text only when it changed (rewriting a live region re-announces it). */
export function setText(el: Element, text: string): void {
  if (el.textContent !== text) el.textContent = text;
}

export function setHidden(el: HTMLElement, hidden: boolean): void {
  if (el.hidden !== hidden) el.hidden = hidden;
}

let ids = 0;
/** A document-unique id for label / aria references. */
export function uid(prefix: string): string {
  ids += 1;
  return `${prefix}-${ids}`;
}

/** Screen heading that can take focus when the screen is entered. */
export function screenHeading(text: string): HTMLHeadingElement {
  return h('h2', { class: 'screen-title', tabindex: '-1', text });
}

/** "AI が生成した架空の文章です" (design-speed-reading.md §3.4). */
export function fictionNotice(t: ScreenContext['t']): HTMLElement {
  return h('p', { class: 'ai-notice', text: t('ai.fictional') });
}

export function button(
  text: string,
  onClick: () => void,
  props: Partial<Record<string, string | boolean>> = {},
): HTMLButtonElement {
  const b = h('button', { type: 'button', text, ...props });
  b.addEventListener('click', onClick);
  return b;
}

/** Focus only when it is lost or inside `scope` (never steal it from elsewhere). */
export function focusWithin(scope: Element, target: HTMLElement): void {
  const a = document.activeElement;
  if (a === null || a === document.body || scope.contains(a) || !a.isConnected) target.focus();
}
