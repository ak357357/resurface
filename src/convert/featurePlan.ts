/**
 * Plan a step-by-step rebuild of a prismatic part: pick the extrude direction, split the part
 * into levels at its flat faces, take one section per level and pull round holes out as cuts.
 */
import type { Frame, MeshData, Vec2, Vec3 } from "../core/types";
import { add, cross, dot, normalize, scale, sub } from "../core/vec";
import { fitCircle2D } from "../fit/fit2d";
import { sectionMesh } from "../mesh/section";
import { bounds2, densify, type Chain } from "../sketch/halfProfile";
import { cleanMesh, defaultTolerance } from "./index";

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
  /** every loop of the mid-level section and how many loops surround it */
  loops: Chain[];
  depths: number[];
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
  /** more faces along the axis than a simple part has */
  stacked?: boolean;
}

export const inside = (p: Vec2, poly: Vec2[]) => {
  let hit = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const a = poly[i], b = poly[j];
    if (a[1] > p[1] !== b[1] > p[1] && p[0] < a[0] + ((b[0] - a[0]) * (p[1] - a[1])) / (b[1] - a[1])) hit = !hit;
  }
  return hit;
};

export interface Faces {
  /** unit normal, area and centroid of every triangle */
  normals: Float32Array;
  areas: Float32Array;
  centers: Float32Array;
  total: number;
}

export function faces(mesh: MeshData): Faces {
  const P = mesh.positions, I = mesh.indices, n = I.length / 3;
  const normals = new Float32Array(3 * n), areas = new Float32Array(n), centers = new Float32Array(3 * n);
  let total = 0;
  for (let t = 0; t < n; t++) {
    const a = 3 * I[3 * t], b = 3 * I[3 * t + 1], c = 3 * I[3 * t + 2];
    const ux = P[b] - P[a], uy = P[b + 1] - P[a + 1], uz = P[b + 2] - P[a + 2];
    const vx = P[c] - P[a], vy = P[c + 1] - P[a + 1], vz = P[c + 2] - P[a + 2];
    const x = uy * vz - uz * vy, y = uz * vx - ux * vz, z = ux * vy - uy * vx;
    const l = Math.hypot(x, y, z) || 1;
    normals.set([x / l, y / l, z / l], 3 * t);
    for (let k = 0; k < 3; k++) centers[3 * t + k] = (P[a + k] + P[b + k] + P[c + k]) / 3;
    areas[t] = l / 2;
    total += l / 2;
  }
  return { normals, areas, centers, total };
}

const along = (v: Float32Array, t: number, d: Vec3) => v[3 * t] * d[0] + v[3 * t + 1] * d[1] + v[3 * t + 2] * d[2];

/** Directions that many triangles face: candidates for the extrude or revolve axis. */
function faceDirections(f: Faces): Vec3[] {
  const bins = new Map<string, { sum: Vec3; area: number }>();
  for (let t = 0; t < f.areas.length; t++) {
    let n: Vec3 = [f.normals[3 * t], f.normals[3 * t + 1], f.normals[3 * t + 2]];
    const major = Math.abs(n[0]) > Math.abs(n[1]) ? (Math.abs(n[0]) > Math.abs(n[2]) ? 0 : 2) : Math.abs(n[1]) > Math.abs(n[2]) ? 1 : 2;
    if (n[major] < 0) n = scale(n, -1);
    const key = n.map((v) => Math.round(v * 20)).join();
    const bin = bins.get(key) ?? bins.set(key, { sum: [0, 0, 0], area: 0 }).get(key)!;
    bin.sum = add(bin.sum, scale(n, f.areas[t]));
    bin.area += f.areas[t];
  }
  const out: Vec3[] = [];
  for (const b of [...bins.values()].sort((a, c) => c.area - a.area)) {
    const d = normalize(b.sum);
    if (out.every((o) => Math.abs(dot(o, d)) < 0.99)) out.push(d);
    if (out.length === 6) break;
  }
  return out;
}

