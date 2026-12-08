// Download progress bar (design.md §5.3 shared/ui/progress).
import { h } from './dom';

/** A <progress>: value 0..1 for a determinate bar, null for an indeterminate one. */
export function progressBar(value: number | null, label: string): HTMLProgressElement {
  const bar = h('progress', { class: 'progress', max: '1', 'aria-label': label });
  if (value !== null) bar.value = Math.min(1, Math.max(0, value));
  return bar;
}
