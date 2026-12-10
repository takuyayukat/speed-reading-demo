// Shows the screen of the current trainer state. A screen is built only when the screen changes
// (or the UI language changes); everything else updates it in place.
import type { ScreenName, TrainerState } from '../app/trainer';
import { h } from '../shared/ui/dom';
import type { Screen, ScreenContext } from './screens/common';
import { createGeneratingScreen } from './screens/generating';
import { createQuestionsScreen } from './screens/questions';
import { createReadingScreen } from './screens/reading';
import { createResultScreen } from './screens/result';
import { createSettingsScreen } from './screens/settings';

const FACTORIES: Record<ScreenName, (ctx: ScreenContext) => Screen> = {
  settings: createSettingsScreen,
  generating: createGeneratingScreen,
  reading: createReadingScreen,
  questions: createQuestionsScreen,
  result: createResultScreen,
};

export interface FlowView {
  readonly element: HTMLElement;
  update(state: TrainerState): void;
  destroy(): void;
}

export function createFlowView(ctx: ScreenContext): FlowView {
  const element = h('div', { class: 'flow' });
  let current: { name: ScreenName; screen: Screen } | null = null;

  return {
    element,
    update(state) {
      if (current?.name !== state.screen) {
        const first = current === null;
        current?.screen.destroy();
        const screen = FACTORIES[state.screen](ctx);
        current = { name: state.screen, screen };
        element.dataset.screen = state.screen;
        element.replaceChildren(screen.element);
        screen.update(state);
        // a new screen: continue from its heading / main action (not on the first render,
        // where the user has not done anything yet, nor after a UI language switch)
        if (!first) screen.focus();
        return;
      }
      current.screen.update(state);
    },
    destroy() {
      current?.screen.destroy();
      current = null;
    },
  };
}
