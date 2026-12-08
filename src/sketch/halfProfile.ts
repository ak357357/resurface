/** Turned parts: keep the half of an axial section that lies at x >= 0 (the axis is x = 0). */
import type { Vec2 } from "../core/types";

export interface Chain {
  points: Vec2[];
  closed: boolean;
}

export function halfProfile(chains: Chain[]): Chain[] {
  const out: Chain[] = [];
  for (const c of chains) {
    if (c.points.every((p) => p[0] >= 0)) {
      out.push(c);
      continue;
    }
    // start a closed loop on the negative side so no kept piece is cut by the wrap-around
    let pts = c.points;
    if (c.closed) {
      const i = pts.findIndex((p) => p[0] < 0);
      pts = [...pts.slice(i), ...pts.slice(0, i), pts[i]];
    }
    let piece: Vec2[] = [];
    const cut = (a: Vec2, b: Vec2): Vec2 => [0, a[1] + ((b[1] - a[1]) * -a[0]) / (b[0] - a[0])];
    pts.forEach((p, i) => {
      const prev = pts[i - 1];
      if (p[0] >= 0) {
        if (prev && prev[0] < 0) piece.push(cut(prev, p));
        piece.push(p);
      } else if (piece.length) {
        piece.push(cut(prev, p));
        out.push({ points: piece, closed: false });
        piece = [];
      }
    });
    if (piece.length > 1) out.push({ points: piece, closed: false });
  }
  return out;
}

/** Evenly spaced points along a chain (curve fitting needs dense input; corners are kept). */
export function densify(c: Chain, spacing: number): Vec2[] {
  const pts = c.closed ? [...c.points, c.points[0]] : c.points;
  const out: Vec2[] = [pts[0]];
  for (let i = 1; i < pts.length; i++) {
    const a = pts[i - 1], b = pts[i];
    const n = Math.max(1, Math.ceil(Math.hypot(b[0] - a[0], b[1] - a[1]) / spacing));
    for (let j = 1; j <= n; j++) out.push([a[0] + ((b[0] - a[0]) * j) / n, a[1] + ((b[1] - a[1]) * j) / n]);
  }
  if (c.closed) out.pop();
  return out;
}

/** Bounding box of many points (safe for any count). */
export function bounds2(points: Vec2[]): { min: Vec2; max: Vec2 } {
  const min: Vec2 = [Infinity, Infinity], max: Vec2 = [-Infinity, -Infinity];
  for (const p of points)
    for (const i of [0, 1] as const) {
      min[i] = Math.min(min[i], p[i]);
      max[i] = Math.max(max[i], p[i]);
    }
  return { min, max };
}
