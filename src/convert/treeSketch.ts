/** The sketches of an Auto Tree, built from a feature plan (no UI, so accuracy can be tested). */
import { autoSketch } from "../sketch/fit2d";
import { densify } from "../sketch/halfProfile";
import { mergeSketch } from "../sketch/merge";
import { addCircle, addPoint, createSketch, ensureOrigin, findNearest, type Sketch } from "../sketch/model";
import type { FeaturePlan, PlanHole, PlanLevel } from "./featurePlan";

export function levelSketch(level: Pick<PlanLevel, "chains" | "circles">, spacing: number): Sketch {
  const sketch = createSketch();
  ensureOrigin(sketch);
  const pointAt = (p: [number, number]) => findNearest(sketch, p, 0.2, { pointsOnly: true })?.id ?? addPoint(sketch, p);
  for (const c of level.chains) mergeSketch(sketch, autoSketch(densify(c, spacing), { tolerance: 0.1, closed: true, horizontalVertical: true }), pointAt);
  for (const c of level.circles) addCircle(sketch, addPoint(sketch, c.center), c.radius);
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
