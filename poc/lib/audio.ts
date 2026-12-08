// PoC-6 only: recording level check.

/** Peak and RMS of PCM samples (-1..1), rounded to 4 decimals. Used to detect silent recordings. */
export function audioLevels(samples: ArrayLike<number>): { peak: number; rms: number } {
  let peak = 0;
  let sumSq = 0;
  for (let i = 0; i < samples.length; i += 1) {
    const v = Math.abs(samples[i] ?? 0);
    if (v > peak) peak = v;
    sumSq += v * v;
  }
  const rms = samples.length > 0 ? Math.sqrt(sumSq / samples.length) : 0;
  const r = (n: number): number => Math.round(n * 10000) / 10000;
  return { peak: r(peak), rms: r(rms) };
}
