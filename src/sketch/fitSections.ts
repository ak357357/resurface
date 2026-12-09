/** Turn scan section curves into sketch lines, arcs and circles. */
import { autoSketch, fitCircle2D } from "./fit2d";
import { bounds2, densify, type Chain } from "./halfProfile";
import { mergeSketch } from "./merge";
import { addCircle, addConstraint, addPoint, findNearest, type Sketch } from "./model";

export interface FitSectionsOptions {
  /** largest distance between the fitted geometry and the section, mm */
  tolerance: number;
  /** add a diameter dimension to every full circle */
  diameters?: boolean;
  /** add a radius dimension to every arc (crowded on complex sections) */
  radii?: boolean;
}

/** Adds the fitted geometry to `sketch`; returns the number of entities created. */
export function fitSections(sketch: Sketch, chains: Chain[], opts: FitSectionsOptions): number {
  const all = chains.flatMap((c) => c.points);
  if (!all.length) return 0;
  const box = bounds2(all);
  const spacing = Math.max(0.05, Math.hypot(box.max[0] - box.min[0], box.max[1] - box.min[1]) / 600);
  const pointAt = (p: [number, number]) => findNearest(sketch, p, 1e-3, { pointsOnly: true })?.id ?? addPoint(sketch, p);
  const before = sketch.entities.length;
  for (const c of chains) {
    // specks of scan noise are not part of the profile
    const size = bounds2(c.points);
    if (c.points.length < 3 || Math.hypot(size.max[0] - size.min[0], size.max[1] - size.min[1]) < 10 * opts.tolerance) continue;
    const dense = densify(c, spacing);
    // a scanned bore is one circle, even where the noise would split it into several arcs
    const round = c.closed ? fitCircle2D(dense) : null;
    if (round && round.stats.rms <= opts.tolerance && round.stats.maxAbs <= 2.5 * opts.tolerance)
      addCircle(sketch, addPoint(sketch, round.center), round.radius);
    else mergeSketch(sketch, autoSketch(dense, { tolerance: opts.tolerance, closed: c.closed, horizontalVertical: true }), pointAt);
  }
  for (const e of sketch.entities.slice(before)) {
    if (e.type === "circle" && opts.diameters) addConstraint(sketch, { type: "diameter", refs: [e.id] });
    if (e.type === "arc" && opts.radii) addConstraint(sketch, { type: "radius", refs: [e.id] });
  }
  return sketch.entities.length - before;
}
