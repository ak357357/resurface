/** The sketches of an Auto Tree, built from a feature plan (no UI, so accuracy can be tested). */
import type { Vec2 } from "../core/types";
import { autoSketch } from "../sketch/fit2d";
import { sampleSegment } from "../sketch/geom2d";
import { densify } from "../sketch/halfProfile";
import { mergeSketch } from "../sketch/merge";
import { extractProfiles } from "../sketch/profiles";
import { simplifyPolyline } from "../sketch/simplify";
import { addCircle, addLine, addPoint, createSketch, ensureOrigin, findNearest, type Sketch } from "../sketch/model";
import type { FeaturePlan, PlanHole, PlanLevel } from "./featurePlan";

type Segment = [Vec2, Vec2];

const side = (p: Vec2, q: Vec2, r: Vec2) => Math.sign((q[0] - p[0]) * (r[1] - p[1]) - (q[1] - p[1]) * (r[0] - p[0]));
const crosses = ([a, b]: Segment, [c, d]: Segment) => side(a, b, c) * side(a, b, d) < 0 && side(c, d, a) * side(c, d, b) < 0;

/** Straight pieces of every loop of a sketch, or null unless it makes exactly one closed loop. */
function pieces(sketch: Sketch): Segment[] | null {
  const { profile, openWires } = extractProfiles(sketch);
  if (profile.loops.length !== 1 || openWires.length) return null;
  const pts = profile.loops[0].flatMap((g) => sampleSegment(g, { chordTol: 0.05 }).slice(0, -1));
  return pts.map((p, i): Segment => [p, pts[(i + 1) % pts.length]]);
}

/** True when a loop cuts itself or a loop that is already in the sketch (the solid would break). */
function tangled(loop: Segment[], taken: Segment[]): boolean {
  return loop.some((s, i) => taken.some((o) => crosses(s, o)) || loop.some((o, j) => j > i + 1 && !(i === 0 && j === loop.length - 1) && crosses(s, o)));
}

function polylineSketch(points: Vec2[], tolerance: number): Sketch {
  const sketch = createSketch();
  const ids = simplifyPolyline(points, tolerance).map((p) => addPoint(sketch, p));
  if (ids.length > 2) ids.forEach((id, i) => addLine(sketch, id, ids[(i + 1) % ids.length]));
  return sketch;
}

export function levelSketch(level: Pick<PlanLevel, "chains" | "circles">, spacing: number): Sketch {
  const sketch = createSketch();
  ensureOrigin(sketch);
  const pointAt = (p: Vec2) => findNearest(sketch, p, 1e-3, { pointsOnly: true })?.id ?? addPoint(sketch, p);
  const taken: Segment[] = [];
  /** add the first version of a loop that is closed and crosses nothing */
  const add = (...versions: (() => Sketch)[]) => {
    for (const make of versions) {
      const candidate = make();
      const loop = pieces(candidate);
      if (!loop || tangled(loop, taken)) continue;
      mergeSketch(sketch, candidate, pointAt);
      taken.push(...loop);
      return;
    }
  };
  for (const c of level.chains)
    add(
      () => autoSketch(densify(c, spacing), { tolerance: 0.1, closed: true, horizontalVertical: true }),
      () => polylineSketch(c.points, 0.1),
      () => polylineSketch(c.points, 0.01),
    );
  for (const c of level.circles)
    add(() => {
      const one = createSketch();
      addCircle(one, addPoint(one, c.center), c.radius);
      return one;
    });
  return sketch;
}

/** Draft angle of a tapered boss; positive narrows towards the top. */
export const draftDeg = (r0: number, r1: number, height: number): number => (Math.atan((r0 - r1) / height) * 180) / Math.PI;

/** Holes with the same start and depth share one sketch, like one cut feature. */
export function holeGroups(plan: FeaturePlan): PlanHole[][] {
  const groups = new Map<string, PlanHole[]>();
  for (const h of plan.holes) {
    const key = `${h.from.toFixed(3)}:${h.to.toFixed(3)}`;
    groups.set(key, [...(groups.get(key) ?? []), h]);
  }
  return [...groups.values()];
}

export function holeSketch(holes: PlanHole[]): Sketch {
  const sketch = createSketch();
  ensureOrigin(sketch);
  for (const h of holes) addCircle(sketch, addPoint(sketch, h.center), h.radius);
  return sketch;
}

export function planSpacing(plan: FeaturePlan): number {
  let min = Infinity, max = -Infinity, minY = Infinity, maxY = -Infinity;
  for (const l of plan.levels)
    for (const points of [...l.chains.map((c) => c.points), ...l.circles.map(({ center: [x, y], radius: r }): [number, number][] => [[x - r, y - r], [x + r, y + r]])])
      for (const [x, y] of points) {
        min = Math.min(min, x);
        max = Math.max(max, x);
        minY = Math.min(minY, y);
        maxY = Math.max(maxY, y);
      }
  return Math.max(0.05, Math.max(max - min, maxY - minY) / 600);
}
