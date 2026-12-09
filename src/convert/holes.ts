/** Hole and bolt-circle (PCD) detection on a scan mesh. */
import type { CylinderDef, MeshData, ProgressFn, Vec2, Vec3 } from "../core/types";
import { add, cross, dot, normalize, scale, sub } from "../core/vec";
import { fitCircle2D } from "../fit/fit2d";
import { estimateNoise } from "../mesh/noise";
import { buildTriangleNeighbors } from "../mesh/topology";
import { cleanMesh, defaultTolerance, noiseAngleDeg } from "./index";
import { forAnalysis } from "./analysisMesh";
import { countersinkFinder, type Countersink, type Mouth } from "./countersink";
import { planFeatures, type FeaturePlan } from "./featurePlan";
import { segmentMesh } from "./segment";

export interface Hole {
  def: CylinderDef;
  diameter: number;
  depth: number;
  /** middle of the hole on its axis */
  center: Vec3;
  countersink?: Countersink & { bothEnds?: boolean };
  /** a larger, coaxial hole that starts where this one ends */
  counterbore?: { diameter: number; depth: number };
}

export interface BoltCircle {
  diameter: number;
  center: Vec3;
  axis: Vec3;
  count: number;
  holeDiameter: number;
  equallySpaced: boolean;
}

/** ISO coarse metric threads: [size, tap drill, medium clearance hole] in mm. */
const METRIC: [string, number, number][] = [
  ["M3", 2.5, 3.4], ["M4", 3.3, 4.5], ["M5", 4.2, 5.5], ["M6", 5, 6.6], ["M8", 6.8, 9], ["M10", 8.5, 11],
  ["M12", 10.2, 13.5], ["M14", 12, 15.5], ["M16", 14, 17.5], ["M20", 17.5, 22], ["M24", 21, 26],
];

export function metricMatch(diameter: number, tolerance = 0.2): string | null {
  let best: string | null = null, err = tolerance;
  for (const [size, tap, clear] of METRIC)
    for (const [d, kind] of [[tap, "tap drill"], [clear, "clearance"]] as const) {
      const e = Math.abs(diameter - d);
      if (e <= err) [best, err] = [`${size} ${kind}`, e];
    }
  return best;
}

const basis = (z: Vec3): [Vec3, Vec3] => {
  const x = normalize(cross(Math.abs(z[2]) < 0.9 ? [0, 0, 1] : [1, 0, 0], z));
  return [x, cross(z, x)];
};

const short = (v: number) => String(Number(v.toFixed(1)));

/** Shop note of a hole for the table and CSV. */
export function holeNote(h: Hole): string {
  const notes: string[] = [];
  if (h.counterbore) notes.push(`C'bore Ø${short(h.counterbore.diameter)} × ${short(h.counterbore.depth)} deep`);
  if (h.countersink) notes.push(`C'sink Ø${short(h.countersink.diameter)} × ${Math.round(h.countersink.angleDeg)}°${h.countersink.bothEnds ? " both ends" : ""}`);
  return notes.join("; ");
}

/** Concave cylinders that go (nearly) all the way round. */
/** `quick` skips the second, noise-sized pass: half the time, for callers that only need the clear holes. */
export function detectHoles(input: MeshData, onProgress?: ProgressFn, opts: { quick?: boolean } = {}): Hole[] {
  const tolerance = defaultTolerance(input);
  const { mesh } = cleanMesh(forAnalysis(input), tolerance * 0.1);
  const neighbors = buildTriangleNeighbors(mesh);
  const P = mesh.positions;
  const b = { min: [Infinity, Infinity, Infinity], max: [-Infinity, -Infinity, -Infinity] };
  for (let i = 0; i < P.length; i++) {
    b.min[i % 3] = Math.min(b.min[i % 3], P[i]);
    b.max[i % 3] = Math.max(b.max[i % 3], P[i]);
  }
  const size = Math.hypot(b.max[0] - b.min[0], b.max[1] - b.min[1], b.max[2] - b.min[2]);
  const angleTolDeg = noiseAngleDeg(mesh, neighbors);
  const pass = (tol: number) => cylinderHoles(mesh, segmentMesh(mesh, { tolerance: tol, angleTolDeg, size, neighbors, onProgress }));
  let holes = pass(tolerance);
  // on a noisy scan the part-size tolerance breaks bores into scraps: a second pass sized to the
  // noise finds them. Both are kept, since neither finds a superset of the other.
  const noise = estimateNoise(input);
  if (noise > 0.006 && !opts.quick) holes = merge(holes, pass(Math.min(0.12, Math.max(0.06, 8 * noise))));
  const found = merge(sectionHoles(input), holes);
  // look for cones at the mouths; this can also correct the size and depth of a countersunk hole
  const mouthsOf = countersinkFinder(mesh);
  // below 1.5 mm it is scan noise, not a drilled hole
  const sized = merge(found.map((h) => withCountersink(h, mouthsOf(h.def))), []).filter((h) => h.diameter >= 1.5);
  return withCounterbores(sized).sort((a, c) => c.diameter - a.diameter);
}

