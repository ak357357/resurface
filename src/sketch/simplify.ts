/** Douglas–Peucker: remove points closer than `tolerance` to the line through their neighbours. */
export function simplifyPolyline<P extends number[]>(points: P[], tolerance = 0.005): P[] {
  if (points.length < 3) return points;
  const keep = new Uint8Array(points.length);
  keep[0] = keep[points.length - 1] = 1;
  const stack: [number, number][] = [[0, points.length - 1]];
  while (stack.length) {
    const [i, j] = stack.pop()!;
    const a = points[i], d = points[j].map((v, c) => v - a[c]);
    const len2 = d.reduce((s, v) => s + v * v, 0);
    let best = -1, far = tolerance * tolerance;
    for (let k = i + 1; k < j; k++) {
      const u = len2 ? Math.max(0, Math.min(1, d.reduce((s, v, c) => s + v * (points[k][c] - a[c]), 0) / len2)) : 0;
      const dist = d.reduce((s, v, c) => s + (points[k][c] - a[c] - u * v) ** 2, 0);
      if (dist > far) [best, far] = [k, dist];
    }
    if (best < 0) continue;
    keep[best] = 1;
    stack.push([i, best], [best, j]);
  }
  return points.filter((_, k) => keep[k]);
}
