/**
 * Decide how a part was made (turned, extruded or both), find repeating features, and describe a
 * short feature tree: one revolve or a few extrudes, then cuts, with circular patterns.
 */
import type { HelixParams } from "../cad/helix";
import type { Frame, MeshData, Vec2, Vec3 } from "../core/types";
import { add, cross, dot, normalize, scale, sub } from "../core/vec";
import { fitCircle2D } from "../fit/fit2d";
import { sectionMesh } from "../mesh/section";
import { autoSketch, circleThrough } from "../sketch/fit2d";
import { densify, type Chain } from "../sketch/halfProfile";
import { mergeSketch } from "../sketch/merge";
import { addArc, addCircle, addLine, addPoint, createSketch, ensureOrigin, findNearest, type Sketch } from "../sketch/model";
import { extractProfiles } from "../sketch/profiles";
import { simplifyPolyline } from "../sketch/simplify";
import { countersinkFinder } from "./countersink";
import { planHoles, type Hole } from "./holes";
import { planScrew } from "./screw";
import { mouthSteps } from "./mouths";
import { findEdgeChamfers, type EdgeChamfer } from "./chamfers";
import { findSideHoles, plugSideHoles, sideHoleSteps } from "./sideHoles";
import type { RadialLoft } from "../cad/radialLoft";
import { faces, frameAt, levelError, planFeatures, type FeaturePlan, type PlanHole } from "./featurePlan";
import { cleanMesh, defaultTolerance } from "./index";
import { draftDeg, holeGroups, holeSketch, levelSketch, planSpacing } from "./treeSketch";

export type PartType = "revolve" | "extrude" | "mixed" | "screw";

export interface Pattern {
  count: number;
  axisOrigin: Vec3;
  axisDir: Vec3;
  /** a linear pattern along axisDir with this pitch; without it, a circular one about the axis */
  spacing?: number;
}

export type SolidFeature = { type: "extrude"; distance: number; draftDeg?: number } | { type: "revolve"; axisOrigin: Vec3; axisDir: Vec3 };
/** the sketch is swept along this helix (its start point is on the profile plane) */
export type SweepFeature = { type: "sweep"; helix: HelixParams; /** the path itself, when the pitch changes along it */ path?: Vec3[] };

/** one loft through radial sections of the scan: a single valid solid for screws the kernel cannot fuse */
export type RadialFeature = { type: "radialLoft"; radial: RadialLoft };

export interface TreeStep {
  op: "add" | "cut";
  name: string;
  frame: Frame;
  sketch: Sketch;
  feature: SolidFeature | SweepFeature | RadialFeature;
  pattern?: Pattern;
  /** the tool is mirrored about this plane and both halves are used */
  mirror?: { origin: Vec3; normal: Vec3 };
}

export interface PartPlan {
  type: PartType;
  /** axis of the turned body (revolve and mixed parts) */
  axis?: { origin: Vec3; dir: Vec3; length: number };
  /** teeth around the outline, 0 if none */
  teeth: number;
  steps: TreeStep[];
  meshVolume: number;
  /** countersunk hole mouths found in the scan; the tree does not cut them */
  countersinks: number;
  /** chamfers along the outer edge of the first or last face, applied after all other steps */
  chamfers?: EdgeChamfer[];
  /** curves and sketches the tree gets without a feature built from them */
  references?: { name: string; curve?: Vec3[]; frame?: Frame; sketch?: Sketch }[];
  /** dimensions of a screw, for the message after Auto Tree */
  report?: string;
  /** another way to build the same part, used when the kernel cannot build this plan */
  fallback?: PartPlan;
  /** what the plan leaves out, for the message at the end */
  notModelled?: string;
}

/** Countersunk mouths of the holes of a plan. Those on a turned axis are part of the revolve outline. */
function countCountersinks(mesh: MeshData, plan: FeaturePlan, axis?: Vec2): number {
  const mouthsOf = countersinkFinder(mesh);
  const holes = planHoles(plan).filter((h) => !axis || Math.hypot(dot(h.center, plan.frame.xAxis) - axis[0], dot(h.center, plan.frame.yAxis) - axis[1]) > 1);
  // one hole seen in several levels must be counted once
  const found = new Set<string>();
  for (const h of holes)
    for (const m of mouthsOf(h.def)) found.add([dot(h.center, plan.frame.xAxis), dot(h.center, plan.frame.yAxis), dot(h.def.origin, plan.frame.zAxis) + m.at].map((v) => Math.round(v)).join());
  return found.size;
}

/** Axis position, in plan coordinates, that most side faces turn about, and the share that does. */
function findAxis(mesh: MeshData, plan: FeaturePlan): { center: Vec2; score: number } {
  const f = faces(mesh);
  const { xAxis, yAxis, zAxis } = plan.frame;
  const side: [number, number, number, number, number][] = [];
  for (let t = 0; t < f.areas.length; t++) {
    const n: Vec3 = [f.normals[3 * t], f.normals[3 * t + 1], f.normals[3 * t + 2]];
    if (Math.abs(dot(n, zAxis)) > 0.9) continue;
    const p: Vec3 = [f.centers[3 * t], f.centers[3 * t + 1], f.centers[3 * t + 2]];
    const nx = dot(n, xAxis), ny = dot(n, yAxis), l = Math.hypot(nx, ny) || 1;
    side.push([dot(p, xAxis), dot(p, yAxis), nx / l, ny / l, f.areas[t]]);
  }
  if (!side.length) return { center: [0, 0], score: 0 };
  // start at the middle of the part, then refit with faces that do not point at the axis weighted down
  const box = side.reduce((b, [x, y]) => [Math.min(b[0], x), Math.min(b[1], y), Math.max(b[2], x), Math.max(b[3], y)], [Infinity, Infinity, -Infinity, -Infinity]);
  let center: Vec2 = [(box[0] + box[2]) / 2, (box[1] + box[3]) / 2];
  const miss = ([x, y, nx, ny]: number[]) => {
    const dx = x - center[0], dy = y - center[1], r = Math.hypot(dx, dy) || 1;
    return Math.abs(dx * ny - dy * nx) / r;
  };
  for (let pass = 0; pass < 12; pass++) {
    let a = 0, b = 0, c = 0, u = 0, v = 0;
    for (const s of side) {
      const [x, y, nx, ny, area] = s;
      const w = area / (1 + (miss(s) / 0.03) ** 2);
      // the normal line passes through the axis: ny * cx - nx * cy = ny * x - nx * y
      const rhs = ny * x - nx * y;
      a += w * ny * ny;
      b -= w * ny * nx;
      c += w * nx * nx;
      u += w * ny * rhs;
      v -= w * nx * rhs;
    }
    const det = a * c - b * b;
    if (Math.abs(det) < 1e-12) break;
    center = [(c * u - b * v) / det, (a * v - b * u) / det];
  }
  let good = 0, all = 0;
  for (const s of side) {
    all += s[4];
    if (miss(s) < 0.1) good += s[4];
  }
  return { center, score: good / all };
}

