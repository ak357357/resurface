/**
 * Feature wizards: one editable feature from the triangles the user selected, the way other
 * scan-to-CAD programs work. Pure functions so they run in a worker and can be tested.
 */
import type { Frame, MeshData, Vec2, Vec3 } from "../core/types";
import { add, cross, dot, normalize, scale, sub } from "../core/vec";
import { jacobiEigen } from "../fit/common";
import { fitCircle2D } from "../fit/fit2d";
import { fitCylinder, fitCylinderWithAxis, fitPlane } from "../fit/primitives";
import { sectionMesh } from "../mesh/section";
import { cleanMesh, defaultTolerance } from "./index";
import { addLine, addPoint, createSketch, ensureOrigin, findNearest } from "../sketch/model";
import { simplifyPolyline } from "../sketch/simplify";
import { forAnalysis } from "./analysisMesh";
import { inside, roundLoop } from "./featurePlan";
import type { SolidFeature, TreeStep } from "./partPlan";
import { levelSketch } from "./treeSketch";

/** The selected triangles: centres, outward normals, areas and corner points. */
export interface Region {
  centers: Vec3[];
  normals: Vec3[];
  areas: number[];
  points: Float32Array;
}

export interface WizardOptions {
  /** round lengths and diameters to this many mm; 0 keeps the measured values */
  round?: number;
  operation?: "auto" | "add" | "cut";
}

export interface WizardResult extends TreeStep {
  feature: SolidFeature;
  info: [string, string][];
}

export function regionOf(mesh: MeshData, selected: Uint8Array): Region {
  const P = mesh.positions, I = mesh.indices;
  const out = { centers: [] as Vec3[], normals: [] as Vec3[], areas: [] as number[], points: new Float32Array(0) };
  const used = new Set<number>();
  for (let t = 0; t < selected.length; t++) {
    if (!selected[t]) continue;
    const [a, b, c] = [0, 1, 2].map((k): Vec3 => {
      const v = I[3 * t + k];
      used.add(v);
      return [P[3 * v], P[3 * v + 1], P[3 * v + 2]];
    });
    const n = cross(sub(b, a), sub(c, a));
    const len = Math.hypot(...n);
    if (len < 1e-12) continue;
    out.centers.push([(a[0] + b[0] + c[0]) / 3, (a[1] + b[1] + c[1]) / 3, (a[2] + b[2] + c[2]) / 3]);
    out.normals.push(scale(n, 1 / len));
    out.areas.push(len / 2);
  }
  if (!out.areas.length) throw new Error("Select a larger region on the scan first");
  const step = Math.max(1, Math.floor(used.size / 4000));
  const points: number[] = [];
  let i = 0;
  for (const v of used) if (i++ % step === 0) points.push(P[3 * v], P[3 * v + 1], P[3 * v + 2]);
  out.points = Float32Array.from(points);
  return out;
}

/** A direction within 0.1 degree of a world axis is that axis: measured faces then meet exactly. */
const snapped = (d: Vec3): Vec3 => {
  const major = [0, 1, 2].reduce((a, b) => (Math.abs(d[b]) > Math.abs(d[a]) ? b : a), 0);
  return Math.abs(d[major]) > 0.9999985 ? ([0, 1, 2].map((i) => (i === major ? Math.sign(d[major]) : 0)) as Vec3) : d;
};

/** Triangle centres packed as xyz: they lie inside the surface, away from its border. */
export const centresOf = (r: Region): Float32Array => Float32Array.from(r.centers.flat());

export const roundTo = (v: number, step = 0): number => (step > 0 ? +(Math.round(v / step) * step).toFixed(4) : v);

const pointsOf = (r: Region): Vec3[] => Array.from({ length: r.points.length / 3 }, (_, i) => [r.points[3 * i], r.points[3 * i + 1], r.points[3 * i + 2]]);

