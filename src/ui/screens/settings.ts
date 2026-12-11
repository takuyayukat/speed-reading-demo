// Settings screen (design-speed-reading.md §2 / §6): language (supported languages detected at
// run time), category, length, difficulty, placement and surroundings, display unit, speed,
// "generate everything first".

import {
  PLACEMENTS,
  type Placement,
  SURROUNDS,
  type Surround,
  UNIT_KINDS,
  UNIT_N,
  type UnitKind,
} from '../../app/settings';
import type { TrainerState } from '../../app/trainer';
import { CATEGORIES, DIFFICULTIES, LENGTHS } from '../../core/generate';
import { MAX_SPEED, MIN_SPEED, type SpeedUnit, speedUnitOf } from '../../core/timing';
import { displayName } from '../../shared/ai/languages';
import { h } from '../../shared/ui/dom';
import { type Screen, type ScreenContext, screenHeading, setHidden, setText, uid } from './common';

function field(label: string, control: HTMLElement, hint?: HTMLElement): HTMLElement {
  const id = control.id || uid('f');
  control.id = id;
  if (hint) {
    hint.id = uid('hint');
    control.setAttribute('aria-describedby', hint.id);
  }
  return h('div', { class: 'field' }, h('label', { for: id, text: label }), control, hint);
}

function select(options: { value: string; label: string }[]): HTMLSelectElement {
  const el = h('select');
  setOptions(el, options);
  return el;
}

function setOptions(el: HTMLSelectElement, options: { value: string; label: string }[]): void {
  el.replaceChildren(...options.map((o) => h('option', { value: o.value, text: o.label })));
}

function setValue(el: HTMLSelectElement | HTMLInputElement, value: string): void {
  // never overwrite what the user is typing
  if (el.value !== value && document.activeElement !== el) el.value = value;
}

