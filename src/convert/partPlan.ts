/**
 * Decide how a part was made (turned, extruded or both), find repeating features, and describe a
 * short feature tree: one revolve or a few extrudes, then cuts, with circular patterns.
 */
import type { Frame, MeshData, Vec2, Vec3 } from "../core/types";
import { add, cross, dot, scale, sub } from "../core/vec";
import { sectionMesh } from "../mesh/section";
import { autoSketch, circleThrough } from "../sketch/fit2d";
import { densify, type Chain } from "../sketch/halfProfile";
import { mergeSketch } from "../sketch/merge";
import { addArc, addCircle, addLine, addPoint, createSketch, ensureOrigin, findNearest, type Sketch } from "../sketch/model";
import { extractProfiles } from "../sketch/profiles";
import { simplifyPolyline } from "../sketch/simplify";
import { faces, frameAt, planFeatures, type FeaturePlan, type PlanHole } from "./featurePlan";
import { cleanMesh, defaultTolerance } from "./index";
import { draftDeg, holeGroups, holeSketch, levelSketch, planSpacing } from "./treeSketch";

export type PartType = "revolve" | "extrude" | "mixed";

export interface Pattern {
  count: number;
  axisOrigin: Vec3;
  axisDir: Vec3;
}

export interface TreeStep {
  op: "add" | "cut";
  name: string;
  frame: Frame;
  sketch: Sketch;
  feature: { type: "extrude"; distance: number; draftDeg?: number } | { type: "revolve"; axisOrigin: Vec3; axisDir: Vec3 };
  pattern?: Pattern;
}