/** Axis of a surface of revolution: the line that all the surface normals pass through. */
function revolutionAxis(r: Region): { origin: Vec3; dir: Vec3 } | null {
  const total = r.areas.reduce((a, b) => a + b, 0);
  const mean = r.centers.reduce((m, c, i): Vec3 => add(m, scale(c, r.areas[i] / total)), [0, 0, 0] as Vec3);
  const A = new Float64Array(9), B = new Float64Array(9), C = new Float64Array(9);
  r.centers.forEach((c, i) => {
    const n = r.normals[i], m = cross(sub(c, mean), n), w = r.areas[i];
    for (let j = 0; j < 3; j++)
      for (let k = 0; k < 3; k++) {
        A[3 * j + k] += w * n[j] * n[k];
        B[3 * j + k] += w * n[j] * m[k];
        C[3 * j + k] += w * m[j] * m[k];
      }
  });
  // minimise |n.moment + m.dir| with |dir| = 1: solve the moment out, then take the smallest eigenvector
  const { values, vectors } = jacobiEigen(A, 3);
  const big = Math.max(...values);
  const inv = new Float64Array(9);
  for (let e = 0; e < 3; e++) {
    if (values[e] < big * 1e-6) continue;
    for (let j = 0; j < 3; j++) for (let k = 0; k < 3; k++) inv[3 * j + k] += (vectors[e][j] * vectors[e][k]) / values[e];
  }
  const mul = (X: Float64Array, Y: Float64Array) => Float64Array.from({ length: 9 }, (_, i) => [0, 1, 2].reduce((s, k) => s + X[3 * Math.floor(i / 3) + k] * Y[3 * k + (i % 3)], 0));
  const Bt = Float64Array.from({ length: 9 }, (_, i) => B[3 * (i % 3) + Math.floor(i / 3)]);
  const AiB = mul(inv, B);
  const BtAiB = mul(Bt, AiB);
  const reduced = jacobiEigen(C.map((v, i) => v - BtAiB[i]), 3);
  const lowest = reduced.values.indexOf(Math.min(...reduced.values));
  const dir = normalize(Array.from(reduced.vectors[lowest]) as Vec3);
  const moment = [0, 1, 2].map((j) => -(AiB[3 * j] * dir[0] + AiB[3 * j + 1] * dir[1] + AiB[3 * j + 2] * dir[2])) as Vec3;
  const origin = add(mean, cross(dir, moment));
  return Number.isFinite(origin[0]) ? { origin, dir } : null;
}

const radialOf = (p: Vec3, origin: Vec3, dir: Vec3) => {
  const d = sub(p, origin), z = dot(d, dir), out = sub(d, scale(dir, z));
  return { z, r: Math.hypot(...out), out };
};

export interface FilletFit {
  radius: number;
  /** "straight" runs along a line, "circular" around a boss or hole */
  kind: "straight" | "circular";
  rms: number;
}

/** Radius of a fillet from a selection that stays on the rounded surface. */
export function fitFilletRegion(r: Region): FilletFit {
  const fits: FilletFit[] = [];
  try {
    // on a straight fillet every normal is square to the edge: that direction is the axis
    const spread = new Float64Array(9);
    r.normals.forEach((n, i) => {
      for (let j = 0; j < 3; j++) for (let k = 0; k < 3; k++) spread[3 * j + k] += r.areas[i] * n[j] * n[k];
    });
    const { values, vectors } = jacobiEigen(spread, 3);
    if (values[0] < 0.02 * values[1]) {
      const c = fitCylinderWithAxis(r.points, Array.from(vectors[0]) as Vec3);
      fits.push({ radius: c.def.radius, kind: "straight", rms: c.stats.rms });
      if (c.stats.rms < c.def.radius * 0.05) return fits[0];
    }
  } catch {
    /* not close to a cylinder */
  }
  const axis = revolutionAxis(r);
  if (axis) {
    try {
      const circle = fitCircle2D(pointsOf(r).map((p): Vec2 => {
        const q = radialOf(p, axis.origin, axis.dir);
        return [q.r, q.z];
      }));
      fits.push({ radius: circle.radius, kind: "circular", rms: circle.rms });
    } catch {
      /* the profile is a straight line */
    }
  }
  // a straight fillet also has circular fits with huge radii: keep the closer one
  const best = fits.filter((f) => Number.isFinite(f.rms) && f.radius > 0).sort((a, b) => a.rms - b.rms || a.radius - b.radius)[0];
  if (!best || best.rms > best.radius * 0.15) throw new Error("This selection is not a fillet: keep it on the rounded surface only");
  return best;
}

