/** Enclosed volume of a closed triangle mesh (the kernel\'s own figure is unreliable for sewn B-spline solids). */
export function meshVolume(positions: ArrayLike<number>, indices: ArrayLike<number>): number {
  let v = 0;
  for (let q = 0; q < indices.length; q += 3) {
    const a = indices[q] * 3, b = indices[q + 1] * 3, c = indices[q + 2] * 3;
    v += (positions[a] * (positions[b + 1] * positions[c + 2] - positions[b + 2] * positions[c + 1]) - positions[a + 1] * (positions[b] * positions[c + 2] - positions[b + 2] * positions[c]) + positions[a + 2] * (positions[b] * positions[c + 1] - positions[b + 1] * positions[c])) / 6;
  }
  return Math.abs(v);
}