export function createSettingsScreen(ctx: ScreenContext): Screen {
  const { t, trainer } = ctx;
  let latest: TrainerState = trainer.state;

  const title = screenHeading(t('settings.title'));
  const notice = h('p', { class: 'notice', role: 'status' });

  const lang = select([]);
  const langNote = h('p', { class: 'hint', text: t('settings.langChecking') });
  const category = select(CATEGORIES.map((c) => ({ value: c, label: t(`category.${c}`) })));
  const length = select(LENGTHS.map((l) => ({ value: l, label: t(`length.${l}`) })));
  const difficulty = select(DIFFICULTIES.map((d) => ({ value: d, label: t(`difficulty.${d}`) })));
  const placement = select(PLACEMENTS.map((p) => ({ value: p, label: t(`placement.${p}`) })));
  const surround = select(SURROUNDS.map((s) => ({ value: s, label: t(`surround.${s}`) })));
  const surroundHint = h('p', { class: 'hint', text: t('settings.surroundHint') });
  const unitKind = select(UNIT_KINDS.map((k) => ({ value: k, label: t(`unit.${k}`) })));
  const lineOption = unitKind.querySelector<HTMLOptionElement>('option[value="line"]');
  const unitN = h('input', { type: 'number', step: '1', inputmode: 'numeric' });
  const speed = h('input', { type: 'number', step: '10', inputmode: 'numeric' });
  const speedLabel = h('label');
  const speedHint = h('p', { class: 'hint' });
  speed.id = uid('speed');
  speedHint.id = uid('hint');
  speedLabel.htmlFor = speed.id;
  speed.setAttribute('aria-describedby', speedHint.id);
  const allFirst = h('input', { type: 'checkbox' });
  allFirst.id = uid('all-first');
  const allFirstHint = h('p', { class: 'hint', text: t('settings.generateAllFirstHint') });
  allFirstHint.id = uid('hint');
  allFirst.setAttribute('aria-describedby', allFirstHint.id);
  const start = h('button', {
    type: 'submit',
    class: 'primary',
    'data-focus': 'start',
    text: t('settings.start'),
  });

  const form = h(
    'form',
    { class: 'settings-form' },
    field(t('settings.lang'), lang, langNote),
    field(t('settings.category'), category),
    field(t('settings.length'), length),
    field(t('settings.difficulty'), difficulty),
    h(
      'div',
      { class: 'field-row' },
      field(t('settings.placement'), placement),
      field(t('settings.surround'), surround, surroundHint),
    ),
    h(
      'div',
      { class: 'field-row' },
      field(t('settings.unit'), unitKind),
      field(t('settings.unitN'), unitN),
    ),
    h('div', { class: 'field' }, speedLabel, speed, speedHint),
    h(
      'div',
      { class: 'field check' },
      allFirst,
      h('label', { for: allFirst.id, text: t('settings.generateAllFirst') }),
      allFirstHint,
    ),
    h('div', { class: 'actions' }, start),
  );

  const element = h('section', { class: 'screen screen-settings' }, title, notice, form);

  const speedUnit = (): SpeedUnit => speedUnitOf(latest.settings.lang ?? 'en');

  lang.addEventListener('change', () => trainer.updateSettings({ lang: lang.value }));
  category.addEventListener('change', () =>
    trainer.updateSettings({ category: category.value as TrainerState['settings']['category'] }),
  );
  length.addEventListener('change', () =>
    trainer.updateSettings({ length: length.value as TrainerState['settings']['length'] }),
  );
  difficulty.addEventListener('change', () =>
    trainer.updateSettings({
      difficulty: difficulty.value as TrainerState['settings']['difficulty'],
    }),
  );
  placement.addEventListener('change', () =>
    trainer.updateSettings({ placement: placement.value as Placement }),
  );
  surround.addEventListener('change', () =>
    trainer.updateSettings({ surround: surround.value as Surround }),
  );
  unitKind.addEventListener('change', () => {
    const kind = unitKind.value as UnitKind;
    trainer.updateSettings({ unit: { kind, n: UNIT_N[kind].default } });
  });
  unitN.addEventListener('change', () => {
    trainer.updateSettings({ unit: { kind: latest.settings.unit.kind, n: unitN.valueAsNumber } });
    unitN.value = String(trainer.state.settings.unit.n);
  });
  speed.addEventListener('change', () => {
    const value = speed.valueAsNumber;
    if (Number.isNaN(value)) return;
    trainer.updateSettings({ speed: { ...latest.settings.speed, [speedUnit()]: value } });
    speed.value = String(trainer.state.settings.speed[speedUnit()]);
  });
  allFirst.addEventListener('change', () =>
    trainer.updateSettings({ generateAllFirst: allFirst.checked }),
  );
  form.addEventListener('submit', (e) => {
    e.preventDefault();
    // a value typed but not yet committed with Enter / blur
    unitN.dispatchEvent(new Event('change'));
    speed.dispatchEvent(new Event('change'));
    trainer.start();
  });

  let langKey = '';

  return {
    element,
    update(state) {
      latest = state;
      const s = state.settings;

      const n = state.notice;
      setText(
        notice,
        n === null
          ? ''
          : n.kind === 'aborted'
            ? t('settings.aborted')
            : t('settings.error', { error: n.error }),
      );
      setHidden(notice, n === null);

      const langs = state.languages ?? [];
      const key = JSON.stringify([langs, ctx.uiLang]);
      if (key !== langKey) {
        langKey = key;
        setOptions(
          lang,
          langs.map((l) => ({ value: l, label: displayName(l, ctx.uiLang) })),
        );
      }
      setHidden(langNote, langs.length > 0);
      lang.disabled = langs.length === 0;
      if (s.lang) setValue(lang, s.lang);
      setValue(category, s.category);
      setValue(length, s.length);
      setValue(difficulty, s.difficulty);
      setValue(placement, s.placement);
      setValue(surround, s.surround);
      const inPlace = s.placement === 'inplace';
      // the surroundings and "1 line" need the in-place layout
      surround.disabled = !inPlace;
      if (lineOption) lineOption.disabled = !inPlace;
      setValue(unitKind, s.unit.kind);
      const range = UNIT_N[s.unit.kind];
      unitN.min = String(range.min);
      unitN.max = String(range.max);
      unitN.disabled = s.unit.kind === 'line';
      setValue(unitN, String(s.unit.n));
      const su = speedUnit();
      setText(speedLabel, t('settings.speed', { unit: t(`speed.${su}`) }));
      setText(speedHint, t('settings.speedHint', { min: MIN_SPEED[su], max: MAX_SPEED[su] }));
      speed.min = String(MIN_SPEED[su]);
      speed.max = String(MAX_SPEED[su]);
      setValue(speed, String(s.speed[su]));
      if (allFirst.checked !== s.generateAllFirst) allFirst.checked = s.generateAllFirst;
      start.disabled = langs.length === 0;
    },
    focus() {
      title.focus();
    },
    destroy() {},
  };
}