/** Share of the surface that is square to `d` or runs along it (what an extrusion makes). */
function extrudeScore(f: Faces, d: Vec3): number {
  let sum = 0;
  for (let t = 0; t < f.areas.length; t++) {
    const c = Math.abs(along(f.normals, t, d));
    if (c > 0.99 || c < 0.1) sum += f.areas[t];
  }
  return sum / f.total;
}

/** Heights of the flat faces square to `d`, between the two ends of the part. */
function flatHeights(f: Faces, d: Vec3, min: number, max: number, gap: number): number[] {
  const bin = gap / 8, bins = new Map<number, [number, number]>();
  for (let t = 0; t < f.areas.length; t++) {
    if (Math.abs(along(f.normals, t, d)) < 0.99) continue;
    const h = along(f.centers, t, d), key = Math.round(h / bin);
    const b = bins.get(key) ?? bins.set(key, [0, 0]).get(key)!;
    b[0] += f.areas[t];
    b[1] += f.areas[t] * h;
  }
  const taken = new Set<number>(), found: number[] = [];
  for (const [key] of [...bins].sort((a, c) => c[1][0] - a[1][0])) {
    if (taken.has(key)) continue;
    let area = 0, sum = 0;
    for (let k = key - 8; k <= key + 8; k++) {
      const b = bins.get(k);
      if (!b || taken.has(k)) continue;
      taken.add(k);
      area += b[0];
      sum += b[1];
    }
    if (area > f.total * 0.002) found.push(sum / area);
  }
  found.sort((a, c) => a - c);
  // the extreme vertex of a scan is a noise peak: end on the flat face there, if there is one
  const bottom = endFace(f, d, min, found.find((h) => h - min <= gap), gap);
  const top = endFace(f, d, max, [...found].reverse().find((h) => max - h <= gap), gap);
  const out = [bottom];
  for (const h of found) if (h - out[out.length - 1] > gap && top - h > gap) out.push(h);
  out.push(top);
  return out;
}

/**
 * The height at which the part ends: that of the flat face next to its extreme point. A domed or
 * pointed end also has a few triangles square to `d`, but spread in height and ringed by sloping
 * ones; there the extreme stays.
 */
function endFace(f: Faces, d: Vec3, extreme: number, face: number | undefined, gap: number): number {
  if (face === undefined) return extreme;
  let flat = 0, tight = 0, sloped = 0;
  for (let t = 0; t < f.areas.length; t++) {
    const c = Math.abs(along(f.normals, t, d));
    if (c < 0.9) continue;
    const h = along(f.centers, t, d);
    if (c < 0.99) {
      if (Math.abs(h - extreme) <= 4 * gap) sloped += f.areas[t];
    } else if (Math.abs(h - face) <= gap) {
      flat += f.areas[t];
      if (Math.abs(h - face) <= gap / 4) tight += f.areas[t];
    }
  }
  return tight >= 0.8 * flat && sloped < tight ? face : extreme;
}

/** The circle through a loop, or null when the loop is not round. */
export function roundLoop(loop: Chain, spacing: number): { center: Vec2; radius: number } | null {
  if (loop.points.length < 8) return null;
  const pts = densify(loop, spacing);
  const fit = fitCircle2D(pts);
  // worn or noisy bores are a little out of round
  const round = pts.every((p) => Math.abs(Math.hypot(p[0] - fit.center[0], p[1] - fit.center[1]) - fit.radius) < Math.max(0.15, fit.radius * 0.02));
  return round ? { center: fit.center, radius: fit.radius } : null;
}

