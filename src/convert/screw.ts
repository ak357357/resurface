/**
 * Feeder screws and other parts with one helical flight round a turned core. The core is the
 * smallest radius at each height over all angles (a flight is absent at some angle, so it drops
 * out); the flight is one axial cross-section, measured at one angle, swept along a helix. The
 * axis, pitch and hand come from the kinematic helix fit.
 */
import type { HelixParams } from "../cad/helix";
import type { MeshData, Vec2, Vec3 } from "../core/types";
import { add, cross, dot, normalize, scale, sub } from "../core/vec";
import { detectHelix, type DetectedHelix } from "../fit/helix";
import { sectionMesh } from "../mesh/section";
import { addLine, addPoint, createSketch, ensureOrigin, type Sketch } from "../sketch/model";
import { simplifyPolyline } from "../sketch/simplify";
import { radialFrame, radialPoints } from "../cad/radialLoft";
import type { PartPlan, TreeStep } from "./partPlan";
import { radialLoftOf } from "./radialScan";

const PLANES = 18;
/** First section angle: off the mesh's own axis-aligned edges. */
const A0 = 0.0137;

function polygonSketch(points: Vec2[]): Sketch {
  const sketch = createSketch();
  ensureOrigin(sketch);
  const ids = points.map((p) => addPoint(sketch, p));
  ids.forEach((id, i) => addLine(sketch, id, ids[(i + 1) % ids.length]));
  return sketch;
}

const median = (v: number[]): number => [...v].sort((a, b) => a - b)[Math.floor(v.length / 2)];

