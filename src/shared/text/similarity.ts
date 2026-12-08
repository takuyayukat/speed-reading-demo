// String similarity measures (evidence matching, pronunciation comparison).

function bigrams(s: string): Map<string, number> {
  const chars = Array.from(s);
  const map = new Map<string, number>();
  for (let i = 0; i < chars.length - 1; i += 1) {
    const key = `${chars[i]}${chars[i + 1]}`;
    map.set(key, (map.get(key) ?? 0) + 1);
  }
  return map;
}

/** Dice coefficient over character bigrams (multiset). */
export function diceCoefficient(a: string, b: string): number {
  if (a === b) return 1;
  const ba = bigrams(a);
  const bb = bigrams(b);
  let total = 0;
  for (const n of ba.values()) total += n;
  for (const n of bb.values()) total += n;
  if (total === 0) return 0;
  let overlap = 0;
  for (const [k, n] of ba) overlap += Math.min(n, bb.get(k) ?? 0);
  return (2 * overlap) / total;
}

export function levenshtein(a: string, b: string): number {
  const x = Array.from(a);
  const y = Array.from(b);
  let prev = Array.from({ length: y.length + 1 }, (_, i) => i);
  for (let i = 1; i <= x.length; i += 1) {
    const cur = [i];
    for (let j = 1; j <= y.length; j += 1) {
      const cost = x[i - 1] === y[j - 1] ? 0 : 1;
      cur.push(Math.min((prev[j] ?? 0) + 1, (cur[j - 1] ?? 0) + 1, (prev[j - 1] ?? 0) + cost));
    }
    prev = cur;
  }
  return prev[y.length] ?? 0;
}

/** 1 - edit distance / expected length, clamped to [0, 1]. */
export function charMatchRate(expected: string, actual: string): number {
  const len = Array.from(expected).length;
  if (len === 0) return actual.length === 0 ? 1 : 0;
  const rate = 1 - levenshtein(expected, actual) / len;
  return Math.max(0, Math.round(rate * 1000) / 1000);
}