/** Closed contours of `field >= level` on a grid (marching squares with linear interpolation). */
function contours(field: Float32Array, w: number, h: number, level: number): Vec2[][] {
  const at = (i: number, j: number) => (i < 0 || j < 0 || i >= w || j >= h ? 0 : field[j * w + i]);
  const points = new Map<string, Vec2>(), next = new Map<string, string>();
  // edge keys: h = between (i,j) and (i+1,j), v = between (i,j) and (i,j+1)
  const edge = (i: number, j: number, vertical: boolean) => {
    const key = `${vertical ? "v" : "h"}${i},${j}`;
    if (!points.has(key)) {
      const a = at(i, j), b = vertical ? at(i, j + 1) : at(i + 1, j);
      const t = Math.min(1, Math.max(0, (level - a) / (b - a)));
      points.set(key, vertical ? [i, j + t] : [i + t, j]);
    }
    return key;
  };
  for (let j = -1; j < h; j++)
    for (let i = -1; i < w; i++) {
      const c = [at(i, j) >= level, at(i + 1, j) >= level, at(i + 1, j + 1) >= level, at(i, j + 1) >= level];
      if (c.every((x) => x === c[0])) continue;
      const e = [() => edge(i, j, false), () => edge(i + 1, j, true), () => edge(i, j + 1, false), () => edge(i, j, true)];
      // walk the cell border: a contour enters where the border goes outside -> inside
      for (let k = 0; k < 4; k++) {
        if (c[k] || !c[(k + 1) % 4]) continue;
        let m = (k + 1) % 4;
        while (c[(m + 1) % 4]) m = (m + 1) % 4;
        next.set(e[k](), e[m]());
      }
    }
  const loops: Vec2[][] = [];
  const seen = new Set<string>();
  for (const start of next.keys()) {
    const loop: Vec2[] = [];
    for (let k: string | undefined = start; k !== undefined && !seen.has(k); k = next.get(k)) {
      seen.add(k);
      loop.push(points.get(k)!);
    }
    if (loop.length > 2) loops.push(loop);
  }
  return loops;
}

/**
 * Half profile of the turned body: material found at a fair share of the angles around the axis.
 * Holes, key slots and tooth gaps cover only some angles, so they drop out and are cut later.
 */
function turnedOutline(mesh: MeshData, origin: Vec3, frame: Frame, rMax: number, zMin: number, zMax: number, cell: number): Chain[] {
  const planes = 40, share = 0.22;
  const w = Math.ceil(rMax / cell) + 3, h = Math.ceil((zMax - zMin) / cell) + 3;
  const count = new Float32Array(w * h);
  for (let k = 0; k < planes; k++) {
    const a = (Math.PI * (k + 0.37)) / planes;
    const e = add(scale(frame.xAxis, Math.cos(a)), scale(frame.yAxis, Math.sin(a)));
    const rows: number[][] = Array.from({ length: h }, () => []);
    for (const pl of sectionMesh(mesh, { kind: "plane", origin, normal: cross(frame.zAxis, e) })) {
      if (!pl.closed) continue;
      const pts = pl.points.map((p): Vec2 => [dot(sub(p, origin), e), dot(sub(p, origin), frame.zAxis)]);
      pts.forEach((p, i) => {
        const q = pts[(i + 1) % pts.length];
        const lo = Math.min(p[1], q[1]), hi = Math.max(p[1], q[1]);
        for (let j = Math.max(0, Math.ceil((lo - zMin) / cell + 0.5)); j < h; j++) {
          const z = zMin + (j - 0.5) * cell;
          if (z >= hi) break;
          if (z >= lo) rows[j].push(p[0] + ((q[0] - p[0]) * (z - p[1])) / (q[1] - p[1]));
        }
      });
    }
    rows.forEach((xs, j) => {
      xs.sort((p, q) => p - q);
      for (let i = 0; i + 1 < xs.length; i += 2)
        for (const side of [1, -1]) {
          const lo = side > 0 ? xs[i] : -xs[i + 1], hi = side > 0 ? xs[i + 1] : -xs[i];
          for (let c = Math.max(0, Math.ceil(lo / cell)); c * cell <= hi && c < w; c++) count[j * w + c]++;
        }
    });
  }
  return contours(count, w, h, share * 2 * planes).map((loop) => {
    const pts = loop.map(([i, j]): Vec2 => [i * cell < 1.5 * cell ? 0 : i * cell, zMin + (j - 0.5) * cell]);
    return { points: simplifyPolyline(pts, cell * 1.2), closed: true };
  }).filter((c) => c.points.length > 2);
}

/** Lines and arcs through closed outlines; falls back to straight lines if the fit does not close. */
function outlineSketch(chains: Chain[], spacing: number, tolerance: number): Sketch {
  const sketch = createSketch();
  ensureOrigin(sketch);
  const pointAt = (p: Vec2) => findNearest(sketch, p, 1e-3, { pointsOnly: true })?.id ?? addPoint(sketch, p);
  for (const c of chains) {
    const fitted = autoSketch(densify(c, spacing), { tolerance, closed: true, horizontalVertical: true });
    const found = extractProfiles(fitted);
    if (found.profile.loops.length === 1 && !found.openWires.length) mergeSketch(sketch, fitted, pointAt);
    else {
      const ids = simplifyPolyline(c.points, tolerance).map((p) => addPoint(sketch, p));
      ids.forEach((id, i) => addLine(sketch, id, ids[(i + 1) % ids.length]));
    }
  }
  return sketch;
}

