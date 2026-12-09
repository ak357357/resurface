/**
 * Curvature comb for section curves: spikes standing on the curve, as long as the curvature
 * there. Equal spikes mean a true circular arc (one radius will do); spikes that grow and shrink
 * mean a spline or a changing radius. The curve is read over a window of `window` mm so scan
 * noise does not make every spike jump.
 */
import type { Vec3 } from "../core/types";

const sub = (a: Vec3, b: Vec3): Vec3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const cross = (a: Vec3, b: Vec3): Vec3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const len = (a: Vec3) => Math.hypot(a[0], a[1], a[2]);

/** point at arc length s along the polyline (wrapping when closed) */
function at(pts: Vec3[], cum: number[], total: number, closed: boolean, s: number): Vec3 | null {
  if (closed) s = ((s % total) + total) % total;
  else if (s < 0 || s > total) return null;
  let lo = 0, hi = cum.length - 1;
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1;
    if (cum[mid] <= s) lo = mid;
    else hi = mid;
  }
  const seg = cum[hi] - cum[lo];
  const t = seg > 0 ? (s - cum[lo]) / seg : 0;
  const a = pts[lo], b = pts[hi];
  return [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];
}

export interface CombOptions {
  /** reading window along the curve, mm */
  window: number;
  /** spike length per unit curvature, mm per (1/mm) */
  scale: number;
  /** distance between spikes along the curve, mm */
  step: number;
}

/** Line segments (flat x1 y1 z1 x2 y2 z2 ...) of the spikes, standing on the outer side of the curve, in the plane with this normal. */
export function curvatureComb(points: Vec3[], closed: boolean, normal: Vec3, opts: CombOptions): number[] {
  const pts = closed && points.length > 1 && len(sub(points[0], points[points.length - 1])) > 1e-9 ? [...points, points[0]] : points;
  const cum = [0];
  for (let i = 1; i < pts.length; i++) cum.push(cum[i - 1] + len(sub(pts[i], pts[i - 1])));
  const total = cum[cum.length - 1];
  const w = opts.window;
  if (!(total > 3 * w) || !(opts.step > 0)) return [];
  const out: number[] = [];
  const n = Math.max(2, Math.floor(total / opts.step));
  for (let k = 0; k <= n; k++) {
    const s = closed && k === n ? 0 : (k * total) / n;
    const a = at(pts, cum, total, closed, s - w), b = at(pts, cum, total, closed, s), c = at(pts, cum, total, closed, s + w);
    if (!a || !b || !c) continue;
    const t1 = sub(b, a), t2 = sub(c, b);
    const l1 = len(t1), l2 = len(t2);
    if (l1 < 1e-9 || l2 < 1e-9) continue;
    // Menger curvature of the three points: 4 x area / product of the three sides
    const turn = cross(t1, t2);
    const chord = len(sub(c, a));
    const kappa = (2 * len(turn)) / (l1 * l2 * chord);
    const turnsLeft = turn[0] * normal[0] + turn[1] * normal[1] + turn[2] * normal[2] >= 0;
    const tl = len(sub(c, a));
    const tang = sub(c, a);
    const left = cross(normal, [tang[0] / tl, tang[1] / tl, tang[2] / tl]);
    // spikes point away from the centre of curvature, like a comb on the outside of the curve
    const spike = (turnsLeft ? -1 : 1) * kappa * opts.scale;
    out.push(b[0], b[1], b[2], b[0] + left[0] * spike, b[1] + left[1] * spike, b[2] + left[2] * spike);
  }
  return out;
}