/** `axis` fixes the extrude/revolve direction when the caller has measured it more exactly. */
/** Share of the points of one section that lie further than `tol` from the other section. */
function moved(a: Chain[], b: Chain[], tol: number): number {
  const cell = 2 * tol, grid = new Map<string, Vec2[]>();
  for (const loop of b)
    for (const p of densify(loop, tol)) {
      const key = `${Math.floor(p[0] / cell)},${Math.floor(p[1] / cell)}`;
      (grid.get(key) ?? grid.set(key, []).get(key)!).push(p);
    }
  let far = 0, total = 0;
  for (const loop of a)
    for (const p of densify(loop, tol)) {
      const i = Math.floor(p[0] / cell), j = Math.floor(p[1] / cell);
      let near = false;
      for (let di = -1; di <= 1 && !near; di++)
        for (let dj = -1; dj <= 1 && !near; dj++) near = !!grid.get(`${i + di},${j + dj}`)?.some((q) => Math.hypot(q[0] - p[0], q[1] - p[1]) < 1.4 * tol);
      total++;
      if (!near) far++;
    }
  return total ? far / total : 0;
}

/** Cut levels in half while their outline changes with height (draft, fillets, side features). */
function refine(heights: number[], section: (h: number) => Chain[], tol: number, thinnest: number, limit: number): number[] {
  const out = [heights[0]];
  const split = (from: number, to: number) => {
    if (to - from >= 2 * thinnest && out.length < limit) {
      const [a, b] = [section(from + 0.15 * (to - from)), section(to - 0.15 * (to - from))];
      if (Math.max(moved(a, b, tol), moved(b, a, tol)) > 0.04) {
        split(from, (from + to) / 2);
        split((from + to) / 2, to);
        return;
      }
    }
    out.push(to);
  };
  for (let i = 0; i + 1 < heights.length; i++) split(heights[i], heights[i + 1]);
  return out;
}

/**
 * A hole is seen level by level, so one whose floor is too small to make a level of its own comes out
 * short. Follow every hole end that is inside the part while the same round hole is still there.
 */
function blindDepths(
  holes: PlanHole[],
  loopsAt: (h: number) => Chain[],
  mesh: MeshData,
  f: Faces,
  frame: Frame,
  spacing: number,
  bottom: number,
  top: number,
  step: number,
): PlanHole[] {
  const cache = new Map<number, Chain[]>();
  const section = (h: number) => cache.get(h) ?? cache.set(h, loopsAt(h)).get(h)!;
  const goesOn = (hole: PlanHole, h: number): boolean => {
    const loops = section(h);
    return loops.some((loop) => {
      if (!loop.closed || loops.filter((o) => o !== loop && inside(loop.points[0], o.points)).length % 2 !== 1) return false;
      const c = roundLoop(loop, spacing);
      return !!c && Math.abs(c.radius - hole.radius) < Math.max(0.1, 0.02 * hole.radius) && Math.hypot(c.center[0] - hole.center[0], c.center[1] - hole.center[1]) < Math.max(0.15, 0.03 * hole.radius);
    });
  };
  /** height of the flat floor inside the hole near h, if the scan has one */
  const floor = (hole: PlanHole, h: number): number => {
    let area = 0, sum = 0;
    for (let t = 0; t < f.areas.length; t++) {
      if (Math.abs(along(f.normals, t, frame.zAxis)) < 0.99) continue;
      const z = along(f.centers, t, frame.zAxis);
      if (Math.abs(z - h) > 0.3) continue;
      if (Math.hypot(along(f.centers, t, frame.xAxis) - hole.center[0], along(f.centers, t, frame.yAxis) - hole.center[1]) > 0.9 * hole.radius) continue;
      area += f.areas[t];
      sum += f.areas[t] * z;
    }
    return area > 0.2 * hole.radius ** 2 ? sum / area : h;
  };
  const follow = (hole: PlanHole, start: number, end: number): number => {
    const s = Math.sign(end - start);
    let seen = start;
    while (Math.abs(end - seen) > 0.05) {
      // sections are never taken exactly on the end face of the part
      let next = seen + s * Math.min(step, Math.abs(end - seen) - 0.02);
      if (goesOn(hole, next)) {
        seen = next;
        continue;
      }
      while (Math.abs(next - seen) > 0.01) {
        const mid = (seen + next) / 2;
        if (goesOn(hole, mid)) seen = mid;
        else next = mid;
      }
      return Math.abs(seen - start) < 0.05 ? start : floor(hole, seen);
    }
    return Math.abs(end - start) < 0.05 ? start : end;
  };
  const out: PlanHole[] = [];
  for (const h of holes) {
    const from = h.from - bottom > 0.05 ? follow(h, h.from, bottom) : h.from;
    const to = top - h.to > 0.05 ? follow(h, h.to, top) : h.to;
    const same = out.find((o) => Math.abs(o.radius - h.radius) < 0.1 && Math.hypot(o.center[0] - h.center[0], o.center[1] - h.center[1]) < 0.1 && from < o.to + 0.05 && to > o.from - 0.05);
    if (same) Object.assign(same, { from: Math.min(same.from, from), to: Math.max(same.to, to) });
    else out.push({ ...h, from, to });
  }
  return out;
}