/**
 * Replace arcs of the half profile that reach into the tooth zone by chords. The tooth cut fails
 * silently in the kernel when it has to cross the doughnut-shaped faces those arcs revolve into.
 */
function straighten(sketch: Sketch, chord: (arc: [Vec2, Vec2, Vec2], radius: number) => boolean): Sketch {
  const out = createSketch();
  ensureOrigin(out);
  const at = (p: Vec2) => findNearest(out, p, 1e-3, { pointsOnly: true })?.id ?? addPoint(out, p);
  const line = (a: Vec2, b: Vec2) => addLine(out, at(a), at(b));
  for (const loop of extractProfiles(sketch).profile.loops)
    for (const s of loop) {
      if (s.type === "line") line(s.a, s.b);
      else if (s.type === "arc") {
        const c = circleThrough(s.start, s.mid, s.end);
        if (!c) line(s.start, s.end);
        else if (chord([s.start, s.mid, s.end], Math.hypot(c[0] - s.start[0], c[1] - s.start[1]))) {
          line(s.start, s.mid);
          line(s.mid, s.end);
        } else {
            const ccw = (s.mid[0] - s.start[0]) * (s.end[1] - s.start[1]) - (s.mid[1] - s.start[1]) * (s.end[0] - s.start[0]) > 0;
            addArc(out, addPoint(out, c), at(ccw ? s.start : s.end), at(ccw ? s.end : s.start));
        }
      } else return sketch; // a full circle or spline: leave the profile alone
    }
  return out;
}

/** Repeating teeth on an outline: their number, the tip radius and the shape of one gap. */
export function findTeeth(outline: Chain, center: Vec2, spacing: number): { count: number; tip: number; gap: Chain } | null {
  const M = 4096, r = new Float64Array(M), n = new Float64Array(M);
  for (const [x, y] of densify(outline, spacing)) {
    const i = Math.floor(((Math.atan2(y - center[1], x - center[0]) / (2 * Math.PI) + 1) % 1) * M) % M;
    r[i] += Math.hypot(x - center[0], y - center[1]);
    n[i]++;
  }
  const filled = [...n.keys()].filter((i) => n[i]);
  if (filled.length < M / 8) return null;
  filled.forEach((i) => (r[i] /= n[i]));
  filled.forEach((i, k) => {
    const j = filled[(k + 1) % filled.length], span = (j - i + M) % M;
    for (let s = 1; s < span; s++) r[(i + s) % M] = r[i] + ((r[j] - r[i]) * s) / span;
  });
  const mean = r.reduce((a, b) => a + b, 0) / M;
  const variance = r.reduce((a, b) => a + (b - mean) ** 2, 0) / M;
  const amplitude = (k: number) => {
    let c = 0, s = 0;
    for (let i = 0; i < M; i++) {
      c += (r[i] - mean) * Math.cos((2 * Math.PI * k * i) / M);
      s += (r[i] - mean) * Math.sin((2 * Math.PI * k * i) / M);
    }
    return (2 * Math.hypot(c, s)) / M;
  };
  const spectrum = Array.from({ length: 401 }, (_, k) => (k >= 6 ? amplitude(k) : 0));
  const peak = spectrum.indexOf(Math.max(...spectrum));
  let count = peak;
  // the tallest line can be a harmonic of the tooth count
  for (let d = 2; peak / d >= 6; d++) if (peak % d === 0 && spectrum[peak / d] > 0.25 * spectrum[peak]) count = peak / d;
  if (count < 8 || spectrum[peak] < Math.max(0.15, mean * 0.002)) return null;
  let explained = 0;
  for (let k = count; k <= 400; k += count) explained += spectrum[k] ** 2 / 2;
  if (explained < 0.6 * variance) return null;

  // average all the periods into one clean tooth
  const S = 180, pitch = (2 * Math.PI) / count;
  const radiusAt = (angle: number) => {
    const u = ((angle / (2 * Math.PI)) * M - 0.5 + M * 2) % M, i = Math.floor(u);
    return r[i] + (r[(i + 1) % M] - r[i]) * (u - i);
  };
  const tooth = Array.from({ length: S }, (_, s) => {
    let sum = 0;
    for (let k = 0; k < count; k++) sum += radiusAt(k * pitch + (s / S) * pitch);
    return sum / count;
  });
  const sorted = [...tooth].sort((a, b) => a - b);
  const tip = sorted[Math.floor(S * 0.97)], root = sorted[Math.floor(S * 0.03)];
  const edge = tip - Math.max(0.05, 0.04 * (tip - root));
  const crest = tooth.indexOf(Math.max(...tooth));
  const at = (s: number): Vec2 => {
    const a = ((crest + s) / S) * pitch;
    const radius = Math.min(tooth[(crest + s) % S], tip);
    return [center[0] + radius * Math.cos(a), center[1] + radius * Math.sin(a)];
  };
  const inGap = Array.from({ length: S }, (_, s) => s).filter((s) => tooth[(crest + s) % S] < edge);
  if (!inGap.length) return null;
  const first = Math.max(1, inGap[0] - 2), last = Math.min(S - 1, inGap[inGap.length - 1] + 2);
  const points: Vec2[] = [];
  for (let s = first; s <= last; s++) points.push(at(s));
  const out = tip + Math.max(0.5, 0.3 * (tip - root));
  for (let k = 0; k <= 4; k++) {
    const a = ((crest + last + ((first - last) * k) / 4) / S) * pitch;
    points.push([center[0] + out * Math.cos(a), center[1] + out * Math.sin(a)]);
  }
  return { count, tip, gap: { points, closed: true } };
}

