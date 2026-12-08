// Writing-system checks (design.md §3.3: branch on the script, not on a per-language table).

const NO_SPACE_SCRIPTS = new Set([
  'Hani',
  'Hans',
  'Hant',
  'Jpan',
  'Hira',
  'Kana',
  'Thai',
  'Laoo',
  'Khmr',
  'Mymr',
  'Tibt',
]);

/** true if the language's main script separates words with spaces (design.md §3.3). */
export function usesSpaces(lang: string): boolean {
  try {
    const script = new Intl.Locale(lang).maximize().script;
    return script === undefined || !NO_SPACE_SCRIPTS.has(script);
  } catch {
    return true;
  }
}