/** Body edges that the selected rounded surface wraps around: each point votes for its nearest edge. */
export function filletEdges(edges: { id: number; points: Float32Array }[], region: Float32Array, radius: number): number[] {
  const count = region.length / 3, step = Math.max(1, Math.floor(count / 600));
  const votes = new Map<number, number>();
  let cast = 0;
  for (let i = 0; i < count; i += step) {
    const p = [region[3 * i], region[3 * i + 1], region[3 * i + 2]];
    let best = -1, near = radius * 1.15 + 0.3;
    for (const e of edges)
      for (let j = 0; j + 5 < e.points.length; j += 3) {
        const a = e.points.subarray(j, j + 3), b = e.points.subarray(j + 3, j + 6);
        const d = [b[0] - a[0], b[1] - a[1], b[2] - a[2]];
        const t = Math.max(0, Math.min(1, ((p[0] - a[0]) * d[0] + (p[1] - a[1]) * d[1] + (p[2] - a[2]) * d[2]) / (d[0] * d[0] + d[1] * d[1] + d[2] * d[2] || 1)));
        const dist = Math.hypot(p[0] - a[0] - t * d[0], p[1] - a[1] - t * d[1], p[2] - a[2] - t * d[2]);
        if (dist < near) [best, near] = [e.id, dist];
      }
    if (best >= 0) {
      votes.set(best, (votes.get(best) ?? 0) + 1);
      cast++;
    }
  }
  const voted = [...votes].filter(([, n]) => n >= Math.max(3, cast * 0.1)).sort((a, b) => b[1] - a[1]);
  // the selection must run along the edge: this drops seam lines that only start inside it
  const reach = radius * 1.15 + 0.3;
  const covered = voted.filter(([id]) => {
    const line = edges.find((e) => e.id === id)!.points;
    let near = 0, all = 0;
    for (let j = 0; j + 5 < line.length; j += 3) {
      const pieces = Math.max(1, Math.ceil(Math.hypot(line[j + 3] - line[j], line[j + 4] - line[j + 1], line[j + 5] - line[j + 2]) / (radius / 2)));
      for (let i = 0; i < pieces; i++, all++) {
        const q = [0, 1, 2].map((d) => line[j + d] + ((i + 0.5) / pieces) * (line[j + 3 + d] - line[j + d]));
        for (let m = 0; m < count; m += step)
          if (Math.hypot(region[3 * m] - q[0], region[3 * m + 1] - q[1], region[3 * m + 2] - q[2]) < reach) {
            near++;
            break;
          }
      }
    }
    return near >= 0.5 * all;
  });
  return (covered.length ? covered : voted.slice(0, 1)).map(([id]) => id);
}

// ---------------------------------------------------------------- sections

interface Loop {
  points: Vec2[];
  area: number;
  length: number;
  center: Vec2;
}

function loopOf(points: Vec2[]): Loop {
  let area = 0, length = 0, x = 0, y = 0;
  const [ox, oy] = points[0];
  points.forEach((p, i) => {
    const q = points[(i + 1) % points.length];
    const w = (p[0] - ox) * (q[1] - oy) - (q[0] - ox) * (p[1] - oy);
    area += w / 2;
    length += Math.hypot(q[0] - p[0], q[1] - p[1]);
    x += (p[0] + q[0] - 2 * ox) * w;
    y += (p[1] + q[1] - 2 * oy) * w;
  });
  // the centre of the enclosed area does not depend on how the points are spread along the outline
  const center: Vec2 = area ? [ox + x / (6 * area), oy + y / (6 * area)] : [ox, oy];
  return { points, area: Math.abs(area), length, center };
}

function slicer(mesh: MeshData, frame: Frame) {
  return (h: number): Loop[] => {
    const origin = add(frame.origin, scale(frame.zAxis, h));
    return sectionMesh(mesh, { kind: "plane", origin, normal: frame.zAxis })
      .filter((pl) => pl.closed && pl.points.length > 2)
      .map((pl) => loopOf(pl.points.map((p): Vec2 => [dot(sub(p, origin), frame.xAxis), dot(sub(p, origin), frame.yAxis)])));
  };
}

const around = (loops: Loop[], p: Vec2) => loops.filter((l) => inside(p, l.points)).sort((a, b) => a.area - b.area);
const within = (loops: Loop[], outer: Loop) => loops.filter((l) => l !== outer && l.area < outer.area && inside(l.points[0], outer.points));

/** Reducing a large scan takes seconds: keep the last one for the next click. */
let prepared: { key: string; value: { mesh: MeshData; size: number } } | null = null;

function prepare(input: MeshData): { mesh: MeshData; size: number } {
  const P0 = input.positions;
  let key = `${P0.length}:${input.indices.length}`;
  for (let i = 0; i < P0.length; i += Math.max(1, Math.floor(P0.length / 64))) key += `:${P0[i]}`;
  if (prepared?.key !== key) prepared = { key, value: reduce(input) };
  return prepared.value;
}

