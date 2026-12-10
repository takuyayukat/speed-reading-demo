// Centered placement (RSVP, design-speed-reading.md §4.3): one element whose text is replaced.
// With a focus letter, the word is split into left / focus / right spans in a 1fr-auto-1fr grid,
// so the focus letter always sits at the same x position (the centre).
import { h } from '../../shared/ui/dom';
import { splitAtFocus } from './focus';

export interface CenterPlacement {
  readonly element: HTMLElement;
  show(text: string, focusLetter: boolean): void;
  clear(): void;
}

export function createCenterPlacement(): CenterPlacement {
  const left = h('span', { class: 'rsvp-left' });
  const focus = h('span', { class: 'rsvp-focus' });
  const right = h('span', { class: 'rsvp-right' });
  const element = h('div', { class: 'rsvp-line' }, left, focus, right);
  const set = (l: string, f: string, r: string): void => {
    left.textContent = l;
    focus.textContent = f;
    right.textContent = r;
  };
  return {
    element,
    show(text, focusLetter) {
      element.classList.toggle('with-focus', focusLetter);
      if (focusLetter) {
        const p = splitAtFocus(text);
        set(p.left, p.focus, p.right);
      } else {
        set('', text, '');
      }
    },
    clear() {
      set('', '', '');
    },
  };
}
