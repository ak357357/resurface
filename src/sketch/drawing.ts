/** Turn sketch geometry into a dimensioned 2D drawing: overall size, hole sizes and positions. */
import type { Segment2D, Vec2 } from "../core/types";
import { circleThrough, fitCircle2D } from "./fit2d";
import { sampleSegment } from "./geom2d";

export type Dimension =
  /** distance between p1 and p2 along X (`axis` 0) or Y (1), with the dimension line at `line` */
  | { kind: "linear"; axis: 0 | 1; p1: Vec2; p2: Vec2; line: number }
  | { kind: "diameter" | "radius"; center: Vec2; radius: number; angle: number; text?: string };

export interface Drawing {
  dimensions: Dimension[];
  centreLines: [Vec2, Vec2][];
  /** pitch circles, drawn with the centre lines */
  centreCircles: { center: Vec2; radius: number }[];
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

/** Three or more holes of one size on a common circle. */
function boltCircles(circles: Circle[]): { center: Vec2; radius: number; holes: Circle[] }[] {
  const found: { center: Vec2; radius: number; holes: Circle[] }[] = [];
  const sizes: Circle[][] = [];
  for (const c of circles) {
    const same = sizes.find((g) => Math.abs(g[0].radius - c.radius) < Math.max(0.15, c.radius * 0.02));
    if (same) same.push(c);
    else sizes.push([c]);
  }
  for (const holes of sizes) {
    if (holes.length < 3) continue;
    const fit = fitCircle2D(holes.map((h) => h.center));
    if (!fit || fit.stats.maxAbs > Math.max(0.3, fit.radius * 0.005)) continue;
    // any three points make a circle; with three, ask for equal spacing too
    if (holes.length === 3) {
      const d = holes.map((h, i) => Math.hypot(h.center[0] - holes[(i + 1) % 3].center[0], h.center[1] - holes[(i + 1) % 3].center[1]));
      if (Math.max(...d) - Math.min(...d) > Math.max(0.5, fit.radius * 0.01)) continue;
    }
    // four holes at the corners of a rectangle are dimensioned by X / Y, not by a pitch circle
    const angles = holes.map((h) => Math.atan2(h.center[1] - fit.center[1], h.center[0] - fit.center[0])).sort((a, b) => a - b);
    const steps = angles.map((a, i) => (angles[(i + 1) % angles.length] - a + 2 * Math.PI) % (2 * Math.PI));
    if (holes.length === 4 && Math.max(...steps) - Math.min(...steps) > 0.03) continue;
    found.push({ center: fit.center, radius: fit.radius, holes });
  }
  return found;
}

export interface DrawingOptions {
  textHeight?: number;
  /** dimension circles and their positions */
  holes?: boolean;
  /** overall sizes */
  width?: boolean;
  height?: boolean;
  /** true extents of the part in this view, for the overall sizes (default: the extents of the segments) */
  bounds?: { min: Vec2; max: Vec2 };
}

/** More holes than this and their position dimensions only clutter the sheet. */
const MAX_POSITIONED = 12;

export function drawSketch(segments: Segment2D[], radiusArcs: Segment2D[] = [], opts: DrawingOptions = {}): Drawing | null {
  const pts = segments.flatMap((s) => sampleSegment(s, { chordTol: 0.01, maxSegments: 360 }));
  if (!pts.length) return null;
  const min: Vec2 = [Infinity, Infinity], max: Vec2 = [-Infinity, -Infinity];
  for (const p of pts)
    for (const i of [0, 1] as const) {
      min[i] = Math.min(min[i], p[i]);
      max[i] = Math.max(max[i], p[i]);
    }
  const size = Math.max(max[0] - min[0], max[1] - min[1]);
  const textHeight = opts.textHeight ?? Math.min(5, Math.max(1, size / 70));
  const step = textHeight * 2.5;
  const circles: Circle[] = opts.holes === false ? [] : [...segments.flatMap((s) => (s.type === "circle" ? [s] : [])), ...interruptedCircles(segments)];
  // a bore in the middle of the part is the natural datum; otherwise the lower-left corner
  const middle = circles.find((c) => Math.hypot(c.center[0] - (min[0] + max[0]) / 2, c.center[1] - (min[1] + max[1]) / 2) < size * 0.02);
  const datum: Vec2 = middle ? middle.center : [min[0], min[1]];
  const dimensions: Dimension[] = [];
  const centreLines: [Vec2, Vec2][] = [];

  const pitch = boltCircles(circles);
  const onPitch = new Set(pitch.flatMap((p) => p.holes));
  for (const p of pitch) {
    const [first] = p.holes;
    dimensions.push({ kind: "diameter", center: first.center, radius: first.radius, angle: Math.PI / 4, text: `${p.holes.length} x %%c${Math.round(first.radius * 200) / 100}` });
    dimensions.push({ kind: "diameter", center: p.center, radius: p.radius, angle: (3 * Math.PI) / 4, text: `PCD %%c${Math.round(p.radius * 200) / 100}` });
  }
  // labels of concentric circles point different ways so they do not overprint
  const labelled: Circle[] = [];
  for (const c of circles) {
    if (!onPitch.has(c)) {
      const inner = labelled.filter((o) => Math.hypot(o.center[0] - c.center[0], o.center[1] - c.center[1]) < textHeight).length;
      labelled.push(c);
      dimensions.push({ kind: "diameter", center: c.center, radius: c.radius, angle: Math.PI / 4 - (inner % 4) * (Math.PI / 6) });
    }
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
  if (circles.length - onPitch.size <= MAX_POSITIONED)
    for (const axis of [0, 1] as const) {
      const seen: number[] = [];
      const reach = (c: Circle) => Math.abs(c.center[axis] - datum[axis]);
      // holes on a pitch circle are placed by the circle: only its centre needs a position
      const placed = [...circles.filter((c) => !onPitch.has(c)), ...pitch.map((p) => ({ center: p.center, radius: p.radius }))];
      for (const c of placed.sort((a, b) => reach(a) - reach(b))) {
        const v = c.center[axis];
        if (seen.some((s) => Math.abs(s - v) < 0.1) || reach(c) < 0.1) continue;
        seen.push(v);
        dimensions.push({ kind: "linear", axis, p1: datum, p2: c.center, line: min[1 - axis] - outer[axis] });
        outer[axis] += step;
      }
    }
  // overall width and height, outermost
  const whole = opts.bounds ?? { min, max };
  const [low, high] = [whole.min, whole.max];
  if (opts.width !== false) dimensions.push({ kind: "linear", axis: 0, p1: low, p2: [high[0], low[1]], line: Math.min(min[1], low[1]) - outer[0] });
  if (opts.height !== false) dimensions.push({ kind: "linear", axis: 1, p1: low, p2: [low[0], high[1]], line: Math.min(min[0], low[0]) - outer[1] });

  return {
    dimensions,
    centreLines,
    centreCircles: pitch.map((p) => ({ center: p.center, radius: p.radius })),
    textHeight,
    min: [Math.min(min[0], low[0]) - outer[1] - step, Math.min(min[1], low[1]) - outer[0] - step],
    max: [Math.max(max[0], high[0]) + step * 2, Math.max(max[1], high[1]) + step],
  };
}