const area = (pts: Vec2[]) => Math.abs(pts.reduce((s, p, i) => s + p[0] * pts[(i + 1) % pts.length][1] - pts[(i + 1) % pts.length][0] * p[1], 0) / 2);
const middle = (pts: Vec2[]): Vec2 => [pts.reduce((s, p) => s + p[0], 0) / pts.length, pts.reduce((s, p) => s + p[1], 0) / pts.length];

interface Slice {
  h: number;
  loops: Vec2[][];
  depths: number[];
}

const contains = (loop: Vec2[], p: Vec2) => {
  let hit = false;
  for (let i = 0, j = loop.length - 1; i < loop.length; j = i++) {
    const a = loop[i], b = loop[j];
    if (a[1] > p[1] !== b[1] > p[1] && p[0] < a[0] + ((b[0] - a[0]) * (p[1] - a[1])) / (b[1] - a[1])) hit = !hit;
  }
  return hit;
};

function sliceAt(mesh: MeshData, plan: FeaturePlan, h: number): Slice {
  const origin = scale(plan.frame.zAxis, h);
  const loops = sectionMesh(mesh, { kind: "plane", origin, normal: plan.frame.zAxis })
    .filter((pl) => pl.closed && pl.points.length >= 8)
    .map((pl) => pl.points.map((p): Vec2 => [dot(sub(p, origin), plan.frame.xAxis), dot(sub(p, origin), plan.frame.yAxis)]));
  return { h, loops, depths: loops.map((l, i) => loops.filter((o, j) => j !== i && contains(o, l[0])).length) };
}

/** Evenly spaced cross-sections along the axis: features need not sit in the middle of a level. */
function slices(mesh: MeshData, plan: FeaturePlan): { list: Slice[]; step: number } {
  const from = plan.levels[0].from, length = plan.levels[plan.levels.length - 1].to - from;
  const n = Math.max(20, Math.min(320, Math.ceil(length / 0.4)));
  const step = length / n;
  return { list: Array.from({ length: n }, (_, i) => sliceAt(mesh, plan, from + (i + 0.5) * step)), step };
}

const outerLoop = (s: Slice): Vec2[] | undefined => s.loops.filter((_, i) => s.depths[i] === 0).sort((a, b) => area(b) - area(a))[0];

/** The line through the centres of the round outlines (a turned axis). */
function measureAxis(list: Slice[], plan: FeaturePlan, spacing: number): { dir: Vec3; point: Vec3; tilted: boolean } | null {
  const found: [number, number, number][] = [];
  for (const s of list) {
    const loop = outerLoop(s);
    if (!loop) continue;
    const pts = densify({ points: loop, closed: true }, spacing * 2);
    const fit = fitCircle2D(pts);
    if (pts.every((p) => Math.abs(Math.hypot(p[0] - fit.center[0], p[1] - fit.center[1]) - fit.radius) < Math.max(0.2, 0.015 * fit.radius))) found.push([s.h, fit.center[0], fit.center[1]]);
  }
  const length = list[list.length - 1].h - list[0].h;
  if (found.length < 10 || found[found.length - 1][0] - found[0][0] < 0.3 * length) return null;
  let w = found.map(() => 1), sx = 0, sy = 0, mean = [0, 0, 0];
  for (let pass = 0; pass < 8; pass++) {
    const total = w.reduce((a, b) => a + b, 0);
    mean = [0, 1, 2].map((c) => found.reduce((m, p, i) => m + w[i] * p[c], 0) / total);
    const den = found.reduce((m, p, i) => m + w[i] * (p[0] - mean[0]) ** 2, 0) || 1;
    [sx, sy] = [1, 2].map((c) => found.reduce((m, p, i) => m + w[i] * (p[0] - mean[0]) * (p[c] - mean[c]), 0) / den);
    w = found.map((p) => 1 / (1 + (Math.hypot(p[1] - mean[1] - sx * (p[0] - mean[0]), p[2] - mean[2] - sy * (p[0] - mean[0])) / 0.15) ** 2));
  }
  const tilt = Math.hypot(sx, sy);
  if (tilt > 0.05) return null;
  const { xAxis, yAxis, zAxis } = plan.frame;
  const point = add(add(scale(xAxis, mean[1]), scale(yAxis, mean[2])), scale(zAxis, mean[0]));
  return { dir: normalize(add(zAxis, add(scale(xAxis, sx), scale(yAxis, sy)))), point, tilted: tilt > 5e-4 };
}

/** Runs of consecutive sections that show the same feature. */
function runs<T>(items: { index: number; value: T }[], same: (a: T, b: T) => boolean): { first: number; last: number; values: T[] }[] {
  const out: { first: number; last: number; values: T[] }[] = [];
  for (const { index, value } of items) {
    const run = out.find((r) => index - r.last <= 2 && index > r.last && same(r.values[r.values.length - 1], value));
    if (run) {
      run.last = index;
      run.values.push(value);
    } else out.push({ first: index, last: index, values: [value] });
  }
  return out;
}

const median = (v: number[]) => [...v].sort((a, b) => a - b)[v.length >> 1];

/** Ends of a run, moved onto the flat face next to them if there is one. */
function ends(plan: FeaturePlan, list: Slice[], step: number, first: number, last: number): [number, number] {
  const faces = [plan.levels[0].from, ...plan.levels.map((l) => l.to)];
  const snap = (h: number) => faces.find((f) => Math.abs(f - h) < 1.5 * step) ?? h;
  return [snap(list[first].h - step / 2), snap(list[last].h + step / 2)];
}

/**
 * The part of a level over which the outline really is cut away: the unbroken run around the middle
 * where at least a quarter of the area missing there (from a full circle) is still missing.
 */
