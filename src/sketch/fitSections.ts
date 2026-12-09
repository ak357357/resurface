/** Turn scan section curves into sketch lines, arcs and circles. */
import { autoSegmentDetailed, circleThrough, fitCircle2D, segmentsToSketch, type AutoSegmentDetail } from "./fit2d";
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

/** Default fit tolerance for a scan with this much noise: 0.1 mm, more when the scan is rough. */
export const sectionTolerance = (noise: number): number => Math.round(Math.min(0.5, Math.max(0.1, 5 * noise)) * 20) / 20;

/**
 * An arc that bulges less than the tolerance is a straight edge with noise on it; kept as an arc it
 * puts its centre far outside the part.
 */
function flatten(fit: AutoSegmentDetail, tolerance: number, size: number): void {
  fit.segments = fit.segments.map((g, k) => {
    if (g.type !== "arc") return g;
    const dx = g.end[0] - g.start[0], dy = g.end[1] - g.start[1], chord = Math.hypot(dx, dy);
    const bulge = chord ? Math.abs((g.mid[0] - g.start[0]) * dy - (g.mid[1] - g.start[1]) * dx) / chord : Infinity;
    const c = circleThrough(g.start, g.mid, g.end);
    const radius = c ? Math.hypot(c[0] - g.start[0], c[1] - g.start[1]) : Infinity;
    if (bulge > tolerance && !(radius > 2 * size && bulge <= 3 * tolerance)) return g;
    fit.arcDirection[k] = 0;
    fit.tangent[k] = false;
    fit.tangent[(k + fit.segments.length - 1) % fit.segments.length] = false;
    return { type: "line", a: g.start, b: g.end };
  });
}

/** Adds the fitted geometry to `sketch`; returns the number of entities created. */
export function fitSections(sketch: Sketch, chains: Chain[], opts: FitSectionsOptions): number {
  const all = chains.flatMap((c) => c.points);
  if (!all.length) return 0;
  const box = bounds2(all);
  const diagonal = Math.hypot(box.max[0] - box.min[0], box.max[1] - box.min[1]);
  const spacing = Math.max(0.05, diagonal / 600);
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
    else {
      const fitted = autoSegmentDetailed(dense, { tolerance: opts.tolerance, closed: c.closed });
      flatten(fitted, opts.tolerance, diagonal);
      mergeSketch(sketch, segmentsToSketch(fitted, { horizontalVertical: true }), pointAt);
    }
  }
  for (const e of sketch.entities.slice(before)) {
    if (e.type === "circle" && opts.diameters) addConstraint(sketch, { type: "diameter", refs: [e.id] });
    if (e.type === "arc" && opts.radii) addConstraint(sketch, { type: "radius", refs: [e.id] });
  }
  return sketch.entities.length - before;
}