/** `detail` follows the shape more closely with thinner levels. */
export function planFeatures(input: MeshData, axis?: Vec3, detail = false): FeaturePlan {
  const tolerance = defaultTolerance(input);
  const { mesh } = cleanMesh(input, tolerance * 0.1);
  const P = mesh.positions, I = mesh.indices;
  const verts: Vec3[] = Array.from({ length: P.length / 3 }, (_, i) => [P[3 * i], P[3 * i + 1], P[3 * i + 2]]);
  const lo = [0, 1, 2].map((c) => verts.reduce((m, v) => Math.min(m, v[c]), Infinity));
  const hi = [0, 1, 2].map((c) => verts.reduce((m, v) => Math.max(m, v[c]), -Infinity));
  const size = Math.hypot(hi[0] - lo[0], hi[1] - lo[1], hi[2] - lo[2]);
  const f = faces(mesh);

  const options = (axis ? [axis] : faceDirections(f)).map((d) => {
    // point the direction along +X/+Y/+Z so sketches sit predictably
    const major = [0, 1, 2].reduce((a, b) => (Math.abs(d[b]) > Math.abs(d[a]) ? b : a), 0);
    const normal = d[major] < 0 ? scale(d, -1) : d;
    let min = Infinity, max = -Infinity;
    for (const v of verts) {
      const h = dot(v, normal);
      min = Math.min(min, h);
      max = Math.max(max, h);
    }
    return { normal, heights: flatHeights(f, normal, min, max, Math.max(tolerance * 5, size * 0.004)), score: extrudeScore(f, normal) };
  });
  // the direction that explains most of the surface wins; ties go to the fewest levels
  const best = Math.max(...options.map((o) => o.score));
  const { normal, heights: faceHeights } = options.filter((o) => o.score > best - 0.02).sort((a, b) => a.heights.length - b.heights.length || b.score - a.score)[0];
  if (best < 0.3) throw new Error("No clear flat faces: this does not look like a machined part");

  const x = normalize(cross(Math.abs(normal[1]) < 0.9 ? [0, 1, 0] : [0, 0, 1], normal));
  const frame: Frame = { origin: [0, 0, 0], xAxis: x, yAxis: cross(normal, x), zAxis: normal };
  // a long shaft (crankshaft, camshaft) has many faces stacked along its length and may have more levels
  const span = (d: Vec3) => {
    let min = Infinity, max = -Infinity;
    for (const v of verts) {
      const h = dot(v, d);
      min = Math.min(min, h);
      max = Math.max(max, h);
    }
    return max - min;
  };
  const long = span(normal) > 2.5 * Math.max(span(frame.xAxis), span(frame.yAxis));
  if (faceHeights.length > (long ? 48 : 16)) throw new Error("Too many levels: this part is not simple enough for an automatic tree");
  const spacing = Math.max(0.05, size / 600);
  const levels: PlanLevel[] = [];
  const holes: PlanHole[] = [];

  // specks (a stray scrap of scan, a pinhole) are not features
  const speck = Math.max(0.5, 10 * tolerance);
  const loopsAt = (h: number): Chain[] => {
    const origin = scale(normal, h);
    return sectionMesh(mesh, { kind: "plane", origin, normal })
      .map((pl) => ({
        points: pl.points.map((p) => [dot(sub(p, origin), frame.xAxis), dot(sub(p, origin), frame.yAxis)] as Vec2),
        closed: pl.closed,
      }))
      .filter((loop) => {
        const { min, max } = bounds2(loop.points);
        return Math.hypot(max[0] - min[0], max[1] - min[1]) >= speck;
      });
  };

  const heights = detail ? refine(faceHeights, loopsAt, Math.max(0.3, size * 0.0012), Math.max(0.8, size * 0.004), long ? 96 : 48) : faceHeights;

  for (let i = 0; i + 1 < heights.length; i++) {
    const from = heights[i], to = heights[i + 1];
    const loops = loopsAt((from + to) / 2);
    if (loops.some((l) => !l.closed)) throw new Error("The scan has open edges: run Auto Repair, or scan the missing area.");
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
    if (chains.length || circles.length) levels.push({ from, to, chains, circles, tapers, loops, depths });
  }
  if (!levels.length) throw new Error("Could not take sections of this part");
  holes.splice(0, holes.length, ...blindDepths(holes, loopsAt, mesh, f, frame, spacing, heights[0], heights[heights.length - 1], Math.min(1, Math.max(0.25, size / 200))));

  let vol = 0;
  for (let t = 0; t < I.length; t += 3) vol += dot(verts[I[t]], cross(verts[I[t + 1]], verts[I[t + 2]]));
  return { frame, levels, holes, meshVolume: Math.abs(vol / 6), stacked: faceHeights.length > 16 };
}