function trimmedSpan(mesh: MeshData, plan: FeaturePlan, list: Slice[], from: number, to: number, full: number): [number, number] {
  const missing = (s: Slice) => {
    const loop = outerLoop(s);
    return loop ? full - area(loop) : 0;
  };
  const inLevel = list.filter((s) => s.h > from && s.h < to);
  if (inLevel.length < 3) return [from, to];
  const middle = (from + to) / 2;
  const start = inLevel.reduce((best, s, i) => (Math.abs(s.h - middle) < Math.abs(inLevel[best].h - middle) ? i : best), 0);
  const limit = 0.25 * missing(inLevel[start]);
  if (!(limit > 0)) return [from, to];
  const end = (step: 1 | -1, whole: number): number => {
    let i = start;
    while (inLevel[i + step] && missing(inLevel[i + step]) >= limit) i += step;
    const out = inLevel[i + step];
    if (!out) return whole;
    let inside = inLevel[i].h, outside = out.h;
    while (Math.abs(outside - inside) > 0.02) {
      const h = (inside + outside) / 2;
      if (missing(sliceAt(mesh, plan, h)) >= limit) inside = h;
      else outside = h;
    }
    return (inside + outside) / 2;
  };
  return [end(-1, from), end(1, to)];
}

/** Round holes off the axis, followed from section to section. */
function scanHoles(plan: FeaturePlan, list: Slice[], step: number, center: Vec2, spacing: number): PlanHole[] {
  type Found = { center: Vec2; radius: number };
  const items: { index: number; value: Found }[] = [];
  list.forEach((s, index) =>
    s.loops.forEach((loop, i) => {
      if (s.depths[i] % 2 !== 1 || s.loops.some((o, j) => j !== i && contains(loop, o[0]))) return;
      const pts = densify({ points: loop, closed: true }, spacing);
      const fit = fitCircle2D(pts);
      if (fit.radius < 1.5 || Math.hypot(fit.center[0] - center[0], fit.center[1] - center[1]) < Math.max(1, fit.radius)) return;
      // scanned holes are ragged, so judge the shape by its area against its fitted circle
      const filled = area(loop) / (Math.PI * fit.radius ** 2);
      const off = pts.map((p) => Math.abs(Math.hypot(p[0] - fit.center[0], p[1] - fit.center[1]) - fit.radius)).sort((a, b) => a - b);
      if (filled > 0.85 && filled < 1.15 && off[Math.floor(off.length * 0.9)] < Math.max(0.8, 0.15 * fit.radius)) items.push({ index, value: { center: fit.center, radius: fit.radius } });
    }),
  );
  const near = (a: Found, b: Found) => Math.hypot(a.center[0] - b.center[0], a.center[1] - b.center[1]) < Math.max(1, 0.3 * a.radius) && Math.abs(a.radius - b.radius) < Math.max(0.6, 0.15 * a.radius);
  const holes = runs(items, near)
    .filter((r) => r.values.length >= 2)
    .map((r) => {
      const [from, to] = ends(plan, list, step, r.first, r.last);
      return { center: [median(r.values.map((v) => v.center[0])), median(r.values.map((v) => v.center[1]))] as Vec2, radius: median(r.values.map((v) => v.radius)), from, to };
    });
  // holes of one pattern measure slightly differently: give them one size and depth
  const radial = (h: PlanHole) => Math.hypot(h.center[0] - center[0], h.center[1] - center[1]);
  const done = new Set<PlanHole>();
  for (const h of holes) {
    if (done.has(h)) continue;
    const set = holes.filter((o) => !done.has(o) && Math.abs(o.radius - h.radius) < Math.max(0.25, 0.04 * h.radius) && Math.abs(radial(o) - radial(h)) < 0.8 && Math.min(o.to, h.to) - Math.max(o.from, h.from) > 0);
    // a ragged hole is seen over only part of its depth: take the full range of the set
    const radius = median(set.map((o) => o.radius)), from = Math.min(...set.map((o) => o.from)), to = Math.max(...set.map((o) => o.to));
    set.forEach((o) => {
      done.add(o);
      Object.assign(o, { radius, from, to });
    });
  }
  return holes;
}

/** Zones of repeating teeth along the axis. */
function scanTeeth(plan: FeaturePlan, list: Slice[], step: number, center: Vec2, spacing: number) {
  const items = list.flatMap((s, index) => {
    const loop = outerLoop(s);
    if (!loop) return [];
    const fit = fitCircle2D(densify({ points: loop, closed: true }, spacing));
    const own = Math.hypot(fit.center[0] - center[0], fit.center[1] - center[1]) < 1.5 ? fit.center : center;
    const teeth = findTeeth({ points: loop, closed: true }, own, spacing);
    return teeth ? [{ index, value: { ...teeth, center: own } }] : [];
  });
  return runs(items, (a, b) => a.count === b.count && Math.abs(a.tip - b.tip) < Math.max(0.5, 0.02 * a.tip))
    .filter((r) => r.values.length >= 2)
    .map((r) => {
      const [from, to] = ends(plan, list, step, r.first, r.last);
      const teeth = r.values[r.values.length >> 1];
      const root = Math.min(...teeth.gap.points.map((p) => Math.hypot(p[0] - teeth.center[0], p[1] - teeth.center[1])));
      // run past an end only where nothing outside the tooth root is in the way
      const clear = (i: number) => !list[i] || (outerLoop(list[i]) ?? []).every((p) => Math.hypot(p[0] - center[0], p[1] - center[1]) < root);
      return { ...teeth, root, from: from - (clear(r.first - 2) ? 0.5 : 0), to: to + (clear(r.last + 2) ? 0.5 : 0) };
    });
}

/** How far a cut may run past an end: only where the scan has no material there. */
type Overshoot = (points: Vec2[], height: number) => number;

function overshootFor(mesh: MeshData, plan: FeaturePlan): Overshoot {
  const OVER = 0.5;
  return (points, height) => {
    const origin = scale(plan.frame.zAxis, height);
    const loops = sectionMesh(mesh, { kind: "plane", origin, normal: plan.frame.zAxis }).map((pl) =>
      pl.points.map((p): Vec2 => [dot(sub(p, origin), plan.frame.xAxis), dot(sub(p, origin), plan.frame.yAxis)]),
    );
    const solid = (p: Vec2) => {
      let hit = false;
      for (const loop of loops)
        for (let i = 0, j = loop.length - 1; i < loop.length; j = i++) {
          const a = loop[i], b = loop[j];
          if (a[1] > p[1] !== b[1] > p[1] && p[0] < a[0] + ((b[0] - a[0]) * (p[1] - a[1])) / (b[1] - a[1])) hit = !hit;
        }
      return hit;
    };
    return points.some(solid) ? 0 : OVER;
  };
}

