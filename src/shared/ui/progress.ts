// Download progress bar (design.md §5.3 shared/ui/progress).
import { h } from './dom';

/**
 * A <progress> with a fixed accessible name. The percentage is carried by the value itself, so
 * the label must not repeat it (screen readers would read it twice).
 */
export function progressBar(label: string): HTMLProgressElement {
  return h('progress', { class: 'progress', max: '1', 'aria-label': label });
}

/** 0..1 for a determinate bar, null for an indeterminate one. */
export function setProgress(bar: HTMLProgressElement, value: number | null): void {
  if (value === null) bar.removeAttribute('value');
  else bar.value = Math.min(1, Math.max(0, value));
}
