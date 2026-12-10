// Output post-processing for generated passages and questions (design-speed-reading.md §3.5):
// trailing garbage removal and foreign-script detection (PoC 2026-12-08 saw " [" at the end,
// romanized glosses in Japanese titles and Korean mixed into Japanese questions).

/**
 * Trailing characters that never end a sentence: openers, dashes, separators and the stray
 * symbols seen in the PoC. Symbols that can end a value (℃ ° ㎞ % + €) are not included, and
 * initial quotes (Pi) are not either: German closes with “ (U+201C, a Pi character).
 */
const TRAILING_JUNK = /[\s\p{Ps}\p{Pd}\p{Pc}*#,、，;；:：/\\|~]+$/u;
/** A quote standing alone at the end after a space (an opening quote with nothing after it). */
const DANGLING_QUOTE = /\s["'\p{Pi}]+$/u;
const OPENER = /\p{Ps}/u;
/** Pi / Pf close too: German „…“ opens with a Ps character and closes with a Pi one. */
const CLOSER = /[\p{Pe}\p{Pi}\p{Pf}]/u;
const TERMINATOR = /[.!?。！？…]/u;

/**
 * Position of the outermost bracket that is never closed, or -1. Closers pop the innermost
 * opener regardless of their shape (the model rarely mixes bracket kinds).
 */
function unclosedOpener(text: string): number {
  const stack: number[] = [];
  let i = 0;
  for (const ch of text) {
    if (OPENER.test(ch)) stack.push(i);
    else if (CLOSER.test(ch)) stack.pop();
    i += ch.length;
  }
  return stack[0] ?? -1;
}

/**
 * Removes trailing garbage: symbol-only fragments, dangling openers and an unclosed bracket that
 * starts after the last complete sentence. Text in the middle is never changed.
 */
export function cleanOutput(text: string, _lang: string): string {
  let t = text.trim();
  for (;;) {
    const before = t;
    t = t.replace(TRAILING_JUNK, '').replace(DANGLING_QUOTE, '').trimEnd();
    const open = unclosedOpener(t);
    if (open > 0) {
      const head = t.slice(0, open);
      const tail = t.slice(open);
      // cut only an unfinished fragment after the last sentence, never the whole text
      if (TERMINATOR.test(head) && !TERMINATOR.test(tail)) t = head.trimEnd();
    }
    if (t === before) return t;
  }
}

function mainScript(lang: string): string | undefined {
  try {
    return new Intl.Locale(lang).maximize().script;
  } catch {
    return undefined;
  }
}

/** Unicode Script values (ISO 15924 codes usable in \p{Script=...}) allowed for a script. */
function allowedScripts(script: string | undefined): string[] {
  switch (script) {
    case 'Jpan':
      return ['Hani', 'Hira', 'Kana'];
    case 'Kore':
      return ['Hang', 'Hani'];
    case 'Hans':
    case 'Hant':
    case 'Hani':
      return ['Hani', 'Bopo'];
    case undefined:
      return [];
    default:
      return [script];
  }
}

const allowedCache = new Map<string, RegExp>();

/**
 * Letters allowed in `lang`: its main script(s), Latin (names, acronyms), Greek (symbols such as
 * Ω or β, common in fictional science) and Common/Inherited.
 */
function allowedLetters(lang: string): RegExp {
  const cached = allowedCache.get(lang);
  if (cached) return cached;
  const scripts = ['Latn', 'Grek', 'Zyyy', 'Zinh'];
  for (const s of allowedScripts(mainScript(lang))) {
    try {
      new RegExp(`\\p{Script=${s}}`, 'u');
      scripts.push(s);
    } catch {
      // a script code that is not a Unicode Script value: fall back to Latin only
    }
  }
  const re = new RegExp(`[${scripts.map((s) => `\\p{Script=${s}}`).join('')}]`, 'u');
  allowedCache.set(lang, re);
  return re;
}

/**
 * true if `text` has letters from a writing system the language does not use (e.g. Hangul in
 * Japanese). Latin letters are always allowed (names, units, acronyms such as "AI"), and so are
 * Greek letters (symbols such as "β rays").
 */
export function hasForeignScript(text: string, lang: string): boolean {
  const allowed = allowedLetters(lang);
  for (const ch of text) if (/\p{L}/u.test(ch) && !allowed.test(ch)) return true;
  return false;
}

/** cleanOutput + drops a romanized gloss such as "星の庭 (Hoshi no Niwa)" in non-Latin languages. */
export function cleanTitle(title: string, lang: string): string {
  const t = cleanOutput(title, lang);
  if (mainScript(lang) === 'Latn') return t;
  const m = /\s*[(（]([^()（）]*)[)）]$/u.exec(t);
  if (
    m &&
    /\p{Script=Latin}/u.test(m[1] ?? '') &&
    !/[^\p{Script=Latin}\s\p{P}\d]/u.test(m[1] ?? '')
  )
    return t.slice(0, m.index).trimEnd();
  return t;
}