/** A few points well inside a round hole. */
const probes = (h: PlanHole): Vec2[] => [h.center, ...[0, 1, 2, 3].map((i): Vec2 => [h.center[0] + 0.6 * h.radius * Math.cos((i * Math.PI) / 2), h.center[1] + 0.6 * h.radius * Math.sin((i * Math.PI) / 2)])];

/** Longest row of three or more points with one pitch. */
function equalRow(points: Vec2[]): number[] {
  let best: number[] = [];
  points.forEach((a, i) => {
    points.forEach((b, j) => {
      const dx = b[0] - a[0], dy = b[1] - a[1];
      if (i === j || Math.hypot(dx, dy) < 1) return;
      const row = [i, j];
      for (let n = 2; ; n++) {
        const next = points.findIndex((p, k) => !row.includes(k) && Math.hypot(p[0] - a[0] - n * dx, p[1] - a[1] - n * dy) < 0.4);
        if (next < 0) break;
        row.push(next);
      }
      if (row.length >= 3 && row.length > best.length) best = row;
    });
  });
  return best;
}

/** Middle of the outline of a plan, in sketch coordinates. */
function planMiddle(plan: FeaturePlan): Vec2 {
  const lo = [Infinity, Infinity], hi = [-Infinity, -Infinity];
  for (const l of plan.levels)
    for (const loop of l.loops)
      for (const p of loop.points)
        for (const k of [0, 1]) {
          lo[k] = Math.min(lo[k], p[k]);
          hi[k] = Math.max(hi[k], p[k]);
        }
  return [(lo[0] + hi[0]) / 2, (lo[1] + hi[1]) / 2];
}

/** Cuts for round holes: repeated equal holes become one hole and a pattern, or a mirrored half. */
function holeSteps(plan: FeaturePlan, holes: PlanHole[], over: Overshoot, axisAt: (h: number) => Pattern["axisOrigin"], center: Vec2 | null): TreeStep[] {
  const steps: TreeStep[] = [];
  // smaller loops in a section are scan noise; drill sizes are read to 0.1 mm
  holes = holes.filter((h) => h.radius > 0.75).map((h) => ({ ...h, radius: Math.round(h.radius * 20) / 20 }));
  const left = new Set(holes);
  const cut = (name: string, list: PlanHole[], pattern?: Pattern, mirror?: TreeStep["mirror"], also: PlanHole[] = []) => {
    // a through hole must run past the faces, or a thin skin or a failed cut is left behind
    const from = list[0].from - Math.min(...[...list, ...also].map((h) => over(probes(h), h.from - 0.4)));
    const to = list[0].to + Math.min(...[...list, ...also].map((h) => over(probes(h), h.to + 0.4)));
    steps.push({ op: "cut", name, frame: frameAt(plan, from), sketch: holeSketch(list), feature: { type: "extrude", distance: to - from }, pattern: pattern && { ...pattern, axisOrigin: axisAt(from) }, mirror });
  };
  if (center) {
    const radial = (h: PlanHole) => Math.hypot(h.center[0] - center[0], h.center[1] - center[1]);
    for (const h of holes) {
      if (!left.has(h) || radial(h) < 1) continue;
      const set = holes.filter((o) => left.has(o) && Math.abs(o.radius - h.radius) < 0.2 && Math.abs(o.from - h.from) < 0.1 && Math.abs(o.to - h.to) < 0.1 && Math.abs(radial(o) - radial(h)) < 0.3);
      if (set.length < 3) continue;
      const angles = set.map((o) => Math.atan2(o.center[1] - center[1], o.center[0] - center[0]));
      // the smallest equal spacing that every found hole sits on, with at most a third of them unseen
      const count = [3, 4, 5, 6, 8, 9, 10, 12, 16].find((n) => {
        const pitch = (2 * Math.PI) / n;
        return set.length <= n && 3 * set.length >= 2 * n && angles.every((a) => Math.abs((a - angles[0]) / pitch - Math.round((a - angles[0]) / pitch)) * pitch < 0.04);
      });
      if (!count) continue;
      set.forEach((o) => left.delete(o));
      cut(`Cut hole D${(2 * h.radius).toFixed(2)}, pattern x${count}`, [h], { count, axisOrigin: axisAt(h.from), axisDir: plan.frame.zAxis });
    }
  }
  // rows of equal holes
  const alike = (a: PlanHole, b: PlanHole) => Math.abs(a.radius - b.radius) < 0.2 && Math.abs(a.from - b.from) < 0.1 && Math.abs(a.to - b.to) < 0.1;
  for (const h of holes) {
    for (;;) {
      if (!left.has(h)) break;
      const set = [...left].filter((o) => alike(o, h));
      const row = equalRow(set.map((o) => o.center)).map((i) => set[i]);
      if (!row.length) break;
      row.forEach((o) => left.delete(o));
      const [a, b] = row;
      const along: Vec2 = [b.center[0] - a.center[0], b.center[1] - a.center[1]];
      const spacing = Math.hypot(...along);
      const axisDir = add(scale(plan.frame.xAxis, along[0] / spacing), scale(plan.frame.yAxis, along[1] / spacing));
      cut(`Cut hole D${(2 * a.radius).toFixed(1)}, linear x${row.length}`, [a], { count: row.length, axisOrigin: [0, 0, 0], axisDir, spacing: Math.round(spacing * 20) / 20 }, undefined, row);
    }
  }
  // two or more pairs mirrored about a middle plane of the part
  const middle = planMiddle(plan);
  for (const k of [0, 1]) {
    for (const group of holeGroups({ ...plan, holes: [...left] })) {
      const half: PlanHole[] = [], other: PlanHole[] = [];
      for (const h of group) {
        if (h.center[k] - middle[k] < h.radius) continue;
        const twin = group.find((o) => alike(o, h) && Math.hypot(o.center[k] - (2 * middle[k] - h.center[k]), o.center[1 - k] - h.center[1 - k]) < 0.5);
        if (twin) {
          half.push(h);
          other.push(twin);
        }
      }
      if (half.length < 2) continue;
      [...half, ...other].forEach((h) => left.delete(h));
      const normal = k ? plan.frame.yAxis : plan.frame.xAxis;
      cut(`Cut ${2 * half.length} holes, mirrored`, half, undefined, { origin: scale(normal, middle[k]), normal }, other);
    }
  }
  for (const group of holeGroups({ ...plan, holes: [...left] })) {
    const sizes = [...new Set(group.map((h) => `D${(2 * h.radius).toFixed(1)}`))].join(", ");
    cut(group.length > 1 ? `Cut ${group.length} holes ${sizes}` : `Cut hole ${sizes}`, group);
  }
  return steps;
}

