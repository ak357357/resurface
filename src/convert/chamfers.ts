/**
 * Chamfers along the outer edge of the first and last face of an extruded part. The level plan
 * builds the full outline up to the face, so a chamfer shows as a thin band the plan ignores. The
 * band is measured here: how far the section has moved in from the outline at a few depths below
 * the face. A straight run of those values is a chamfer (a fillet curves, noise scatters).
 */
import type { MeshData, Vec2, Vec3 } from "../core/types";
import { add, scale, sub, dot } from "../core/vec";
import type { TessellationEdge } from "../cad/kernelTypes";
import { sectionMesh } from "../mesh/section";
import type { FeaturePlan } from "./featurePlan";
import { inside } from "./featurePlan";

export interface EdgeChamfer {
  /** setback on the face */
  distance: number;
  /** the edges to chamfer, as 3D runs of the outline on the face */
  loops: Vec3[][];
}

/** Depths below the face at which the section is compared with the outline. */
const D1 = 0.15, D2 = 0.45, D3 = 1.05;
const MAX_POINTS = 600;

/** Shortest distance from p to the closed polylines. */
function distanceTo(p: Vec2, loops: Vec2[][]): number {
  let best = Infinity;
  for (const l of loops)
    for (let i = 0; i < l.length; i++) {
      const a = l[i], b = l[(i + 1) % l.length];
      const abx = b[0] - a[0], aby = b[1] - a[1], len2 = abx * abx + aby * aby || 1e-12;
      const t = Math.max(0, Math.min(1, ((p[0] - a[0]) * abx + (p[1] - a[1]) * aby) / len2));
      best = Math.min(best, Math.hypot(p[0] - a[0] - abx * t, p[1] - a[1] - aby * t));
    }
  return best;
}

/** Length of an open polyline. */
const perimeter = (pts: Vec2[]): number => pts.slice(1).reduce((s, p, i) => s + Math.hypot(p[0] - pts[i][0], p[1] - pts[i][1]), 0);

const median = (v: number[]): number => [...v].sort((a, b) => a - b)[Math.floor(v.length / 2)];

/**
 * Chamfers along the outer outline of the first and last level. Each outline point is tested on
 * its own, since a chamfer often runs along one side only: a 45 degree bevel of size c puts the
 * section c - d inside the outline at depth d, so the distances at three depths must fall in step
 * with the depth (a fillet falls faster at first, a scan ripple does not fall at all).
 */
export function findEdgeChamfers(mesh: MeshData, plan: FeaturePlan): EdgeChamfer[] {
  if (!plan.levels.length) return [];
  const { xAxis, yAxis, zAxis } = plan.frame;
  const out: EdgeChamfer[] = [];
  const first = plan.levels[0], last = plan.levels[plan.levels.length - 1];
  const thickness = last.to - first.from;
  if (thickness < 4 * D3) return out;
  for (const { level, h, into } of [{ level: first, h: first.from, into: 1 }, { level: last, h: last.to, into: -1 }]) {
    // outer outlines only: closed loops that no other loop surrounds
    const outer = level.loops.filter((l) => l.closed && l.points.length > 8 && !level.loops.some((o) => o !== l && o.closed && inside(l.points[0], o.points)));
    if (!outer.length) continue;
    const sectionAt = (d: number): Vec2[][] => {
      const origin = scale(zAxis, h + into * d);
      return sectionMesh(mesh, { kind: "plane", origin, normal: zAxis }).filter((l) => l.closed).map((l) => l.points.map((p): Vec2 => [dot(sub(p, origin), xAxis), dot(sub(p, origin), yAxis)]));
    };
    const [s1, s2, s3] = [sectionAt(D1), sectionAt(D2), sectionAt(D3)];
    const runs: { size: number; points: Vec2[] }[] = [];
    for (const loop of outer) {
      const step = Math.max(1, Math.ceil(loop.points.length / MAX_POINTS));
      const pts = loop.points.filter((_, i) => i % step === 0);
      const sizes = pts.map((p) => {
        const i1 = distanceTo(p, s1), i2 = distanceTo(p, s2);
        // 45 degrees: the inset falls by the depth step; at least 0.4 mm left at the first depth
        if (i1 < 0.4 || Math.abs(i1 - i2 - (D2 - D1)) > 0.12) return 0;
        const size = i1 + D1;
        // a bigger bevel must go on falling at the third depth too
        if (size > D3 + 0.3 && Math.abs(distanceTo(p, s3) - (size - D3)) > 0.15) return 0;
        return size;
      });
      let i = 0;
      while (i < pts.length) {
        if (!sizes[i]) { i++; continue; }
        let j = i;
        while (j + 1 < pts.length && sizes[j + 1]) j++;
        // a run shorter than a few millimetres is a corner artefact, not an edge
        const run = pts.slice(i, j + 1);
        if (run.length >= 3 && perimeter(run) > 3 * Math.max(...sizes.slice(i, j + 1))) runs.push({ size: median(sizes.slice(i, j + 1)), points: run });
        i = j + 1;
      }
    }
    if (!runs.length) continue;
    // the biggest group of runs with one size is one chamfer pass
    const lead = runs.reduce((a, r) => (perimeter(r.points) > perimeter(a.points) ? r : a)).size;
    const same = runs.filter((r) => Math.abs(r.size - lead) < 0.25 * lead);
    out.push({
      distance: median(same.map((r) => r.size)),
      loops: same.map((r) => r.points.map((p) => add(add(scale(xAxis, p[0]), scale(yAxis, p[1])), scale(zAxis, h)))),
    });
  }
  return out;
}

/** Ids of the tessellated edges that run along one of the loops (their middle lies on it). */
export function pickEdges(edges: TessellationEdge[], loops: Vec3[][], tolerance: number): number[] {
  const near = (p: Vec3): boolean => {
    for (const loop of loops)
      for (let i = 0; i + 1 < loop.length; i++) {
        const a = loop[i], b = loop[i + 1];
        const ab = sub(b, a), len2 = dot(ab, ab) || 1e-12;
        const t = Math.max(0, Math.min(1, dot(sub(p, a), ab) / len2));
        const q = add(a, scale(ab, t));
        if (Math.hypot(p[0] - q[0], p[1] - q[1], p[2] - q[2]) < tolerance) return true;
      }
    return false;
  };
  return edges
    .filter((e) => {
      const n = e.points.length / 3;
      if (n < 2) return false;
      // every sampled point of the edge must lie on a loop, so an edge crossing the part is not taken
      for (const f of [0.25, 0.5, 0.75]) {
        const k = Math.min(n - 1, Math.round(f * (n - 1)));
        if (!near([e.points[3 * k], e.points[3 * k + 1], e.points[3 * k + 2]])) return false;
      }
      return true;
    })
    .map((e) => e.id);
}