/** The cylinders of a segmentation that are holes. */
function cylinderHoles(mesh: MeshData, seg: ReturnType<typeof segmentMesh>): Hole[] {
  const P = mesh.positions, I = mesh.indices;
  const vertex = (v: number): Vec3 => [P[3 * v], P[3 * v + 1], P[3 * v + 2]];

  // one hole may come out as several cylinder patches: group them by radius and axis line
  const groups: { def: CylinderDef; regions: Set<number> }[] = [];
  seg.regions.forEach((r, i) => {
    const d = r.surface;
    if (d.kind !== "cylinder") return;
    const same = groups.find((g) => {
      const off = sub(d.origin, g.def.origin);
      const radial = sub(off, scale(g.def.axis, dot(off, g.def.axis)));
      const tol = Math.max(0.2, g.def.radius * 0.03);
      return Math.abs(d.radius - g.def.radius) < tol && Math.abs(dot(d.axis, g.def.axis)) > 0.999 && Math.hypot(...radial) < tol;
    });
    if (same) same.regions.add(i);
    else groups.push({ def: d, regions: new Set([i]) });
  });

  const byRegion: number[][] = seg.regions.map(() => []);
  seg.labels.forEach((r, t) => {
    if (r >= 0) byRegion[r].push(t);
  });

  const holes: Hole[] = [];
  for (const g of groups) {
    const axis = normalize(g.def.axis);
    const [x, y] = basis(axis);
    const sectors = new Set<number>();
    let inward = 0, hMin = Infinity, hMax = -Infinity;
    for (const t of [...g.regions].flatMap((r) => byRegion[r])) {
      const [p, q, r] = [vertex(I[3 * t]), vertex(I[3 * t + 1]), vertex(I[3 * t + 2])];
      const off = sub(scale(add(add(p, q), r), 1 / 3), g.def.origin);
      const radial = sub(off, scale(axis, dot(off, axis)));
      const n = cross(sub(q, p), sub(r, p));
      inward -= dot(n, normalize(radial));
      sectors.add(Math.floor(((Math.atan2(dot(radial, y), dot(radial, x)) + Math.PI) / (2 * Math.PI)) * 12) % 12);
      for (const v of [p, q, r]) {
        const h = dot(sub(v, g.def.origin), axis);
        hMin = Math.min(hMin, h);
        hMax = Math.max(hMax, h);
      }
    }
    if (inward <= 0 || sectors.size < 10) continue; // a boss, or only a fillet-like arc
    holes.push({
      def: { ...g.def, axis, hMin, hMax },
      diameter: 2 * g.def.radius,
      depth: hMax - hMin,
      center: add(g.def.origin, scale(axis, (hMin + hMax) / 2)),
    });
  }
  return holes;
}

function withCountersink(hole: Hole, mouths: Mouth[]): Hole {
  if (!mouths.length) return hole;
  const widest = mouths.reduce((a, b) => (b.diameter > a.diameter ? b : a));
  // The measured size is kept, unless it was taken on the cone itself (a shallow plate, where the
  // middle section falls inside the countersink). A drafted bore keeps its middle size.
  const middle = (hole.def.hMin + hole.def.hMax) / 2;
  const onCone = mouths.filter((m) => Math.abs(middle - m.at) < m.depth && m.radius < hole.def.radius - 0.1);
  const hMin = Math.min(hole.def.hMin, ...mouths.map((m) => m.at)), hMax = Math.max(hole.def.hMax, ...mouths.map((m) => m.at));
  const def = { ...hole.def, radius: onCone.length ? Math.min(...onCone.map((m) => m.radius)) : hole.def.radius, hMin, hMax };
  return {
    def,
    diameter: 2 * def.radius,
    depth: hMax - hMin,
    center: add(def.origin, scale(def.axis, (hMin + hMax) / 2)),
    countersink: { diameter: widest.diameter, angleDeg: widest.angleDeg, bothEnds: mouths.length > 1 },
  };
}

