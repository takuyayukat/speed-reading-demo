// In-place placement (design-speed-reading.md §4.3, user decision 2026-12-11; the default): the
// passage is laid out normally, paragraph by paragraph, with one span per unit. The current unit
// is shown in the normal text colour (no background band); the rest is dimmed or invisible (the
// layout is kept), read and unread alike. Text is set via textContent only.
import type { DisplayUnit } from '../../core/segment';
import { usesSpaces } from '../../shared/text/script';
import { h } from '../../shared/ui/dom';
import { lineStarts, scrollTarget } from './lines';

export type SurroundMode = 'dim' | 'hidden';

export interface InPlacePlacement {
  readonly element: HTMLElement;
  /** Lays out the units (one span each); does nothing if they are the same array as before. */
  render(units: readonly DisplayUnit[], lang: string): void;
  setSurround(mode: SurroundMode): void;
  /** Emphasizes the spans [start, end) and scrolls their line to about 1/3 of the viewport. */
  show(start: number, end: number): void;
  /** Scrolls the current line back to about 1/3 (on resume: the reader may have scrolled away). */
  recenter(): void;
  clear(): void;
  /** First span index of each rendered line (for "1 line" units; needs the element shown). */
  measureLines(): number[];
}

/** Zero-width space: a line break opportunity between units of no-space languages. */
const BREAK = '​';

const reducedMotion = (): boolean =>
  typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches;

export function createInPlacePlacement(): InPlacePlacement {
  const element = h('div', { class: 'inplace surround-dim' });
  let rendered: readonly DisplayUnit[] | null = null;
  let spans: HTMLSpanElement[] = [];
  let current: HTMLSpanElement[] = [];
  /** top of the line last scrolled to (document coordinates) */
  let scrolledTop: number | null = null;

  function scrollTo(span: HTMLElement): void {
    const top = span.getBoundingClientRect().top;
    const docTop = top + window.scrollY;
    // only when the line changes (not on every unit of the same line)
    if (scrolledTop !== null && Math.abs(docTop - scrolledTop) < 2) return;
    scrolledTop = docTop;
    const y = scrollTarget({ top, scrollY: window.scrollY, viewport: window.innerHeight });
    if (Math.abs(y - window.scrollY) < 1) return;
    window.scrollTo({ top: y, behavior: reducedMotion() ? 'auto' : 'smooth' });
  }

  return {
    element,
    render(units, lang) {
      if (units === rendered) return;
      rendered = units;
      // no-space languages: the CSS keeps a phrase on one line (word-break: keep-all), so a
      // zero-width space between the units is where a line may break (review S1). As text, not
      // <wbr>: the passage is built with textContent only.
      const sep = usesSpaces(lang) ? ' ' : BREAK;
      const paragraphs: HTMLParagraphElement[] = [];
      spans = units.map((u, i) => {
        const span = h('span', { class: 'iu', text: u.text });
        let p = paragraphs[u.paragraphIndex];
        if (!p) {
          p = h('p');
          paragraphs[u.paragraphIndex] = p;
        } else if (i > 0) {
          p.append(sep);
        }
        p.append(span);
        return span;
      });
      element.replaceChildren(...paragraphs.filter((p) => p !== undefined));
      current = [];
      scrolledTop = null;
    },
    setSurround(mode) {
      element.classList.toggle('surround-dim', mode === 'dim');
      element.classList.toggle('surround-hidden', mode === 'hidden');
    },
    show(start, end) {
      for (const s of current) s.classList.remove('current');
      current = spans.slice(start, end);
      for (const s of current) s.classList.add('current');
      const first = current[0];
      if (first) scrollTo(first);
    },
    recenter() {
      scrolledTop = null;
      const first = current[0];
      if (first) scrollTo(first);
    },
    clear() {
      for (const s of current) s.classList.remove('current');
      current = [];
      scrolledTop = null;
    },
    measureLines() {
      return lineStarts(
        spans.map((s, i) => ({
          top: s.getClientRects()[0]?.top ?? null,
          paragraph: rendered?.[i]?.paragraphIndex ?? 0,
        })),
      );
    },
  };
}
