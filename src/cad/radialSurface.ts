/**
 * The exact surface of a RadialLoft, built here instead of by the kernel's loft. The kernel's loft
 * fits one long surface patch per angle through all the sections by approximation, which wiggles
 * where the radius changes quickly (the flanks of a flight). Here every angle is a cubic curve
 * through its points on the sections (Hermite, slopes limited so there is no overshoot), and
 * between two neighbouring angles the surface is straight. The surface passes through every
 * measured point, and each patch is a plain B-spline face the kernel only has to sew.
 */
import type { BSplineSurfaceDef, Profile2D, Vec3 } from "../core/types";
import { radialFrame, radialPoints, type RadialLoft } from "./radialLoft";

/** Section ranges [first, last] of each group: sections closer than 0.1 mm are a step, cut so the step stays sharp. */
export function radialGroups(rl: RadialLoft): [number, number][] {
  const n = rl.sections.length;
  const cuts = [0];
  for (let i = 1; i < n; i++) if (rl.sections[i].z - rl.sections[i - 1].z < 0.1) cuts.push(i - 1, i);
  cuts.push(n - 1);
  const u = [...new Set(cuts)].sort((a, b) => a - b);
  const out: [number, number][] = [];
  for (let i = 0; i + 1 < u.length; i++) if (u[i + 1] > u[i]) out.push([u[i], u[i + 1]]);
  return out;
}

/** Slopes of a cubic Hermite curve through (t, v): central differences, flat at extremes, limited against overshoot. */
function slopes(t: number[], v: number[]): number[] {
  const n = t.length;
  const h = t.slice(1).map((x, i) => x - t[i]);
  const d = h.map((hk, i) => (v[i + 1] - v[i]) / hk);
  const m = new Array<number>(n).fill(0);
  if (n === 2) return [d[0], d[0]];
  for (let k = 1; k < n - 1; k++) {
    if (d[k - 1] * d[k] <= 0) continue;
    const w1 = 2 * h[k] + h[k - 1], w2 = h[k] + 2 * h[k - 1];
    const harmonic = (w1 + w2) / (w1 / d[k - 1] + w2 / d[k]);
    // central difference where the data is smooth, the harmonic mean (never overshoots) where it jumps
    const central = (h[k] * d[k - 1] + h[k - 1] * d[k]) / (h[k] + h[k - 1]);
    const lim = 3 * Math.min(Math.abs(d[k - 1]), Math.abs(d[k]));
    m[k] = Math.abs(central) <= lim && Math.abs(d[k] - d[k - 1]) < 0.5 * Math.max(Math.abs(d[k]), Math.abs(d[k - 1])) ? central : harmonic;
  }
  const end = (h0: number, h1: number, d0: number, d1: number) => {
    let s = ((2 * h0 + h1) * d0 - h0 * d1) / (h0 + h1);
    if (Math.sign(s) !== Math.sign(d0)) s = 0;
    else if (Math.sign(d0) !== Math.sign(d1) && Math.abs(s) > 3 * Math.abs(d0)) s = 3 * d0;
    return s;
  };
  m[0] = end(h[0], h[1], d[0], d[1]);
  m[n - 1] = end(h[n - 2], h[n - 3], d[n - 2], d[n - 3]);
  return m;
}

/** A cubic B-spline (C0 knots, C1 curve) through the points p(t), as control points and knots. */
function hermite(t: number[], p: Vec3[]): { knots: number[]; poles: Vec3[] } {
  const n = t.length;
  const sl = [0, 1, 2].map((c) => slopes(t, p.map((q) => q[c])));
  const poles: Vec3[] = [p[0]];
  for (let k = 0; k + 1 < n; k++) {
    const h = (t[k + 1] - t[k]) / 3;
    poles.push([0, 1, 2].map((c) => p[k][c] + sl[c][k] * h) as Vec3, [0, 1, 2].map((c) => p[k + 1][c] - sl[c][k + 1] * h) as Vec3, p[k + 1]);
  }
  const knots = [t[0], t[0], t[0], t[0]];
  for (let k = 1; k < n - 1; k++) knots.push(t[k], t[k], t[k]);
  knots.push(t[n - 1], t[n - 1], t[n - 1], t[n - 1]);
  return { knots, poles };
}

export interface RadialSurfaces {
  surfaces: BSplineSurfaceDef[];
  caps: { frame: ReturnType<typeof radialFrame>; profile: Profile2D }[];
}

export function radialSurfaces(rl: RadialLoft): RadialSurfaces {
  const M = rl.angles.length;
  const x = rl.xDir;
  const axis = rl.axis;
  const y: Vec3 = [axis[1] * x[2] - axis[2] * x[1], axis[2] * x[0] - axis[0] * x[2], axis[0] * x[1] - axis[1] * x[0]];
  const at = (s: RadialLoft["sections"][number], i: number): Vec3 => {
    const a = rl.angles[i] + (s.phase ?? 0);
    const r = s.r[i];
    return [0, 1, 2].map((c) => rl.origin[c] + axis[c] * s.z + r * (Math.cos(a) * x[c] + Math.sin(a) * y[c])) as Vec3;
  };
  const surfaces: BSplineSurfaceDef[] = [];
  for (const [a, b] of radialGroups(rl)) {
    const secs = rl.sections.slice(a, b + 1);
    const t = secs.map((s) => s.z);
    const curves = Array.from({ length: M }, (_, i) => hermite(t, secs.map((s) => at(s, i))));
    for (let i = 0; i < M; i++) {
      const c0 = curves[i], c1 = curves[(i + 1) % M];
      const poles: Vec3[] = [];
      for (let k = 0; k < c0.poles.length; k++) poles.push(c0.poles[k], c1.poles[k]);
      surfaces.push({ degreeU: 3, degreeV: 1, knotsU: c0.knots, knotsV: [0, 0, 1, 1], nu: c0.poles.length, nv: 2, controlPoints: poles });
    }
  }
  const cap = (s: RadialLoft["sections"][number]) => ({
    frame: radialFrame(rl, s.z),
    profile: { loops: [radialPoints(s.r, rl.angles, s.phase ?? 0).map((p, i, all) => ({ type: "line" as const, a: p, b: all[(i + 1) % all.length] }))] },
  });
  return { surfaces, caps: [cap(rl.sections[0]), cap(rl.sections[rl.sections.length - 1])] };
}