/** Note a counterbore on the smaller of two coaxial holes that meet end to end. */
function withCounterbores(holes: Hole[]): Hole[] {
  return holes.map((h) => {
    const axis = h.def.axis;
    const bore = holes.find((o) => {
      const off = sub(o.center, h.center);
      const along = dot(off, axis);
      return (
        o.diameter > h.diameter + 0.8 &&
        Math.abs(dot(o.def.axis, axis)) > 0.999 &&
        Math.hypot(...sub(off, scale(axis, along))) < Math.max(0.3, h.diameter * 0.03) &&
        Math.abs(Math.abs(along) - (h.depth + o.depth) / 2) < 0.4
      );
    });
    return bore ? { ...h, counterbore: { diameter: bore.diameter, depth: bore.depth } } : h;
  });
}

/** Round loops in cross-sections: finds the short or noisy bores that surface fitting misses. */
function sectionHoles(input: MeshData): Hole[] {
  let plan;
  try {
    plan = planFeatures(input);
  } catch {
    return []; // not a prismatic part
  }
  return planHoles(plan);
}

/** The holes and bores of a plan, as hole entries. */
export function planHoles(plan: FeaturePlan): Hole[] {
  const { xAxis, yAxis, zAxis } = plan.frame;
  const bores = plan.levels.flatMap((l) => l.circles.filter((c) => c.bore).map((c) => ({ ...c, from: l.from, to: l.to })));
  return [...plan.holes, ...bores].map((h) => {
    const depth = h.to - h.from;
    const center = add(add(scale(xAxis, h.center[0]), scale(yAxis, h.center[1])), scale(zAxis, (h.from + h.to) / 2));
    return { def: { kind: "cylinder", origin: center, axis: zAxis, radius: h.radius, hMin: -depth / 2, hMax: depth / 2 }, diameter: 2 * h.radius, depth, center };
  });
}

/** Add each hole unless one on the same axis, of the same size and depth range, is listed already. */
function merge(first: Hole[], second: Hole[]): Hole[] {
  const out: Hole[] = [];
  for (const h of [...first, ...second]) {
    const seen = out.some((o) => {
      const off = sub(h.center, o.center);
      const along = dot(off, o.def.axis);
      const radial = Math.hypot(...sub(off, scale(o.def.axis, along)));
      const tol = Math.max(0.3, o.diameter * 0.015);
      return Math.abs(h.diameter - o.diameter) < 2 * tol && Math.abs(dot(h.def.axis, o.def.axis)) > 0.999 && radial < tol && Math.abs(along) < (h.depth + o.depth) / 2 + tol;
    });
    if (!seen) out.push(h);
  }
  return out;
}

/**
 * Bolt circles: 3 or more equal, parallel holes whose centres lie on one circle. Any 3 points and
 * the corners of any rectangle do, so 3 or 4 holes must also be equally spaced.
 */
export function findBoltCircles(holes: Hole[], tolerance = 0.3): BoltCircle[] {
  const out: BoltCircle[] = [];
  const used = new Set<Hole>();
  for (const h of holes) {
    if (used.has(h)) continue;
    const axis = h.def.axis;
    const group = holes.filter((o) => !used.has(o) && Math.abs(o.diameter - h.diameter) < Math.max(0.25, h.diameter * 0.03) && Math.abs(dot(o.def.axis, axis)) > 0.999);
    group.forEach((o) => used.add(o));
    if (group.length < 3) continue;
    const [x, y] = basis(axis);
    const pts = group.map((o) => [dot(sub(o.center, h.center), x), dot(sub(o.center, h.center), y)] as Vec2);
    let fit;
    try {
      fit = fitCircle2D(pts);
    } catch {
      continue; // holes in a straight line
    }
    const [cx, cy] = fit.center;
    if (pts.some((p) => Math.abs(Math.hypot(p[0] - cx, p[1] - cy) - fit.radius) > tolerance)) continue;
    const angles = pts.map((p) => Math.atan2(p[1] - cy, p[0] - cx)).sort((a, c) => a - c);
    const step = (2 * Math.PI) / angles.length;
    const equallySpaced = angles.every((a, i) => Math.abs((angles[(i + 1) % angles.length] - a + 2 * Math.PI) % (2 * Math.PI) - step) < 0.03);
    if (group.length <= 4 && !equallySpaced) continue;
    out.push({ diameter: 2 * fit.radius, center: add(h.center, add(scale(x, cx), scale(y, cy))), axis, count: group.length, holeDiameter: h.diameter, equallySpaced });
  }
  return out;
}
