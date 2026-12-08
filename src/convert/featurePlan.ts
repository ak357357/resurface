/**
 * Plan a step-by-step rebuild of a prismatic part: pick the extrude direction, split the part
 * into levels at its flat faces, take one section per level and pull round holes out as cuts.
 */
import type { Frame, MeshData, Vec2, Vec3 } from "../core/types";
import { add, cross, dot, normalize, scale, sub } from "../core/vec";
import { fitCircle2D } from "../fit/fit2d";
import { sectionMesh } from "../mesh/section";
import { buildTriangleNeighbors } from "../mesh/topology";
import { densify, type Chain } from "../sketch/halfProfile";
import { cleanMesh, defaultTolerance, noiseAngleDeg } from "./index";
import { forAnalysis } from "./analysisMesh";
import { segmentMesh, type Segmentation } from "./segment";

export interface PlanLevel {
  /** heights along the plan normal */
  from: number;
  to: number;
  /** outlines and non-round pockets */
  chains: Chain[];
  /** round outlines that have other material inside them, so they cannot be separate cuts */
  circles: { center: Vec2; radius: number; bore?: boolean }[];
  /** round bosses whose size changes with height (draft), with the pockets inside them */
  tapers: { center: Vec2; r0: number; r1: number; inner: Chain[] }[];
}

export interface PlanHole {
  center: Vec2;
  radius: number;
  from: number;
  to: number;
}

export interface FeaturePlan {
  /** sketch frame at height 0 */
  frame: Frame;
  levels: PlanLevel[];
  holes: PlanHole[];
  meshVolume: number;
}

const inside = (p: Vec2, poly: Vec2[]) => {
  let hit = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const a = poly[i], b = poly[j];
    if (a[1] > p[1] !== b[1] > p[1] && p[0] < a[0] + ((b[0] - a[0]) * (p[1] - a[1])) / (b[1] - a[1])) hit = !hit;
  }
  return hit;
};

/** `done` reuses a segmentation of forAnalysis(input) that the caller already has. */
/** Move each inner level height to the area-weighted mean of the flat triangles around it. */
function refineHeights(mesh: MeshData, n: Vec3, heights: number[], window: number): number[] {
  const P = mesh.positions, I = mesh.indices;
  const sum = heights.map(() => 0), area = heights.map(() => 0);
  for (let t = 0; t < I.length; t += 3) {
    const [a, b, c] = [0, 1, 2].map((k): Vec3 => [P[3 * I[t + k]], P[3 * I[t + k] + 1], P[3 * I[t + k] + 2]]);
    const normal = cross(sub(b, a), sub(c, a));
    const len = Math.hypot(...normal);
    if (!(Math.abs(dot(normal, n)) > 0.99 * len)) continue;
    const h = (dot(a, n) + dot(b, n) + dot(c, n)) / 3;
    for (let i = 1; i + 1 < heights.length; i++)
      if (Math.abs(h - heights[i]) < window) {
        sum[i] += h * len;
        area[i] += len;
      }
  }
  return heights.map((h, i) => (area[i] ? sum[i] / area[i] : h));
}

/** The circle through a loop, or null when the loop is not round. */
function roundLoop(loop: Chain, spacing: number): { center: Vec2; radius: number } | null {
  if (loop.points.length < 8) return null;
  const pts = densify(loop, spacing);
  const fit = fitCircle2D(pts);
  // worn or noisy bores are a little out of round
  const round = pts.every((p) => Math.abs(Math.hypot(p[0] - fit.center[0], p[1] - fit.center[1]) - fit.radius) < Math.max(0.15, fit.radius * 0.02));
  return round ? { center: fit.center, radius: fit.radius } : null;
}