function reduce(input: MeshData): { mesh: MeshData; size: number } {
  const tolerance = defaultTolerance(input);
  const { mesh } = cleanMesh(forAnalysis(input), tolerance * 0.1);
  const P = mesh.positions;
  const lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i < P.length; i++) {
    lo[i % 3] = Math.min(lo[i % 3], P[i]);
    hi[i % 3] = Math.max(hi[i % 3], P[i]);
  }
  return { mesh, size: Math.hypot(hi[0] - lo[0], hi[1] - lo[1], hi[2] - lo[2]) };
}

/** Depth of a flat face beside the outline, close to where the walk stopped. */
function shoulder(mesh: MeshData, face: Frame, dir: number, outline: Loop, measured: number): number | null {
  const P = mesh.positions, I = mesh.indices;
  const window = Math.max(2, measured * 0.08), reach = 0.6 * Math.sqrt(outline.area) + 2;
  const xs = outline.points.map((p) => p[0]), ys = outline.points.map((p) => p[1]);
  const lo = [Math.min(...xs) - reach, Math.min(...ys) - reach], hi = [Math.max(...xs) + reach, Math.max(...ys) + reach];
  const found: [number, number][] = [];
  for (let t = 0; t < I.length; t += 3) {
    const [a, b, c] = [0, 1, 2].map((k): Vec3 => [P[3 * I[t + k]], P[3 * I[t + k] + 1], P[3 * I[t + k] + 2]]);
    const n = cross(sub(b, a), sub(c, a));
    const len = Math.hypot(...n);
    if (!len || dot(n, face.zAxis) / len < 0.998) continue;
    const mid = sub([(a[0] + b[0] + c[0]) / 3, (a[1] + b[1] + c[1]) / 3, (a[2] + b[2] + c[2]) / 3], face.origin);
    const at = dir * dot(mid, face.zAxis), x = dot(mid, face.xAxis), y = dot(mid, face.yAxis);
    // the selected face itself and its neighbours at depth 0 are not the far end
    if (at < Math.max(0.5, 0.3 * measured) || Math.abs(at - measured) > window || x < lo[0] || x > hi[0] || y < lo[1] || y > hi[1]) continue;
    found.push([at, len / 2]);
  }
  const total = found.reduce((s, f) => s + f[1], 0);
  if (total < 0.05 * outline.area) return null;
  found.sort((a, b) => a[0] - b[0]);
  // area-weighted median: the face that most of the nearby flat surface lies on
  let seen = 0;
  return found.find((f) => (seen += f[1]) >= total / 2)![0];
}

// ---------------------------------------------------------------- extrude

/** Plane of a selected face, ignoring the bits of fillet or wall that the brush caught. */
function facePlane(r: Region): { normal: Vec3; height: number; noise: number } {
  const total = r.areas.reduce((a, b) => a + b, 0);
  let normal = normalize(r.normals.reduce((m, n, i): Vec3 => add(m, scale(n, r.areas[i])), [0, 0, 0] as Vec3));
  const flat = r.normals.reduce((s, n, i) => s + (dot(n, normal) > 0.95 ? r.areas[i] : 0), 0) / total;
  if (flat < 0.8) throw new Error("Select one flat face (the top of a boss or the floor of a pocket)");
  let keep = r.centers.map((_, i) => i).filter((i) => dot(r.normals[i], normal) > 0.95);
  let height = 0, noise = 0;
  for (const [cone, band] of [[0.995, 4], [0.998, 3], [0.998, 3]]) {
    const area = keep.reduce((s, i) => s + r.areas[i], 0);
    height = keep.reduce((s, i) => s + dot(r.centers[i], normal) * r.areas[i], 0) / area;
    noise = Math.sqrt(keep.reduce((s, i) => s + (dot(r.centers[i], normal) - height) ** 2 * r.areas[i], 0) / area);
    const next = r.centers.map((_, i) => i).filter((i) => dot(r.normals[i], normal) > cone && Math.abs(dot(r.centers[i], normal) - height) <= Math.max(band * noise, 0.02));
    if (next.length < 1) break;
    keep = next;
    // the normal of the plane through the kept centres is steadier than the mean triangle normal
    if (keep.length > 20) {
      const fitted = fitPlane(Float32Array.from(keep.flatMap((i) => r.centers[i]))).def.normal;
      normal = dot(fitted, normal) < 0 ? scale(fitted, -1) : fitted;
    } else normal = normalize(keep.reduce((m, i): Vec3 => add(m, scale(r.normals[i], r.areas[i])), [0, 0, 0] as Vec3));
  }
  const area = keep.reduce((s, i) => s + r.areas[i], 0);
  height = keep.reduce((s, i) => s + dot(r.centers[i], normal) * r.areas[i], 0) / area;
  return { normal, height, noise };
}

