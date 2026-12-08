// UI text dictionaries (design.md §7: ja / en, plain key -> string tables).

export const UI_LANGS = ['ja', 'en'] as const;
export type UiLang = (typeof UI_LANGS)[number];

export type Vars = Readonly<Record<string, string | number>>;

export function isUiLang(v: unknown): v is UiLang {
  return typeof v === 'string' && (UI_LANGS as readonly string[]).includes(v);
}

/** Stored choice if valid, else the default (Japanese UI is the default, design.md §7). */
export function resolveUiLang(stored: string | null | undefined, fallback: UiLang = 'ja'): UiLang {
  return isUiLang(stored) ? stored : fallback;
}

/** Replaces {name} placeholders; unknown placeholders are left as they are. */
export function format(template: string, vars?: Vars): string {
  if (!vars) return template;
  return template.replace(/\{(\w+)\}/g, (m, name: string) =>
    Object.hasOwn(vars, name) ? String(vars[name]) : m,
  );
}

export type Translate<K extends string> = (key: K, vars?: Vars) => string;

export function createTranslate<K extends string>(dict: Readonly<Record<K, string>>): Translate<K> {
  return (key, vars) => format(dict[key], vars);
}

/** Keys present in only one of the two dictionaries (for parity tests). */
export function keyDiff(a: object, b: object): string[] {
  const ka = Object.keys(a);
  const kb = Object.keys(b);
  return [...ka.filter((k) => !kb.includes(k)), ...kb.filter((k) => !ka.includes(k))];
}
