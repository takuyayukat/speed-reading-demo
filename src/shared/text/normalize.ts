// Normalization before comparing strings (generic: NFKC, case, punctuation; plus Japanese kana).

/** Removes width / quote / punctuation / whitespace variation before comparing. */
export function normalizeForMatch(text: string): string {
  return text
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[\p{P}\p{S}\s]/gu, '');
}

export function katakanaToHiragana(text: string): string {
  return text.replace(/[ァ-ヶ]/g, (c) => String.fromCharCode(c.charCodeAt(0) - 0x60));
}

/** Japanese comparison normalization: NFKC, katakana -> hiragana, drop punctuation/whitespace. */
export function normalizeJa(text: string): string {
  return katakanaToHiragana(text.normalize('NFKC')).replace(/[\p{P}\p{S}\s]/gu, '');
}