function extrudeSteps(plan: FeaturePlan, spacing: number, over: Overshoot): TreeStep[] {
  const steps: TreeStep[] = [];
  for (const level of plan.levels) {
    const distance = level.to - level.from, frame = frameAt(plan, level.from);
    const round = !level.chains.length && level.circles.length === 1 ? ` (D${(2 * level.circles[0].radius).toFixed(1)})` : "";
    steps.push({ op: "add", name: `Extrude ${distance.toFixed(2)}${round}`, frame, sketch: levelSketch(level, spacing), feature: { type: "extrude", distance } });
    for (const t of level.tapers) {
      const angle = draftDeg(t.r0, t.r1, distance);
      steps.push({ op: "add", name: `Boss with ${Math.abs(angle).toFixed(1)} deg draft`, frame, sketch: levelSketch({ chains: [], circles: [{ center: t.center, radius: t.r0 }] }, spacing), feature: { type: "extrude", distance, draftDeg: angle } });
      if (t.inner.length) steps.push({ op: "cut", name: "Cut bore", frame, sketch: levelSketch({ chains: t.inner, circles: [] }, spacing), feature: { type: "extrude", distance } });
    }
  }
  return steps.concat(holeSteps(plan, plan.holes, over, () => [0, 0, 0], null));
}

/** Holes across the extrude axis; a failure here must not lose the rest of the tree. */
function countersinkCuts(mesh: MeshData, holes: Hole[], skip?: (hole: Hole) => boolean): TreeStep[] {
  try {
    return mouthSteps(mesh, holes, skip);
  } catch {
    return [];
  }
}

function sideHoles(input: MeshData, holes: Hole[]): TreeStep[] {
  try {
    return sideHoleSteps(input, holes);
  } catch {
    return [];
  }
}