/** Extrude from a selected flat face: a boss under it, or the pocket above it. */
export function extrudeFromFace(input: MeshData, r: Region, opts: WizardOptions = {}): WizardResult {
  const total = r.areas.reduce((a, b) => a + b, 0);
  const plane = facePlane(r);
  const { noise } = plane;
  const normal = snapped(plane.normal);
  const height = roundTo(plane.height, opts.round);
  const { mesh, size } = prepare(input);

  const x = normalize(cross(Math.abs(normal[1]) < 0.9 ? [0, 1, 0] : [0, 0, 1], normal));
  const face: Frame = { origin: scale(normal, height), xAxis: x, yAxis: cross(normal, x), zAxis: normal };
  const slice = slicer(mesh, face);
  const seeds = Array.from({ length: 41 }, (_, i) => r.centers[Math.floor(((i + 0.5) * r.centers.length) / 41)]).map((c): Vec2 => [dot(sub(c, face.origin), face.xAxis), dot(sub(c, face.origin), face.yAxis)]);
  const eps = Math.max(0.15, size * 0.001, 4 * noise);

  // a pocket floor has a wall around it that is filled by the face itself
  const above = slice(eps);
  const wall = seeds.map((s) => around(above, s)).find((a) => a.length > 0 && a.length % 2 === 0)?.[0];
  let pocket = false;
  if (wall) {
    const open = wall.area - within(above, wall).reduce((s, l) => s + l.area, 0);
    pocket = total > 0.4 * open;
  }
  const cut = opts.operation === "cut" || (opts.operation !== "add" && pocket);
  const dir = cut ? 1 : -1;

  /** the loop at depth t: the one most seeds fall in, or the one that continues `like` */
  const pick = (t: number, like?: Loop): Loop | undefined => {
    const loops = slice(dir * t);
    const outline = (l: Loop) => around(loops, l.points[0]).filter((o) => o !== l && o.area > l.area).length % 2 === (cut ? 1 : 0);
    if (like) {
      const apart = (l: Loop) => Math.abs(l.area / like.area - 1) + Math.hypot(l.center[0] - like.center[0], l.center[1] - like.center[1]) / Math.sqrt(like.area);
      return loops.filter(outline).sort((a, b) => apart(a) - apart(b))[0];
    }
    const votes = new Map<Loop, number>();
    for (const seed of seeds) {
      const found = around(loops, seed);
      if (found.length % 2 === (cut ? 0 : 1) && found.length) votes.set(found[0], (votes.get(found[0]) ?? 0) + 1);
    }
    return [...votes].sort((a, b) => b[1] - a[1])[0]?.[0];
  };
  // start just past any rounding on the edge of the face
  const start = pick(eps * 3);
  if (!start) throw new Error(cut ? "There is no pocket above this face" : "Could not take a section under this face");

  // walk along the extrusion until the outline jumps or disappears
  const same = (a: Loop, b: Loop) => Math.abs(b.area / a.area - 1) < 0.06 && Math.hypot(a.center[0] - b.center[0], a.center[1] - b.center[1]) < Math.max(eps * 3, Math.sqrt(a.area) * 0.05);
  const step = Math.max(eps * 2, size / 300);
  let good = eps * 3, last = start, bad = 0;
  for (let t = good + step; t <= size; t += step) {
    const loop = pick(t, last);
    if (!loop || !same(last, loop)) {
      bad = t;
      break;
    }
    good = t;
    last = loop;
  }
  for (let i = 0; bad && i < 6; i++) {
    const mid = (good + bad) / 2;
    const loop = pick(mid, last);
    if (loop && same(last, loop)) [good, last] = [mid, loop];
    else bad = mid;
  }
  // a fillet at the far end stops the walk early: end on the flat face next to the outline instead
  const measured = bad ? (good + bad) / 2 : good + eps;
  const depth = shoulder(mesh, face, dir, start, measured) ?? measured;

  const near = pick(depth * 0.15, start) ?? start, far = pick(depth * 0.85, last) ?? last;
  const offset = (far.area - near.area) / ((near.length + far.length) / 2);
  const slope = (Math.atan(offset / (depth * 0.7)) * 180) / Math.PI;
  const draft = depth > 3 && Math.abs(slope) > 0.7 && Math.abs(slope) < 30 ? -(Math.round(slope * 2) / 2) : 0;
  const outline = draft ? start : near;
  const holes = within(slice(dir * (draft ? eps * 2 : depth * 0.15)), outline);
  const direct = holes.filter((h) => !holes.some((o) => o !== h && o.area > h.area && inside(h.points[0], o.points)) && !seeds.some((s) => inside(s, h.points)));

  const spacing = Math.max(0.05, size / 600);
  const circles: { center: Vec2; radius: number }[] = [];
  const chains: { points: Vec2[]; closed: boolean }[] = [];
  for (const loop of [outline, ...direct]) {
    const chain = { points: loop.points, closed: true };
    const fit = roundLoop(chain, spacing);
    if (fit) circles.push({ center: fit.center, radius: roundTo(2 * fit.radius, opts.round) / 2 });
    else chains.push(chain);
  }

  // round where the far face is, not only the length, so that neighbouring features meet
  const end = roundTo(height + dir * depth, opts.round);
  const distance = roundTo(Math.abs(end - height), opts.round ? 1e-4 : 0);
  if (!(distance > 0.05)) throw new Error("No height found under this face: select the top of a boss or the floor of a pocket");
  // the cut starts on the pocket floor and runs a little past the opening
  const over = cut ? 0.5 : 0;
  const zAxis = scale(normal, dir);
  const frame: Frame = { origin: face.origin, xAxis: face.xAxis, yAxis: face.yAxis, zAxis };
  const flipped: Frame = dir > 0 ? frame : { ...frame, yAxis: scale(face.yAxis, -1) };
  const mirror = (p: Vec2): Vec2 => (dir > 0 ? p : [p[0], -p[1]]);
  const sketch = levelSketch(
    { chains: chains.map((c) => ({ closed: true, points: c.points.map(mirror) })), circles: circles.map((c) => ({ center: mirror(c.center), radius: c.radius })) },
    spacing,
  );
  if (!sketch.entities.length) throw new Error("Could not draw the outline of this face");
  const round = circles.length && !chains.length ? ` D${(2 * circles[0].radius).toFixed(2)}` : "";
  return {
    op: cut ? "cut" : "add",
    name: `${cut ? "Cut-Extrude" : "Boss-Extrude"} ${distance.toFixed(2)}${round}`,
    frame: flipped,
    sketch,
    feature: { type: "extrude", distance: distance + over, draftDeg: draft || undefined },
    info: [
      ["Operation", cut ? "Cut" : "Boss"],
      ["Height", `${distance.toFixed(2)} mm`],
      ["Draft", `${draft.toFixed(1)} deg`],
      ...(circles.length ? [["Diameter", circles.map((c) => (2 * c.radius).toFixed(2)).join(", ")] as [string, string]] : []),
    ],
  };
}