export interface PartPlan {
  type: PartType;
  /** axis of the turned body (revolve and mixed parts) */
  axis?: { origin: Vec3; dir: Vec3; length: number };
  /** teeth around the outline, 0 if none */
  teeth: number;
  steps: TreeStep[];
  meshVolume: number;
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
function straightenBeyond(sketch: Sketch, radius: number): Sketch {
  const out = createSketch();
  ensureOrigin(out);
  const at = (p: Vec2) => findNearest(out, p, 1e-3, { pointsOnly: true })?.id ?? addPoint(out, p);
  const line = (a: Vec2, b: Vec2) => addLine(out, at(a), at(b));
  for (const loop of extractProfiles(sketch).profile.loops)
    for (const s of loop) {
      if (s.type === "line") line(s.a, s.b);
      else if (s.type === "arc") {
        if (Math.max(s.start[0], s.mid[0], s.end[0]) > radius) {
          line(s.start, s.mid);
          line(s.mid, s.end);
        } else {
          const c = circleThrough(s.start, s.mid, s.end);
          if (!c) line(s.start, s.end);
          else {
            const ccw = (s.mid[0] - s.start[0]) * (s.end[1] - s.start[1]) - (s.mid[1] - s.start[1]) * (s.end[0] - s.start[0]) > 0;
            addArc(out, addPoint(out, c), at(ccw ? s.start : s.end), at(ccw ? s.end : s.start));
          }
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

/** Cuts for round holes: equally spaced equal holes become one hole and a circular pattern. */
function holeSteps(plan: FeaturePlan, holes: PlanHole[], over: Overshoot, axisAt: (h: number) => Pattern["axisOrigin"], center: Vec2 | null): TreeStep[] {
  const steps: TreeStep[] = [];
  const left = new Set(holes);
  const cut = (name: string, list: PlanHole[], pattern?: Pattern) => {
    // a through hole must run past the faces, or a thin skin or a failed cut is left behind
    const from = list[0].from - Math.min(...list.map((h) => over(probes(h), h.from - 0.4)));
    const to = list[0].to + Math.min(...list.map((h) => over(probes(h), h.to + 0.4)));
    steps.push({ op: "cut", name, frame: frameAt(plan, from), sketch: holeSketch(list), feature: { type: "extrude", distance: to - from }, pattern: pattern && { ...pattern, axisOrigin: axisAt(from) } });
  };
  if (center) {
    const radial = (h: PlanHole) => Math.hypot(h.center[0] - center[0], h.center[1] - center[1]);
    for (const h of holes) {
      if (!left.has(h) || radial(h) < 1) continue;
      const set = holes.filter((o) => left.has(o) && Math.abs(o.radius - h.radius) < 0.2 && Math.abs(o.from - h.from) < 0.1 && Math.abs(o.to - h.to) < 0.1 && Math.abs(radial(o) - radial(h)) < 0.3);
      if (set.length < 3) continue;
      const angles = set.map((o) => Math.atan2(o.center[1] - center[1], o.center[0] - center[0])).sort((a, b) => a - b);
      const step = (2 * Math.PI) / set.length;
      if (!angles.every((a, i) => Math.abs(((angles[(i + 1) % set.length] - a + 2 * Math.PI) % (2 * Math.PI)) - step) < 0.03)) continue;
      set.forEach((o) => left.delete(o));
      cut(`Cut hole D${(2 * h.radius).toFixed(2)}, pattern x${set.length}`, [h], { count: set.length, axisOrigin: axisAt(h.from), axisDir: plan.frame.zAxis });
    }
  }
  for (const group of holeGroups({ ...plan, holes: [...left] })) cut(`Cut ${group.length} hole${group.length > 1 ? "s" : ""}`, group);
  return steps;
}

function extrudeSteps(plan: FeaturePlan, spacing: number, over: Overshoot): TreeStep[] {
  const steps: TreeStep[] = [];
  for (const level of plan.levels) {
    const distance = level.to - level.from, frame = frameAt(plan, level.from);
    steps.push({ op: "add", name: `Extrude ${distance.toFixed(2)}`, frame, sketch: levelSketch(level, spacing), feature: { type: "extrude", distance } });
    for (const t of level.tapers) {
      const angle = draftDeg(t.r0, t.r1, distance);
      steps.push({ op: "add", name: `Boss with ${Math.abs(angle).toFixed(1)} deg draft`, frame, sketch: levelSketch({ chains: [], circles: [{ center: t.center, radius: t.r0 }] }, spacing), feature: { type: "extrude", distance, draftDeg: angle } });
      if (t.inner.length) steps.push({ op: "cut", name: "Cut bore", frame, sketch: levelSketch({ chains: t.inner, circles: [] }, spacing), feature: { type: "extrude", distance } });
    }
  }
  return steps.concat(holeSteps(plan, plan.holes, over, () => [0, 0, 0], null));
}

export function planPart(input: MeshData): PartPlan {
  const plan = planFeatures(input);
  const spacing = planSpacing(plan);
  const tolerance = defaultTolerance(input);
  const { mesh } = cleanMesh(input, tolerance * 0.1);
  const { center, score } = findAxis(mesh, plan);
  const over = overshootFor(mesh, plan);
  const extrude = (): PartPlan => ({ type: "extrude", teeth: 0, steps: extrudeSteps(plan, spacing, over), meshVolume: plan.meshVolume });
  if (score < 0.4) return extrude();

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

  // outline of each level: teeth, or flats that the revolve cannot make
  const outers = plan.levels.map((l) => {
    const top = l.loops.filter((_, i) => l.depths[i] === 0);
    const loop = top.sort((a, b) => area(b.points) - area(a.points))[0];
    return loop ? { level: l, loop, teeth: findTeeth(loop, center, spacing) } : null;
  });
  const toothed = outers.flatMap((o) => (o?.teeth ? [{ ...o, teeth: o.teeth }] : []));
  let teeth = 0;
  if (toothed.length) {
    const main = toothed.sort((a, b) => b.level.to - b.level.from - (a.level.to - a.level.from))[0];
    const same = toothed.filter((o) => o.teeth.count === main.teeth.count);
    let from = Math.min(...same.map((o) => o.level.from)), to = Math.max(...same.map((o) => o.level.to));
    // a tool face level with a face of the blank makes the cut fail: overshoot where nothing is in the way
    const root = Math.min(...main.teeth.gap.points.map(radius));
    const clear = (h: number) => outers.every((o) => !o || h <= o.level.from || h >= o.level.to || o.loop.points.every((p) => radius(p) < root));
    if (clear(from - 0.5)) from -= 0.5;
    if (clear(to + 0.5)) to += 0.5;
    steps[0].sketch = straightenBeyond(steps[0].sketch, root - 0.5);
    teeth = main.teeth.count;
    steps.push({
      op: "cut",
      name: `Cut tooth gap, pattern x${teeth}`,
      frame: frameAt(plan, from),
      sketch: outlineSketch([main.teeth.gap], spacing, 0.08),
      feature: { type: "extrude", distance: to - from },
      pattern: { count: teeth, axisOrigin: axisAt(from), axisDir: zAxis },
    });
  } else
    for (const o of outers) {
      if (!o) continue;
      const radii = o.loop.points.map(radius);
      const lo = radii.reduce((a, b) => Math.min(a, b), Infinity), hi = radii.reduce((a, b) => Math.max(a, b), 0);
      if (hi - lo < Math.max(0.4, hi * 0.02)) continue;
      const sketch = outlineSketch([o.loop], spacing, 0.1);
      addCircle(sketch, addPoint(sketch, center), hi + 1);
      steps.push({ op: "cut", name: "Trim outline", frame: frameAt(plan, o.level.from), sketch, feature: { type: "extrude", distance: o.level.to - o.level.from } });
    }

  // holes and non-round pockets that do not turn about the axis
  const concentric = (p: Vec2) => radius(p) < 1;
  const round = plan.holes.filter((h) => !concentric(h.center));
  for (const l of plan.levels) for (const c of l.circles) if (c.bore && !concentric(c.center)) round.push({ ...c, from: l.from, to: l.to });
  steps.push(...holeSteps(plan, round, over, axisAt, center));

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

  return {
    type: steps.length === 1 && score > 0.85 ? "revolve" : "mixed",
    axis: { origin: axisAt(0), dir: zAxis, length: zMax - zMin },
    teeth,
    steps,
    meshVolume: plan.meshVolume,
  };
}