export function planFeatures(input: MeshData, done?: Segmentation): FeaturePlan {
  const tolerance = defaultTolerance(input);
  // sections and volume use the full mesh; only the surface segmentation uses the reduced one
  const { mesh } = cleanMesh(input, tolerance * 0.1);
  const P = mesh.positions, I = mesh.indices;
  const verts: Vec3[] = Array.from({ length: P.length / 3 }, (_, i) => [P[3 * i], P[3 * i + 1], P[3 * i + 2]]);
  const lo = [0, 1, 2].map((c) => verts.reduce((m, v) => Math.min(m, v[c]), Infinity));
  const hi = [0, 1, 2].map((c) => verts.reduce((m, v) => Math.max(m, v[c]), -Infinity));
  const size = Math.hypot(hi[0] - lo[0], hi[1] - lo[1], hi[2] - lo[2]);
  const segment = () => {
    const reduced = cleanMesh(forAnalysis(input), tolerance * 0.1).mesh;
    const neighbors = buildTriangleNeighbors(reduced);
    return segmentMesh(reduced, { tolerance, angleTolDeg: noiseAngleDeg(reduced, neighbors), size, neighbors });
  };
  const seg = done ?? segment();
  const planes = seg.regions.flatMap((r) => (r.surface.kind === "plane" ? [{ n: normalize(r.surface.normal), o: r.surface.origin, area: r.area }] : []));
  if (!planes.length) throw new Error("No flat faces found: this does not look like a prismatic part");

  // candidate extrude directions: the face directions with the most flat area
  const dirs: { n: Vec3; area: number }[] = [];
  for (const p of planes) {
    const same = dirs.find((d) => Math.abs(dot(d.n, p.n)) > 0.995);
    if (same) same.area += p.area;
    else dirs.push({ n: p.n, area: p.area });
  }
  dirs.sort((a, b) => b.area - a.area);

  const options = dirs.slice(0, 3).map(({ n, area }) => {
    // point the direction along +X/+Y/+Z so sketches sit predictably
    const major = [0, 1, 2].reduce((a, b) => (Math.abs(n[b]) > Math.abs(n[a]) ? b : a), 0);
    const normal = n[major] < 0 ? scale(n, -1) : n;
    let min = Infinity, max = -Infinity;
    for (const v of verts) {
      const h = dot(v, normal);
      min = Math.min(min, h);
      max = Math.max(max, h);
    }
    const gap = Math.max(tolerance * 5, size * 0.004);
    const heights = [min];
    for (const h of planes.filter((p) => Math.abs(dot(p.n, normal)) > 0.995).map((p) => dot(p.o, normal)).sort((a, b) => a - b))
      if (h - heights[heights.length - 1] > gap && max - h > gap) heights.push(h);
    heights.push(max);
    return { normal, heights, area };
  });
  // fewest levels wins; ties go to the larger flat area
  options.sort((a, b) => a.heights.length - b.heights.length || b.area - a.area);
  const { normal } = options[0];
  const heights = refineHeights(mesh, normal, options[0].heights, Math.max(0.3, size * 0.002));
  if (heights.length > 12) throw new Error("Too many levels: this part is not simple enough for an automatic tree");

  const x = normalize(cross(Math.abs(normal[1]) < 0.9 ? [0, 1, 0] : [0, 0, 1], normal));
  const frame: Frame = { origin: [0, 0, 0], xAxis: x, yAxis: cross(normal, x), zAxis: normal };
  const spacing = Math.max(0.05, size / 600);
  const levels: PlanLevel[] = [];
  const holes: PlanHole[] = [];

  const loopsAt = (h: number): Chain[] => {
    const origin = scale(normal, h);
    return sectionMesh(mesh, { kind: "plane", origin, normal }).map((pl) => ({
      points: pl.points.map((p) => [dot(sub(p, origin), frame.xAxis), dot(sub(p, origin), frame.yAxis)] as Vec2),
      closed: pl.closed,
    }));
  };

  for (let i = 0; i + 1 < heights.length; i++) {
    const from = heights[i], to = heights[i + 1];
    const loops = loopsAt((from + to) / 2);
    if (loops.some((l) => !l.closed)) throw new Error("The scan has open edges: run Auto Repair first");
    const depths = loops.map((loop, k) => loops.filter((o, j) => j !== k && inside(loop.points[0], o.points)).length);
    const chains: Chain[] = [];
    const circles: PlanLevel["circles"] = [];
    const tapers: PlanLevel["tapers"] = [];
    const used = new Set<number>();
    // sections near both ends show whether a round boss is drafted
    let ends: Chain[][] | undefined;
    loops.forEach((loop, k) => {
      const fit = depths[k] >= 2 && depths[k] % 2 === 0 ? roundLoop(loop, spacing) : null;
      if (!fit) return;
      ends ??= [loopsAt(from + 0.15 * (to - from)), loopsAt(from + 0.85 * (to - from))];
      const [a, b] = ends.map((section) =>
        section.map((l) => roundLoop(l, spacing)).find((c) => c && Math.hypot(c.center[0] - fit.center[0], c.center[1] - fit.center[1]) < 1 && Math.abs(c.radius - fit.radius) < fit.radius * 0.2),
      );
      if (!a || !b || Math.abs(a.radius - b.radius) < 0.3) return;
      const slope = (b.radius - a.radius) / 0.7;
      const inner = loops.flatMap((o, j) => (depths[j] === depths[k] + 1 && inside(o.points[0], loop.points) ? [j] : []));
      // anything nested deeper would need its own boss: leave such a level straight
      if (inner.some((j) => loops.some((o) => o !== loops[j] && inside(o.points[0], loops[j].points)))) return;
      tapers.push({ center: fit.center, r0: a.radius - 0.15 * slope, r1: b.radius + 0.15 * slope, inner: inner.map((j) => loops[j]) });
      [k, ...inner].forEach((j) => used.add(j));
    });
    loops.forEach((loop, k) => {
      if (used.has(k)) return;
      const fit = roundLoop(loop, spacing);
      if (!fit) {
        chains.push(loop);
        return;
      }
      // a cut through a loop with an island inside (a hub inside a rim) would remove the island too
      const island = loops.some((o, j) => j !== k && inside(o.points[0], loop.points));
      if (depths[k] % 2 === 0 || island) circles.push({ ...fit, bore: depths[k] % 2 === 1 });
      else {
        const same = holes.find((h) => Math.abs(h.to - from) < 1e-6 && Math.abs(h.radius - fit.radius) < 0.1 && Math.hypot(h.center[0] - fit.center[0], h.center[1] - fit.center[1]) < 0.1);
        if (same) same.to = to;
        else holes.push({ ...fit, from, to });
      }
    });
    if (chains.length || circles.length) levels.push({ from, to, chains, circles, tapers });
  }
  if (!levels.length) throw new Error("Could not take sections of this part");

  let vol = 0;
  for (let t = 0; t < I.length; t += 3) vol += dot(verts[I[t]], cross(verts[I[t + 1]], verts[I[t + 2]]));
  return { frame, levels, holes, meshVolume: Math.abs(vol / 6) };
}

/** The sketch frame of the plan, moved to height h. */
export const frameAt = (plan: FeaturePlan, h: number): Frame => ({ ...plan.frame, origin: add(plan.frame.origin, scale(plan.frame.zAxis, h)) });