// ---------------------------------------------------------------- revolve

/** Revolve from selected round faces: a journal or boss, or a bore when the faces look inwards. */
export function revolveFromRegion(input: MeshData, r: Region, opts: WizardOptions = {}, axisHint?: { origin: Vec3; dir: Vec3 }): WizardResult {
  const { mesh, size } = prepare(input);
  let axis = axisHint;
  if (!axis) {
    try {
      const c = fitCylinder(r.points);
      if (c.stats.rms < Math.max(0.2, c.def.radius * 0.02)) axis = { origin: c.def.origin, dir: c.def.axis };
    } catch {
      /* not one cylinder */
    }
    axis ??= revolutionAxis(r) ?? undefined;
  }
  if (!axis) throw new Error("Could not find an axis: select more of the round surface");
  let dir = snapped(normalize(axis.dir));
  if (dir[[0, 1, 2].reduce((a, b) => (Math.abs(dir[b]) > Math.abs(dir[a]) ? b : a), 0)] < 0) dir = scale(dir, -1);
  const origin = add(axis.origin, scale(dir, -dot(axis.origin, dir)));

  const all = pointsOf(r).map((p) => radialOf(p, origin, dir));
  const z0 = all.reduce((m, q) => Math.min(m, q.z), Infinity), z1 = all.reduce((m, q) => Math.max(m, q.z), -Infinity);
  const sides: { z: number; r: number; w: number; out: number }[] = [];
  r.centers.forEach((c, i) => {
    if (Math.abs(dot(r.normals[i], dir)) > 0.85) return; // shoulders and end faces
    const q = radialOf(c, origin, dir);
    sides.push({ z: q.z, r: q.r, w: r.areas[i], out: dot(r.normals[i], q.out) / (q.r || 1) });
  });
  if (sides.length < 3 || z1 - z0 < 1e-3) throw new Error("Select the curved surface, not only the flat end");
  const weight = sides.reduce((s, q) => s + q.w, 0);
  const outwards = sides.reduce((s, q) => s + q.out * q.w, 0) / weight;
  const cut = opts.operation === "cut" || (opts.operation !== "add" && outwards < 0);

  const cell = Math.max((z1 - z0) / 120, size / 1500);
  const bins: number[][] = Array.from({ length: Math.max(1, Math.round((z1 - z0) / cell)) }, () => []);
  for (const q of sides) bins[Math.min(bins.length - 1, Math.max(0, Math.floor(((q.z - z0) / (z1 - z0)) * bins.length)))].push(q.r);
  const median = (v: number[]) => v.slice().sort((a, b) => a - b)[v.length >> 1];
  const known = bins.map((b, i) => (b.length ? ([z0 + ((i + 0.5) * (z1 - z0)) / bins.length, median(b)] as const) : null)).filter((p): p is readonly [number, number] => !!p);
  const typical = median(known.map((p) => p[1]));
  const tolerance = Math.max(0.05, size * 0.0004);
  // one diameter if almost the whole length agrees
  const straight = known.filter((p) => Math.abs(p[1] - typical) < Math.max(tolerance * 3, typical * 0.01)).length > 0.9 * known.length;

  // a bore that opens into empty space runs a little past it
  const side = normalize(cross(Math.abs(dir[2]) < 0.9 ? [0, 0, 1] : [1, 0, 0], dir));
  const base: Frame = { origin, xAxis: side, yAxis: cross(dir, side), zAxis: dir };
  const slice = slicer(mesh, base);
  const empty = (h: number) => {
    const loops = slice(h);
    return [0, 1, 2, 3].every((i) => around(loops, [0.5 * typical * Math.cos((i * Math.PI) / 2), 0.5 * typical * Math.sin((i * Math.PI) / 2)]).length % 2 === 0);
  };
  const from = z0 - (cut && empty(z0 - 0.6) ? 0.5 : 0), to = z1 + (cut && empty(z1 + 0.6) ? 0.5 : 0);

  let profile: Vec2[];
  if (straight) {
    const radius = roundTo(2 * typical, opts.round) / 2;
    const a = roundTo(from, opts.round), b = roundTo(to, opts.round);
    profile = [[0, a], [radius, a], [radius, b], [0, b]];
  } else {
    const wavy: Vec2[] = [[known[0][1], from], ...known.map((p): Vec2 => [p[1], p[0]]), [known[known.length - 1][1], to]];
    const outline = simplifyPolyline(wavy, tolerance * 2);
    profile = [[0, from], ...outline, [0, to]];
  }
  const sketch = createSketch();
  ensureOrigin(sketch);
  const ids = profile.map((p) => findNearest(sketch, p, 1e-3, { pointsOnly: true })?.id ?? addPoint(sketch, p));
  ids.forEach((id, i) => {
    if (id !== ids[(i + 1) % ids.length]) addLine(sketch, id, ids[(i + 1) % ids.length]);
  });
  const diameter = straight ? `D${(profile[1][0] * 2).toFixed(2)}` : `D${(2 * Math.max(...profile.map((p) => p[0]))).toFixed(2)} max`;
  return {
    op: cut ? "cut" : "add",
    name: `${cut ? "Cut-Revolve" : "Revolve"} ${diameter}`,
    frame: { origin, xAxis: side, yAxis: dir, zAxis: cross(side, dir) },
    sketch,
    feature: { type: "revolve", axisOrigin: origin, axisDir: dir },
    info: [
      ["Operation", cut ? "Cut" : "Boss"],
      ["Diameter", diameter.slice(1)],
      ["Length", `${(z1 - z0).toFixed(2)} mm`],
    ],
  };
}