/**
 * Share of the volume a plan gets wrong, judged from the cross-section area at evenly spaced
 * heights against the area of the level that stands there.
 */
export function levelError(mesh: MeshData, plan: FeaturePlan): number {
  const area = (pts: Vec2[]) => Math.abs(pts.reduce((s, p, i) => s + p[0] * pts[(i + 1) % pts.length][1] - pts[(i + 1) % pts.length][0] * p[1], 0) / 2);
  const material = (loops: Chain[], depths: number[]) => loops.reduce((s, l, i) => s + (depths[i] % 2 ? -1 : 1) * area(l.points), 0);
  const { xAxis, yAxis, zAxis } = plan.frame;
  const from = plan.levels[0].from, to = plan.levels[plan.levels.length - 1].to, n = 120;
  let wrong = 0, all = 0;
  for (let k = 0; k < n; k++) {
    const h = from + ((k + 0.5) / n) * (to - from);
    const origin = scale(zAxis, h);
    const loops = sectionMesh(mesh, { kind: "plane", origin, normal: zAxis }).map((pl) => ({ points: pl.points.map((p): Vec2 => [dot(sub(p, origin), xAxis), dot(sub(p, origin), yAxis)]), closed: pl.closed }));
    const here = material(loops, loops.map((l, i) => loops.filter((o, j) => j !== i && inside(l.points[0], o.points)).length));
    const level = plan.levels.find((l) => h >= l.from && h <= l.to);
    wrong += Math.abs(here - (level ? material(level.loops, level.depths) : 0));
    all += here;
  }
  return all > 0 ? wrong / all : 0;
}

/** The sketch frame of the plan, moved to height h. */
export const frameAt = (plan: FeaturePlan, h: number): Frame => ({ ...plan.frame, origin: add(plan.frame.origin, scale(plan.frame.zAxis, h)) });
