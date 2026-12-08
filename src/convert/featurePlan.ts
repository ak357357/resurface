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
  const { normal, heights } = options[0];
  if (heights.length > 12) throw new Error("Too many levels: this part is not simple enough for an automatic tree");

  const x = normalize(cross(Math.abs(normal[1]) < 0.9 ? [0, 1, 0] : [0, 0, 1], normal));
  const frame: Frame = { origin: [0, 0, 0], xAxis: x, yAxis: cross(normal, x), zAxis: normal };
  const spacing = Math.max(0.05, size / 600);
  const levels: PlanLevel[] = [];
  const holes: PlanHole[] = [];

  for (let i = 0; i + 1 < heights.length; i++) {
    const from = heights[i], to = heights[i + 1];
    const origin = scale(normal, (from + to) / 2);
    const loops: Chain[] = sectionMesh(mesh, { kind: "plane", origin, normal }).map((pl) => ({
      points: pl.points.map((p) => [dot(sub(p, origin), frame.xAxis), dot(sub(p, origin), frame.yAxis)] as Vec2),
      closed: pl.closed,
    }));
    if (loops.some((l) => !l.closed)) throw new Error("The scan has open edges: run Auto Repair first");
    const chains: Chain[] = [];
    loops.forEach((loop, k) => {
      const depth = loops.filter((o, j) => j !== k && inside(loop.points[0], o.points)).length;
      if (depth % 2 === 1 && loop.points.length >= 8) {
        const pts = densify(loop, spacing);
        const fit = fitCircle2D(pts);
        if (pts.every((p) => Math.abs(Math.hypot(p[0] - fit.center[0], p[1] - fit.center[1]) - fit.radius) < Math.max(0.15, fit.radius * 0.02))) { // worn or noisy bores are a little out of round
          const same = holes.find((h) => Math.abs(h.to - from) < 1e-6 && Math.abs(h.radius - fit.radius) < 0.1 && Math.hypot(h.center[0] - fit.center[0], h.center[1] - fit.center[1]) < 0.1);
          if (same) same.to = to;
          else holes.push({ center: fit.center, radius: fit.radius, from, to });
          return;
        }
      }
      chains.push(loop);
    });
    if (chains.length) levels.push({ from, to, chains });
  }
  if (!levels.length) throw new Error("Could not take sections of this part");

  let vol = 0;
  for (let t = 0; t < I.length; t += 3) vol += dot(verts[I[t]], cross(verts[I[t + 1]], verts[I[t + 2]]));
  return { frame, levels, holes, meshVolume: Math.abs(vol / 6) };
}

/** The sketch frame of the plan, moved to height h. */
export const frameAt = (plan: FeaturePlan, h: number): Frame => ({ ...plan.frame, origin: add(plan.frame.origin, scale(plan.frame.zAxis, h)) });
