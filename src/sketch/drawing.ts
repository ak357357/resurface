/** Turn sketch geometry into a dimensioned 2D drawing: overall size, hole sizes and positions. */
import type { Segment2D, Vec2 } from "../core/types";
import { circleThrough } from "./fit2d";
import { sampleSegment } from "./geom2d";

export type Dimension =
  /** distance between p1 and p2 along X (`axis` 0) or Y (1), with the dimension line at `line` */
  | { kind: "linear"; axis: 0 | 1; p1: Vec2; p2: Vec2; line: number }
  | { kind: "diameter" | "radius"; center: Vec2; radius: number; angle: number };

export interface Drawing {
  dimensions: Dimension[];
  centreLines: [Vec2, Vec2][];
  textHeight: number;
  /** extent of the geometry and its dimensions */
  min: Vec2;
  max: Vec2;
}

interface Circle {
  center: Vec2;
  radius: number;
}

/**
 * A bore cut by a slot or keyway comes out as arcs. Arcs on one circle that together cover at
 * least 250° are dimensioned as that circle.
 */
function interruptedCircles(segments: Segment2D[]): Circle[] {
  const groups: (Circle & { sweep: number; longest: number })[] = [];
  for (const s of segments) {
    if (s.type !== "arc") continue;
    const c = circleThrough(s.start, s.mid, s.end);
    if (!c) continue;
    const radius = Math.hypot(s.mid[0] - c[0], s.mid[1] - c[1]);
    const half = (p: Vec2) => 2 * Math.asin(Math.min(1, Math.hypot(p[0] - s.mid[0], p[1] - s.mid[1]) / (2 * radius)));
    const sweep = half(s.start) + half(s.end);
    const tol = Math.max(0.3, radius * 0.02);
    const g = groups.find((g) => Math.abs(g.radius - radius) < tol && Math.hypot(g.center[0] - c[0], g.center[1] - c[1]) < tol);
    if (!g) groups.push({ center: c, radius, sweep, longest: sweep });
    else {
      g.sweep += sweep;
      // the longest arc fixes the circle best
      if (sweep > g.longest) Object.assign(g, { center: c, radius, longest: sweep });
    }
  }
  return groups.filter((g) => g.sweep >= (250 * Math.PI) / 180).map(({ center, radius }) => ({ center, radius }));
}

/** More holes than this and their position dimensions only clutter the sheet. */
const MAX_POSITIONED = 12;

export function drawSketch(segments: Segment2D[], radiusArcs: Segment2D[] = []): Drawing | null {
  const pts = segments.flatMap((s) => sampleSegment(s, { chordTol: 0.01, maxSegments: 360 }));
  if (!pts.length) return null;
  const min: Vec2 = [Infinity, Infinity], max: Vec2 = [-Infinity, -Infinity];
  for (const p of pts)
    for (const i of [0, 1] as const) {
      min[i] = Math.min(min[i], p[i]);
      max[i] = Math.max(max[i], p[i]);
    }
  const size = Math.max(max[0] - min[0], max[1] - min[1]);
  const textHeight = Math.min(5, Math.max(1, size / 70));
  const step = textHeight * 2.5;
  const circles: Circle[] = [...segments.flatMap((s) => (s.type === "circle" ? [s] : [])), ...interruptedCircles(segments)];
  // a bore in the middle of the part is the natural datum; otherwise the lower-left corner
  const middle = circles.find((c) => Math.hypot(c.center[0] - (min[0] + max[0]) / 2, c.center[1] - (min[1] + max[1]) / 2) < size * 0.02);
  const datum: Vec2 = middle ? middle.center : [min[0], min[1]];
  const dimensions: Dimension[] = [];
  const centreLines: [Vec2, Vec2][] = [];

  for (const c of circles) {
    dimensions.push({ kind: "diameter", center: c.center, radius: c.radius, angle: Math.PI / 4 });
    const [x, y] = c.center, r = c.radius + textHeight;
    centreLines.push([[x - r, y], [x + r, y]], [[x, y - r], [x, y + r]]);
  }
  for (const a of radiusArcs) {
    if (a.type !== "arc") continue;
    const c = circleThrough(a.start, a.mid, a.end);
    if (c) dimensions.push({ kind: "radius", center: c, radius: Math.hypot(a.mid[0] - c[0], a.mid[1] - c[1]), angle: Math.atan2(a.mid[1] - c[1], a.mid[0] - c[0]) });
  }

  // baseline dimensions from the datum to each hole centre, shortest innermost
  const outer: [number, number] = [step, step];
  if (circles.length <= MAX_POSITIONED)
    for (const axis of [0, 1] as const) {
      const seen: number[] = [];
      const reach = (c: Circle) => Math.abs(c.center[axis] - datum[axis]);
      for (const c of [...circles].sort((a, b) => reach(a) - reach(b))) {
        const v = c.center[axis];
        if (seen.some((s) => Math.abs(s - v) < 0.1) || reach(c) < 0.1) continue;
        seen.push(v);
        dimensions.push({ kind: "linear", axis, p1: datum, p2: c.center, line: min[1 - axis] - outer[axis] });
        outer[axis] += step;
      }
    }
  // overall width and height, outermost
  dimensions.push({ kind: "linear", axis: 0, p1: min, p2: [max[0], min[1]], line: min[1] - outer[0] });
  dimensions.push({ kind: "linear", axis: 1, p1: min, p2: [min[0], max[1]], line: min[0] - outer[1] });

  return {
    dimensions,
    centreLines,
    textHeight,
    min: [min[0] - outer[1] - step, min[1] - outer[0] - step],
    max: [max[0] + step * 2, max[1] + step],
  };
}
