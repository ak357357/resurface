/** Summary numbers of a deviation map. Every point counts, however far away it is. */
export interface DeviationStats {
  rms: number;
  mean: number;
  /** largest value outside (+) and inside (−) the surface */
  max: number;
  min: number;
  /** share of the points within ±tolerance */
  within: number;
  /** share of the points farther than the max distance (shown grey) */
  beyond: number;
  /** points more than the tolerance inside the surface */
  inside: number;
  count: number;
  total: number;
}

export function deviationStats(values: ArrayLike<number>, tolerance: number, maxDistance: number): DeviationStats | null {
  let n = 0, sum = 0, sq = 0, max = -Infinity, min = Infinity, within = 0, beyond = 0, inside = 0;
  for (let i = 0; i < values.length; i++) {
    const x = values[i];
    if (!Number.isFinite(x)) continue;
    n++;
    sum += x;
    sq += x * x;
    if (x > max) max = x;
    if (x < min) min = x;
    if (Math.abs(x) <= tolerance) within++;
    if (Math.abs(x) > maxDistance) beyond++;
    if (x < -tolerance) inside++;
  }
  return n ? { rms: Math.sqrt(sq / n), mean: sum / n, max, min, within: within / n, beyond: beyond / n, inside, count: n, total: values.length } : null;
}

/** Copy for colouring: points farther than the max distance become NaN (grey). */
export function greyBeyond(values: Float32Array, maxDistance: number): Float32Array {
  return values.map((v) => (Math.abs(v) > maxDistance ? NaN : v));
}

/** A share as a percentage that never rounds up to "all" or down to "none". */
export function percent(share: number): string {
  if (share > 0 && share < 0.001) return "< 0.1 %";
  if (share < 1 && share > 0.999) return "99.9 %";
  return `${(share * 100).toFixed(1)} %`;
}
