/**
 * Volume errors: connected patches of the scan that stand more than the tolerance outside (extra
 * material) or inside (missing material) the CAD model. The volume of a patch is its area times
 * its mean deviation, which is right for a thin layer and a fair estimate otherwise.
 */
import type { Vec3 } from "../core/types";

export interface VolumeRegion {
  /** extra material (scan outside the CAD) or missing material */
  kind: "extra" | "missing";
  /** mm³ */
  volume: number;
  /** mm² of scan surface */
  area: number;
  /** mean and largest deviation in the patch, mm (signed) */
  mean: number;
  peak: number;
  /** area-weighted centre, and the vertex with the largest deviation */
  center: Vec3;
  peakVertex: number;
  triangles: number;
}

export function findVolumeErrors(
  positions: ArrayLike<number>,
  indices: ArrayLike<number>,
  values: ArrayLike<number>,
  tolerance: number,
  /** patches smaller than this area (mm²) are noise */
  minArea = 0,
): VolumeRegion[] {
  const nt = indices.length / 3;
  const parent = new Int32Array(nt).fill(-1);
  const find = (x: number): number => {
    while (parent[x] !== x) {
      parent[x] = parent[parent[x]];
      x = parent[x];
    }
    return x;
  };
  // a triangle belongs to a patch when its three corners all lie beyond the tolerance, same side
  const side = new Int8Array(nt);
  const owner = new Map<number, number>(); // vertex -> first triangle seen with it, per side
  const key = (v: number, s: number) => v * 2 + (s > 0 ? 1 : 0);
  for (let t = 0; t < nt; t++) {
    const v = [indices[3 * t], indices[3 * t + 1], indices[3 * t + 2]];
    const d = v.map((i) => values[i]);
    if (d.some((x) => !Number.isFinite(x))) continue;
    const s = d.every((x) => x > tolerance) ? 1 : d.every((x) => x < -tolerance) ? -1 : 0;
    if (!s) continue;
    side[t] = s;
    parent[t] = t;
    for (const i of v) {
      const k = key(i, s);
      const o = owner.get(k);
      if (o === undefined) owner.set(k, t);
      else parent[find(t)] = find(o);
    }
  }
  const acc = new Map<number, { s: number; area: number; vol: number; sum: number; w: Vec3; peak: number; pv: number; n: number }>();
  for (let t = 0; t < nt; t++) {
    if (!side[t]) continue;
    const [a, b, c] = [indices[3 * t], indices[3 * t + 1], indices[3 * t + 2]];
    const P = (i: number) => [positions[3 * i], positions[3 * i + 1], positions[3 * i + 2]];
    const [pa, pb, pc] = [P(a), P(b), P(c)];
    const u = [pb[0] - pa[0], pb[1] - pa[1], pb[2] - pa[2]], w = [pc[0] - pa[0], pc[1] - pa[1], pc[2] - pa[2]];
    const area = 0.5 * Math.hypot(u[1] * w[2] - u[2] * w[1], u[2] * w[0] - u[0] * w[2], u[0] * w[1] - u[1] * w[0]);
    const mean = (values[a] + values[b] + values[c]) / 3;
    const r = find(t);
    let g = acc.get(r);
    if (!g) acc.set(r, (g = { s: side[t], area: 0, vol: 0, sum: 0, w: [0, 0, 0], peak: 0, pv: a, n: 0 }));
    g.area += area;
    g.vol += area * Math.abs(mean);
    g.sum += area * mean;
    for (let k = 0; k < 3; k++) g.w[k] += area * (pa[k] + pb[k] + pc[k]) / 3;
    for (const i of [a, b, c]) if (Math.abs(values[i]) > Math.abs(g.peak)) [g.peak, g.pv] = [values[i], i];
    g.n++;
  }
  const out: VolumeRegion[] = [];
  for (const g of acc.values()) {
    if (g.area < minArea) continue;
    out.push({
      kind: g.s > 0 ? "extra" : "missing",
      volume: g.vol,
      area: g.area,
      mean: g.sum / g.area,
      peak: g.peak,
      center: [g.w[0] / g.area, g.w[1] / g.area, g.w[2] / g.area],
      peakVertex: g.pv,
      triangles: g.n,
    });
  }
  return out.sort((x, y) => y.volume - x.volume);
}