/** A screw with a helical flight as core revolve + flight sweep, or null when the part is not one. */
export function planScrew(mesh: MeshData): PartPlan | null {
  let h: DetectedHelix;
  try {
    h = detectHelix(mesh);
  } catch {
    return null;
  }
  const axis = normalize(h.axis);
  const O = h.origin;
  const x0 = normalize(cross(Math.abs(axis[2]) < 0.9 ? [0, 0, 1] : [1, 0, 0], axis));
  const y0 = cross(axis, x0);
  const P = mesh.positions, I = mesh.indices;
  let zMin = Infinity, zMax = -Infinity, vol = 0;
  for (let i = 0; i < P.length; i += 3) {
    const z = (P[i] - O[0]) * axis[0] + (P[i + 1] - O[1]) * axis[1] + (P[i + 2] - O[2]) * axis[2];
    zMin = Math.min(zMin, z);
    zMax = Math.max(zMax, z);
  }
  for (let t = 0; t < I.length; t += 3) {
    const a: Vec3 = [P[3 * I[t]], P[3 * I[t] + 1], P[3 * I[t] + 2]], b: Vec3 = [P[3 * I[t + 1]], P[3 * I[t + 1] + 1], P[3 * I[t + 1] + 2]], c: Vec3 = [P[3 * I[t + 2]], P[3 * I[t + 2] + 1], P[3 * I[t + 2] + 2]];
    vol += dot(a, cross(b, c));
  }
  const length = zMax - zMin, pitch = h.pitch;
  if (!(pitch > 0) || length < 2.5 * pitch) return null;

  const cell = Math.max(0.03, Math.min(0.15, pitch / 120));
  const bins = Math.ceil(length / cell);
  const zAt = (j: number) => zMin + (j + 0.5) * cell;
  // largest radius at each height, on both sides of each of PLANES axial sections
  const env: Float32Array[] = [];
  for (let k = 0; k < PLANES; k++) {
    const a = A0 + (Math.PI * k) / PLANES;
    const e = add(scale(x0, Math.cos(a)), scale(y0, Math.sin(a)));
    const right = new Float32Array(bins).fill(-Infinity), left = new Float32Array(bins).fill(-Infinity);
    for (const pl of sectionMesh(mesh, { kind: "plane", origin: O, normal: cross(axis, e) })) {
      if (!pl.closed) continue;
      const pts = pl.points.map((p): Vec2 => [dot(sub(p, O), e), dot(sub(p, O), axis)]);
      pts.forEach((p, i) => {
        const q = pts[(i + 1) % pts.length];
        const lo = Math.min(p[1], q[1]), hi = Math.max(p[1], q[1]);
        if (!(hi > lo)) return;
        for (let j = Math.max(0, Math.ceil((lo - zMin) / cell - 0.5)); j < bins; j++) {
          const z = zAt(j);
          if (z >= hi) break;
          if (z < lo) continue;
          const u = p[0] + ((q[0] - p[0]) * (z - p[1])) / (q[1] - p[1]);
          if (u > right[j]) right[j] = u;
          if (-u > left[j]) left[j] = -u;
        }
      });
    }
    env.push(right, left);
  }
  const core = new Float32Array(bins).fill(NaN), top = new Float32Array(bins).fill(NaN);
  for (let j = 0; j < bins; j++) {
    let lo = Infinity, hi = -Infinity;
    for (const f of env) {
      if (f[j] === -Infinity) continue;
      lo = Math.min(lo, f[j]);
      hi = Math.max(hi, f[j]);
    }
    if (hi > -Infinity) {
      core[j] = lo;
      top[j] = hi;
    }
  }
  const centre = Array.from(core.subarray(Math.floor(bins * 0.2), Math.ceil(bins * 0.8))).filter((v) => v === v);
  if (centre.length < 10) return null;
  const rCore = median(centre);
  const rOuter = Math.max(...Array.from(top).filter((v) => v === v));
  const dh = rOuter - rCore;
  // thread-sized relief (a bolt) is left to the revolve; a feeder flight stands well proud
  if (!(dh >= Math.max(0.8, 0.2 * rOuter)) || !(rCore > 0.5)) return null;

  /** The whole screw as one loft through radial sections of the scan (no boolean needed). */
  function radialPlan(follow: boolean): PartPlan | null {
    const radial = radialLoftOf(mesh, { O, axis, x0, y0 }, zMin, zMax, Math.min(pitch / 24, length / 220), follow ? ((h.leftHand ? -1 : 1) * 2 * Math.PI) / pitch : 0);
    if (!radial) return null;
    const first = radial.sections[0];
    const step: TreeStep = {
      op: "add",
      name: `Screw, loft through ${radial.sections.length} sections, pitch ${pitch.toFixed(2)} ${h.leftHand ? "left" : "right"} hand`,
      frame: radialFrame(radial, first.z),
      sketch: polygonSketch(radialPoints(first.r, radial.angles, (radial.twist ?? 0) * first.z)),
      feature: { type: "radialLoft", radial },
    };
    return { type: "screw", axis: { origin: O, dir: axis, length }, teeth: 0, steps: [step], meshVolume: Math.abs(vol / 6), countersinks: 0, notModelled: "The bore, if there is one, is not modelled." };
  }

  // a tooth stands on the core: a run over a chamfer, a cap or a bore edge is not part of the flight
  const onCore = (a: number, b: number): boolean => {
    // against the core under the tooth itself: a tapered or stepped core is not one radius
    const ref = core[Math.floor((a + b) / 2)];
    for (let k = Math.max(0, a - 1); k <= Math.min(bins - 1, b + 1); k++) if (!(Math.abs(core[k] - ref) < 0.2 * dh)) return false;
    return ref === ref && ref > 0.5 * rCore && ref < 1.6 * rCore;
  };
  // flight teeth in the first axial section
  const f0 = env[0], delta = Math.max(0.1, 0.1 * dh);
  /** Blank cylinder minus a groove swept along a path of changing pitch. */
  function grooved(): PartPlan | null {
    const lofted = radialPlan(!changing);
    if (lofted) return lofted;
    const valley = rCore + 0.3 * dh;
    const found: { a: number; b: number }[] = [];
    for (let j = 1; j < bins - 1; j++) {
      if (!(f0[j] < valley)) continue;
      let b = j;
      while (b + 1 < bins && f0[b + 1] < valley) b++;
      let low = Infinity;
      for (let k = j; k <= b; k++) low = Math.min(low, f0[k]);
      if (j > 1 && b < bins - 2 && b - j >= 1 && low >= rCore - 0.15 * dh) found.push({ a: j, b });
      j = b;
    }
    if (found.length < 3) return null;
    const zg = found.map((g) => zMin + ((g.a + g.b + 1) / 2) * cell);
    const gaps = zg.slice(1).map((z, i) => z - zg[i]);
    const gm = median(gaps);
    // one groove per turn: no turn missed or doubled
    if (gaps.some((g) => g < 0.5 * gm || g > 1.6 * gm)) return null;
    const n = zg.length;
    const slope = zg.map((_, i) => (i === 0 ? gaps[0] : i === n - 1 ? gaps[n - 2] : gaps[i - 1] * gaps[i] > 0 ? (2 * gaps[i - 1] * gaps[i]) / (gaps[i - 1] + gaps[i]) : 0));
    /** groove centre height after u turns from the first groove; straight beyond the ends */
    const zOf = (u: number): number => {
      if (u <= 0) return zg[0] + u * gaps[0];
      if (u >= n - 1) return zg[n - 1] + (u - (n - 1)) * gaps[n - 2];
      const i = Math.min(n - 2, Math.floor(u)), t = u - i;
      return (2 * t ** 3 - 3 * t ** 2 + 1) * zg[i] + (t ** 3 - 2 * t ** 2 + t) * slope[i] + (-2 * t ** 3 + 3 * t ** 2) * zg[i + 1] + (t ** 3 - t ** 2) * slope[i + 1];
    };
    // Section of the groove, taken at the tightest turn: it must be narrower than the pitch there
    // or neighbouring turns of the swept tool overlap, which the kernel cannot cut.
    const tight = zg.reduce((best, _, i) => (Math.min(gaps[Math.min(i, n - 2)], gaps[Math.max(0, i - 1)]) < Math.min(gaps[Math.min(best, n - 2)], gaps[Math.max(0, best - 1)]) ? i : best), 0);
    const ref = found[tight];
    const zc = zMin + ((ref.a + ref.b + 1) / 2) * cell;
    const half = 0.47 * Math.min(...gaps);
    const tip = rOuter - 0.04 * dh;
    let jL = ref.a, jR = ref.b;
    while (jL > 1 && zc - zAt(jL - 1) < half && f0[jL] < tip) jL--;
    while (jR < bins - 2 && zAt(jR + 1) - zc < half && f0[jR] < tip) jR++;
    const floor: Vec2[] = [];
    for (let j = jL; j <= jR; j++) floor.push([f0[j], zAt(j) - zc]);
    const rTop = rOuter + 0.6;
    const poly = [...simplifyPolyline(floor, Math.max(0.03, cell * 0.8)), [rTop, zAt(jR) - zc] as Vec2, [rTop, zAt(jL) - zc] as Vec2];
    const rPath = rCore + 0.5 * dh;
    const uS = -Math.ceil((zg[0] - zMin + 0.6 * gm) / gaps[0]), uE = n - 1 + Math.ceil((zMax + 0.6 * gm - zg[n - 1]) / gaps[n - 2]);
    const path: Vec3[] = [];
    const steps = Math.ceil((uE - uS) * 36);
    for (let i = 0; i <= steps; i++) {
      const u = uS + ((uE - uS) * i) / steps, a = A0 + sgn * 2 * Math.PI * u;
      path.push(add(add(O, scale(axis, zOf(u))), add(scale(x0, rPath * Math.cos(a)), scale(y0, rPath * Math.sin(a)))));
    }
    const e0 = add(scale(x0, Math.cos(A0)), scale(y0, Math.sin(A0)));
    const start = add(O, scale(axis, zOf(uS)));
    const helix: HelixParams = { origin: start, axis, radius: rPath, pitch: (zg[n - 1] - zg[0]) / (n - 1), turns: uE - uS, leftHand: h.leftHand, xDir: e0 };
    // the blank: the largest radius at each height
    const outline: Vec2[] = [];
    for (let j = 0; j < bins; j++) if (top[j] === top[j]) outline.push([top[j], zAt(j)]);
    outline[0] = [outline[0][0], zMin];
    outline[outline.length - 1] = [outline[outline.length - 1][0], zMax];
    const blank = simplifyPolyline(outline, 0.08);
    const pitchText = Math.abs(gaps[0] - gaps[n - 2]) > 0.06 * gm ? `pitch ${gaps[0].toFixed(2)} to ${gaps[n - 2].toFixed(2)}` : `pitch ${helix.pitch.toFixed(2)}`;
    const blankStep: TreeStep = { op: "add", name: "Revolve blank", frame: { origin: O, xAxis: x0, yAxis: axis, zAxis: cross(x0, axis) }, sketch: polygonSketch([[0, zMin], ...blank, [0, zMax]]), feature: { type: "revolve", axisOrigin: O, axisDir: axis } };
    const grooveFrame = { origin: start, xAxis: e0, yAxis: axis, zAxis: cross(e0, axis) };
    const name = `Helical groove, ${pitchText}, ${h.leftHand ? "left" : "right"} hand`;
    // The kernel does not cut a swept helical groove reliably (the cut comes back invalid, fails or
    // takes minutes), so the blank is built and the groove is left as a path and a section for a
    // Sweep Cut. A flight that is added, not cut, is built (see the tooth case below).
    return {
      type: "screw",
      axis: { origin: O, dir: axis, length },
      teeth: 0,
      steps: [blankStep],
      meshVolume: Math.abs(vol / 6),
      countersinks: 0,
      references: [{ name: `Groove path, ${pitchText}`, curve: path }, { name: "Groove section", frame: grooveFrame, sketch: polygonSketch(poly) }],
      notModelled: `The ${changing ? "changing-pitch " : ""}groove (${name.replace("Helical groove, ", "")}) was not cut: its path and section are in the tree, use Sweep Cut with them.`,
    };
  }

  const runs: { a: number; b: number }[] = [];
  for (let j = 0; j < bins; j++) {
    if (!(f0[j] - core[j] > delta)) continue;
    let b = j;
    while (b + 1 < bins && f0[b + 1] - core[b + 1] > delta) b++;
    if (j > 0 && b < bins - 1 && (b - j + 1) * cell <= 0.95 * pitch && b - j >= 2 && onCore(j, b)) runs.push({ a: j, b });
    j = b;
  }
  if (runs.length < 2) return null;
  const sgn = h.leftHand ? -1 : 1;
  // which of the two keeps its width from turn to turn is the tool: a bar flight is one width
  // whatever the pitch, a worm is cut by a tool of one width. With changing pitch the other one
  // changes width, so it cannot be swept as a constant section.
  const toothW = runs.map((r) => (r.b - r.a + 1) * cell);
  const grooveW = runs.slice(1).map((r, i) => (r.a - runs[i].b - 1) * cell);
  const cv = (v: number[]) => {
    const m = v.reduce((a, b) => a + b, 0) / v.length;
    return Math.sqrt(v.reduce((a, b) => a + (b - m) ** 2, 0) / v.length) / m;
  };
  const spans = runs.slice(1).map((r, i) => (r.a + r.b - runs[i].a - runs[i].b) / 2 * cell);
  const changing = Math.max(...spans) > 1.08 * Math.min(...spans);
  if (changing ? cv(grooveW) < cv(toothW) : median(toothW) > 0.6 * pitch) return grooved();
  if (changing) return null;
  const centres = runs.map((r) => zMin + ((r.a + r.b + 1) / 2) * cell);
  const gaps = centres.slice(1).map((c, i) => c - centres[i]);
  // one start: neighbouring teeth are one pitch apart
  if (Math.abs(median(gaps) - pitch) > 0.06 * pitch) return null;
  const mid = (zMin + zMax) / 2;
  const tooth = runs[centres.reduce((best, c, i) => (Math.abs(c - mid) < Math.abs(centres[best] - mid) ? i : best), 0)];
  const zc = zMin + ((tooth.a + tooth.b + 1) / 2) * cell;
  const width = (tooth.b - tooth.a + 1) * cell;
  const rLocal = median(Array.from(core.subarray(Math.max(0, tooth.a - 3), Math.min(bins, tooth.b + 4))).filter((v) => v === v));
  const base = rLocal - Math.min(0.5, 0.2 * rLocal);
  const outline: Vec2[] = [[base, zAt(tooth.a) - zc]];
  for (let j = tooth.a; j <= tooth.b; j++) outline.push([f0[j], zAt(j) - zc]);
  outline.push([base, zAt(tooth.b) - zc]);
  const toothPoly = simplifyPolyline(outline, Math.max(0.03, cell * 0.8));

  // where the flight starts and ends: the lowest and highest tooth over all section angles. Each
  // tooth sits on the helix, so the lowest one is the start (to within half a section step).
  const angleOf = (i: number) => A0 + (Math.PI * (i >> 1)) / PLANES + (i & 1 ? Math.PI : 0);
  let lowest: { z: number; angle: number } | null = null, highest: { z: number; angle: number } | null = null;
  env.forEach((f, i) => {
    for (let j = 1; j < bins - 1; j++) {
      if (!(f[j] - core[j] > delta)) continue;
      let b = j;
      while (b + 1 < bins && f[b + 1] - core[b + 1] > delta) b++;
      if (b < bins - 1 && b - j >= 2 && (b - j + 1) * cell <= 0.95 * pitch && onCore(j, b)) {
        const z = zMin + ((j + b + 1) / 2) * cell, angle = angleOf(i);
        if (!lowest || z < lowest.z) lowest = { z, angle };
        if (!highest || z > highest.z) highest = { z, angle };
      }
      j = b;
    }
  });
  if (!lowest || !highest) return null;
  const first = lowest as { z: number; angle: number }, end = highest as { z: number; angle: number };
  const half = (0.5 * pitch) / (2 * PLANES);
  const zStart = first.z - half, zEnd = end.z + half;
  const turns = (zEnd - zStart) / pitch;
  if (!(turns >= 1)) return null;
  const phase = first.angle - sgn * Math.PI / (2 * PLANES) - A0;
  const eStart = add(scale(x0, Math.cos(A0 + phase)), scale(y0, Math.sin(A0 + phase)));
  const helix: HelixParams = { origin: add(O, scale(axis, zStart)), axis, radius: rLocal, pitch, turns, leftHand: h.leftHand, xDir: eStart };

  // the core: smallest radius at each height
  const profile: Vec2[] = [];
  for (let j = 0; j < bins; j++) if (core[j] === core[j]) profile.push([core[j], zAt(j)]);
  profile[0] = [profile[0][0], zMin];
  profile[profile.length - 1] = [profile[profile.length - 1][0], zMax];
  const outer = simplifyPolyline(profile, 0.08);
  const coreSketch = polygonSketch([[0, zMin], ...outer, [0, zMax]]);

  const steps: TreeStep[] = [
    {
      op: "add",
      name: "Revolve shaft core",
      frame: { origin: O, xAxis: x0, yAxis: axis, zAxis: cross(x0, axis) },
      sketch: coreSketch,
      feature: { type: "revolve", axisOrigin: O, axisDir: axis },
    },
    {
      op: "add",
      name: `Helical flight, pitch ${pitch.toFixed(2)} ${h.leftHand ? "left" : "right"} hand`,
      frame: { origin: helix.origin, xAxis: eStart, yAxis: axis, zAxis: cross(eStart, axis) },
      sketch: polygonSketch(toothPoly),
      feature: { type: "sweep", helix },
    },
  ];
  return { type: "screw", axis: { origin: O, dir: axis, length }, teeth: 0, steps, meshVolume: Math.abs(vol / 6), countersinks: 0, fallback: radialPlan(true) ?? undefined };
}
