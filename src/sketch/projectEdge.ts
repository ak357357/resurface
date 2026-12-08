/** Convert Entities: classify a body edge already projected into sketch coordinates. */
import type { Vec2 } from "../core/types";
import { fitCircle2D } from "../fit/fit2d";

export type ProjectedEdge =
  | { type: "line"; a: Vec2; b: Vec2 }
  | { type: "circle"; center: Vec2; radius: number }
  | { type: "arc"; start: Vec2; mid: Vec2; end: Vec2 }
  | { type: "polyline"; points: Vec2[] };

export function classifyEdge(points: Vec2[], tolerance = 0.01): ProjectedEdge | null {
  const pts = points.filter((p, i) => i === 0 || Math.hypot(p[0] - points[i - 1][0], p[1] - points[i - 1][1]) > 1e-6);
  if (pts.length < 2) return null; // the edge is seen end-on
  const a = pts[0], b = pts[pts.length - 1];
  const span = Math.max(...pts.map((p) => Math.hypot(p[0] - a[0], p[1] - a[1])));
  const closed = pts.length > 3 && Math.hypot(b[0] - a[0], b[1] - a[1]) < Math.max(tolerance, span * 1e-3);
  const chord = Math.hypot(b[0] - a[0], b[1] - a[1]);
  if (!closed && chord > 0 && pts.every((p) => Math.abs((b[0] - a[0]) * (p[1] - a[1]) - (b[1] - a[1]) * (p[0] - a[0])) / chord < tolerance)) return { type: "line", a, b };
  if (pts.length >= 4) {
    try {
      const f = fitCircle2D(pts);
      if (pts.every((p) => Math.abs(Math.hypot(p[0] - f.center[0], p[1] - f.center[1]) - f.radius) < Math.max(tolerance, f.radius * 1e-3))) {
        return closed ? { type: "circle", center: f.center, radius: f.radius } : { type: "arc", start: a, mid: pts[pts.length >> 1], end: b };
      }
    } catch {
      /* collinear: fall through */
    }
  }
  return { type: "polyline", points: pts };
}