export function planPart(scan: MeshData): PartPlan {
  // a helical flight round a turned core (feeder screw) is its own kind of part
  const screw = planScrew(scan);
  if (screw) return screw;
  // holes across the part are cut last: planned on the scan with them closed
  const first = planFeatures(scan);
  let across: Hole[] = [];
  try {
    across = findSideHoles(scan, first.frame.zAxis);
  } catch {
    /* no side holes found: plan the scan as it is */
  }
  const input = across.length ? plugSideHoles(scan, across) : scan;
  let plan = across.length ? planFeatures(input) : first;
  const spacing = planSpacing(plan);
  const tolerance = defaultTolerance(input);
  const { mesh } = cleanMesh(input, tolerance * 0.1);
  let { center, score } = findAxis(mesh, plan);
  const extrude = (): PartPlan => {
    let detailed = planFeatures(input, plan.frame.zAxis, true);
    // Thin steps that follow a fillet or a small draft only clutter the tree: when one level between
    // flat faces holds nearly the same volume, use that and leave the fillet to the user.
    const plain = planFeatures(input, plan.frame.zAxis);
    if (detailed.levels.length > plain.levels.length) {
      if (levelError(mesh, plain) - levelError(mesh, detailed) < 0.01) detailed = plain;
    }
    const cones = countersinkCuts(mesh, [...planHoles(plain), ...across]);
    // chamfers are only read where the levels are plain: a staircase already follows the bevel
    let chamfers: EdgeChamfer[] = [];
    if (detailed.levels.length === plain.levels.length) {
      try {
        chamfers = findEdgeChamfers(mesh, detailed);
      } catch {
        /* no chamfers: the tree stays as planned */
      }
    }
    return { type: "extrude", chamfers, teeth: 0, steps: [...extrudeSteps(detailed, spacing, overshootFor(mesh, detailed)), ...sideHoles(scan, across), ...cones], meshVolume: plan.meshVolume, countersinks: Math.max(0, countCountersinks(mesh, plain) - cones.length) };
  };
  // many stacked faces with much that does not turn about one axis: a crankshaft, built level by level
  if (score < (plan.stacked ? 0.6 : 0.4)) return extrude();
  let { list, step } = slices(mesh, plan);
  const measured = measureAxis(list, plan, spacing);
  if (measured) {
    if (measured.tilted) {
      plan = planFeatures(input, measured.dir);
      ({ score } = findAxis(mesh, plan));
      ({ list, step } = slices(mesh, plan));
    }
    center = [dot(measured.point, plan.frame.xAxis), dot(measured.point, plan.frame.yAxis)];
  }
  const over = overshootFor(mesh, plan);

  const { zAxis } = plan.frame;
  const axisAt = (h: number): Vec3 => add(add(scale(plan.frame.xAxis, center[0]), scale(plan.frame.yAxis, center[1])), scale(zAxis, h));
  const zMin = plan.levels[0].from, zMax = plan.levels[plan.levels.length - 1].to;
  const radius = (p: Vec2) => Math.hypot(p[0] - center[0], p[1] - center[1]);
  let rMax = 0;
  for (const l of plan.levels) for (const loop of l.loops) for (const p of loop.points) rMax = Math.max(rMax, radius(p));

  const cell = Math.max(0.02, Math.hypot(2 * rMax, zMax - zMin) / 3000);
  const profile = turnedOutline(mesh, axisAt(0), plan.frame, rMax, zMin, zMax, cell);
  if (!profile.length) return extrude();
  const x = plan.frame.xAxis;
  const steps: TreeStep[] = [{
    op: "add",
    name: "Revolve",
    frame: { origin: axisAt(0), xAxis: x, yAxis: zAxis, zAxis: cross(x, zAxis) },
    sketch: outlineSketch(profile, Math.max(0.05, spacing), Math.max(0.1, cell * 2)),
    feature: { type: "revolve", axisOrigin: axisAt(0), axisDir: zAxis },
  }];

  // repeating teeth anywhere along the axis (gears, splines, tone rings)
  const zones = scanTeeth(plan, list, step, center, spacing);
  for (const z of zones)
    steps.push({
      op: "cut",
      name: `Cut tooth gap, pattern x${z.count}`,
      frame: frameAt(plan, z.from),
      sketch: outlineSketch([z.gap], spacing, 0.08),
      feature: { type: "extrude", distance: z.to - z.from },
      pattern: { count: z.count, axisOrigin: add(axisAt(z.from), add(scale(plan.frame.xAxis, z.center[0] - center[0]), scale(plan.frame.yAxis, z.center[1] - center[1]))), axisDir: zAxis },
    });
  // a nearly straight arc becomes a line; arcs in a tooth zone become chords
  const size = Math.max(2 * rMax, zMax - zMin);
  steps[0].sketch = straighten(steps[0].sketch, (arc, radiusOfArc) =>
    radiusOfArc > size || zones.some((z) => arc.some((p) => p[0] > z.root - 0.5) && Math.max(...arc.map((p) => p[1])) > z.from - 1 && Math.min(...arc.map((p) => p[1])) < z.to + 1),
  );

  // flats the revolve cannot make: only where the outline stays the same through the whole level
  for (const l of plan.levels) {
    if (zones.some((z) => z.from < l.to - 0.5 && z.to > l.from + 0.5)) continue;
    const found = [0.2, 0.5, 0.8].map((f) => outerLoop(sliceAt(mesh, plan, l.from + f * (l.to - l.from))));
    if (!found.every((loop): loop is Vec2[] => !!loop)) continue;
    const [, mid] = found;
    const reach = found.map((loop) => loop.reduce((m, p) => Math.max(m, radius(p)), 0));
    const low = mid.reduce((m, p) => Math.min(m, radius(p)), Infinity);
    const constant = found.every((loop, i) => Math.abs(area(loop) / area(mid) - 1) < 0.02 && Math.abs(reach[i] - reach[1]) < 0.5);
    if (!constant || reach[1] - low < Math.max(1, reach[1] * 0.06)) continue;
    // a keyway need not run the whole level: three samples can all fall inside it
    const [from, to] = trimmedSpan(mesh, plan, list, l.from, l.to, Math.PI * reach[1] ** 2);
    const short = from > l.from || to < l.to;
    const sketch = outlineSketch([{ points: mid, closed: true }], spacing, 0.1);
    addCircle(sketch, addPoint(sketch, center), reach[1] + 1);
    // the cut ends square, also where the scan has a rounded keyway end
    steps.push({ op: "cut", name: short ? "Trim outline (check end shape)" : "Trim outline", frame: frameAt(plan, from), sketch, feature: { type: "extrude", distance: to - from } });
  }

  // holes and non-round pockets that do not turn about the axis
  const concentric = (p: Vec2) => radius(p) < 1;
  steps.push(...holeSteps(plan, scanHoles(plan, list, step, center, spacing), over, axisAt, center));

  const pockets: { loop: Chain; from: number; to: number; height: number }[] = [];
  for (const l of plan.levels) {
    l.loops.forEach((loop, i) => {
      const free = l.chains.includes(loop) || l.tapers.some((t) => t.inner.includes(loop));
      if (l.depths[i] % 2 !== 1 || !free) return;
      const m = middle(loop.points);
      // a pocket with material inside cannot be cut as one piece
      if (l.loops.some((o, j) => j !== i && l.depths[j] > l.depths[i] && Math.hypot(...[0, 1].map((k) => middle(o.points)[k] - m[k])) < 1) ) return;
      const same = pockets.find((p) => Math.hypot(middle(p.loop.points)[0] - m[0], middle(p.loop.points)[1] - m[1]) < 1 && Math.abs(area(p.loop.points) / area(loop.points) - 1) < 0.25);
      if (!same) pockets.push({ loop, from: l.from, to: l.to, height: l.to - l.from });
      else {
        if (l.to - l.from > same.height) [same.loop, same.height] = [loop, l.to - l.from];
        same.from = Math.min(same.from, l.from);
        same.to = Math.max(same.to, l.to);
      }
    });
  }
  for (const p of pockets) {
    const m = middle(p.loop.points);
    const inner = p.loop.points.map(([x, y]): Vec2 => [m[0] + 0.6 * (x - m[0]), m[1] + 0.6 * (y - m[1])]);
    p.from -= over(inner, p.from - 0.4);
    p.to += over(inner, p.to + 0.4);
  }
  for (const p of pockets)
    steps.push({ op: "cut", name: concentric(middle(p.loop.points)) ? "Cut bore and key slot" : "Cut pocket", frame: frameAt(plan, p.from), sketch: outlineSketch([p.loop], spacing, 0.08), feature: { type: "extrude", distance: p.to - p.from } });

  steps.push(...sideHoles(scan, across));
  // mouths of holes beside the turned axis (those on it are part of the revolve outline)
  const offAxis = (h: Hole) => Math.hypot(dot(h.center, plan.frame.xAxis) - center[0], dot(h.center, plan.frame.yAxis) - center[1]) > 1;
  const cones = countersinkCuts(mesh, [...planHoles(plan).filter(offAxis), ...across]);
  steps.push(...cones);
  return {
    type: steps.length === 1 && score > 0.85 ? "revolve" : "mixed",
    axis: { origin: axisAt(0), dir: zAxis, length: zMax - zMin },
    teeth: zones.reduce((m, z) => Math.max(m, z.count), 0),
    steps,
    meshVolume: plan.meshVolume,
    countersinks: Math.max(0, countCountersinks(mesh, plan, center) - cones.length),
  };
}
