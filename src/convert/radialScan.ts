/** Radial sections of a scan round an axis, for the radial loft (see cad/radialLoft). */
import type { MeshData, Vec3 } from "../core/types";
import { add, dot, scale, sub } from "../core/vec";
import type { RadialLoft } from "../cad/radialLoft";
import { sectionMesh } from "../mesh/section";

export interface AxisFrame {
  O: Vec3;
  axis: Vec3;
  x0: Vec3;
  y0: Vec3;
}

/** Outer radius at each of the given angles (ascending, 0 to 2π) in the plane at height z; null if the scan has no section there. */
export function radiiAt(mesh: MeshData, f: AxisFrame, z: number, angles: number[], phase = 0): number[] | null {
  const M = angles.length;
  const c = add(f.O, scale(f.axis, z));
  const r = new Array<number>(M).fill(0);
  let any = false;
  const first = (v: number) => {
    let lo = 0, hi = M;
    while (lo < hi) {
      const m = (lo + hi) >> 1;
      if (angles[m] < v) lo = m + 1;
      else hi = m;
    }
    return lo;
  };
  const TWO = 2 * Math.PI;
  for (const pl of sectionMesh(mesh, { kind: "plane", origin: c, normal: f.axis })) {
    if (!pl.closed) continue;
    const cp = Math.cos(-phase), sp = Math.sin(-phase);
    const pts = pl.points.map((p) => {
      const u = dot(sub(p, c), f.x0), v = dot(sub(p, c), f.y0);
      return [u * cp - v * sp, u * sp + v * cp] as const;
    });
    pts.forEach((p, i) => {
      const q = pts[(i + 1) % pts.length];
      const a0 = Math.atan2(p[1], p[0]), a1 = Math.atan2(q[1], q[0]);
      let d = a1 - a0;
      if (d > Math.PI) d -= TWO;
      if (d < -Math.PI) d += TWO;
      if (Math.abs(d) > 2) return; // passes the axis
      const lo = Math.min(a0, a0 + d), hi = Math.max(a0, a0 + d);
      const ex = q[0] - p[0], ey = q[1] - p[1];
      // an angle th (0 to 2π) lies in the segment's range directly or one turn on
      for (const turn of [0, TWO]) {
        for (let k = first(lo + turn); k < M && angles[k] <= hi + turn; k++) {
          const ux = Math.cos(angles[k]), uy = Math.sin(angles[k]);
          const den = ux * ey - uy * ex;
          const t = Math.abs(den) < 1e-12 ? Math.max(Math.hypot(p[0], p[1]), Math.hypot(q[0], q[1])) : (p[0] * ey - p[1] * ex) / den;
          if (t > r[k]) r[k] = t;
          any = true;
        }
      }
    });
  }
  return any ? r : null;
}


/**
 * The angles the sections are taken at, and the lead of the flight they turn with. With the angles
 * turning with the flight, its flanks stay between the same angles in every section, so the loft
 * follows them along the helix. The angles are the corners of the outline in a few sections (an
 * outline simplified to 0.03 mm), joined to an even grid. The fitted pitch is a little off, so the
 * outline drifts against the angles: its shift from the first section is measured and fitted.
 */
function flankAngles(mesh: MeshData, f: AxisFrame, zMin: number, zMax: number, twist0: number): { angles: number[]; twist: number } {
  const BASE = 120, FINE = 1440, TWO = 2 * Math.PI;
  const fine = Array.from({ length: FINE }, (_, i) => (TWO * i) / FINE);
  const prof = (z: number, twist: number) => radiiAt(mesh, f, z, fine, twist * z);
  const zs = [0.15, 0.3, 0.45, 0.6, 0.75, 0.9].map((u) => zMin + (zMax - zMin) * u);
  let twist = twist0;
  const r0 = prof(zs[0], twist);
  if (r0) {
    // shift (in fine steps, parabolic) of each section's outline against the first one
    const pts: { z: number; s: number }[] = [];
    for (const z of zs.slice(1)) {
      const r = prof(z, twist);
      if (!r) continue;
      const cost = (s: number) => {
        let c = 0;
        for (let i = 0; i < FINE; i += 2) c += Math.abs(r[(i + s + FINE) % FINE] - r0[i]);
        return c;
      };
      let best = 0, bc = Infinity;
      const cs = new Map<number, number>();
      for (let s = -12; s <= 12; s++) {
        const c = cost(s);
        cs.set(s, c);
        if (c < bc) (bc = c), (best = s);
      }
      const l = cs.get(best - 1), rr = cs.get(best + 1);
      const sub = l !== undefined && rr !== undefined && l + rr - 2 * bc > 1e-9 ? (0.5 * (l - rr)) / (l + rr - 2 * bc) : 0;
      pts.push({ z, s: best + sub });
    }
    if (pts.length >= 3) {
      const all = [{ z: zs[0], s: 0 }, ...pts];
      const mz = all.reduce((x, t) => x + t.z, 0) / all.length, ms = all.reduce((x, t) => x + t.s, 0) / all.length;
      const slope = all.reduce((x, t) => x + (t.z - mz) * (t.s - ms), 0) / all.reduce((x, t) => x + (t.z - mz) ** 2, 0);
      // a section read s steps late has its outline s·2π/FINE behind: the angles must follow it
      twist += (slope * TWO) / FINE;
    }
  }
  // corners of the outline: Douglas-Peucker on each section's outline, kept as angles
  const corner = new Set<number>();
  const tol = 0.03;
  const simplify = (xy: [number, number][], lo: number, hi: number, keep: number[]) => {
    let worst = 0, at = -1;
    const [ax, ay] = xy[lo], [bx, by] = xy[hi % FINE];
    const len = Math.hypot(bx - ax, by - ay) || 1;
    for (let i = lo + 1; i < hi; i++) {
      const d = Math.abs((xy[i % FINE][0] - ax) * (by - ay) - (xy[i % FINE][1] - ay) * (bx - ax)) / len;
      if (d > worst) (worst = d), (at = i);
    }
    if (worst > tol && at > 0) {
      simplify(xy, lo, at, keep);
      keep.push(at % FINE);
      simplify(xy, at, hi, keep);
    }
  };
  for (const z of zs) {
    const r = prof(z, twist);
    if (!r) continue;
    const xy = r.map((v, i): [number, number] => [v * Math.cos(fine[i]), v * Math.sin(fine[i])]);
    const keep: number[] = [0];
    // split the closed outline at the farthest-apart pair of samples
    simplify(xy, 0, FINE / 2, keep);
    keep.push(FINE / 2);
    simplify(xy, FINE / 2, FINE, keep);
    for (const k of keep) corner.add(k);
  }
  const ks = [...corner].sort((a, b) => a - b);
  // a corner seen in several sections is one: merge those within 0.75 degrees; keep both sides of a jump
  const picked: number[] = [];
  for (const k of ks) if (!picked.length || k - picked[picked.length - 1] > 3) picked.push(k);
  const extra = picked.flatMap((k) => [(k - 1 + FINE) % FINE, k, (k + 1) % FINE]).map((k) => fine[k]);
  const base = Array.from({ length: BASE }, (_, i) => (TWO * i) / BASE);
  const angles = [...base, ...extra].sort((a, b) => a - b).filter((a, i, all) => i === 0 || a - all[i - 1] > 1e-3);
  // many corners make the loft very slow: an even grid is then what is left
  return { angles: angles.length > 260 ? base : angles, twist };
}

/**
 * Sections along the axis: even steps of at most dz, with a pair of close sections where the core
 * jumps (a shoulder), so the loft keeps the step instead of a ramp.
 */
export function radialLoftOf(mesh: MeshData, f: AxisFrame, zMin: number, zMax: number, dz: number, twist = 0): RadialLoft | null {
  const edge = Math.min(0.05, dz / 20);
  const n = Math.max(2, Math.ceil((zMax - zMin - 2 * edge) / dz));
  const zs = Array.from({ length: n + 1 }, (_, i) => zMin + edge + ((zMax - zMin - 2 * edge) * i) / n);
  const { angles, twist: lead } = flankAngles(mesh, f, zMin, zMax, twist);
  const at = new Map<number, number[] | null>();
  const get = (z: number) => {
    if (!at.has(z)) at.set(z, radiiAt(mesh, f, z, angles, lead * z));
    return at.get(z)!;
  };
  const low = (r: number[]) => Math.min(...r);
  const out: { z: number; r: number[] }[] = [];
  for (let i = 0; i < zs.length; i++) {
    const r = get(zs[i]);
    if (!r) continue;
    const prev = out[out.length - 1];
    if (prev && Math.abs(low(r) - low(prev.r)) > 1.2 * (zs[i] - prev.z)) {
      // a shoulder between prev.z and zs[i]: find it and put a section each side
      let a = prev.z, b = zs[i];
      const base = low(prev.r);
      for (let it = 0; it < 8; it++) {
        const m = (a + b) / 2, rm = get(m);
        if (rm && Math.abs(low(rm) - base) < Math.abs(low(r) - base) / 2) a = m;
        else b = m;
      }
      const e = Math.min(edge, (b - a) / 2, 0.02);
      const ra = get(a - e > prev.z ? a - e : a), rb = get(b + e < zs[i] ? b + e : b);
      if (ra) out.push({ z: a - e > prev.z ? a - e : a, r: ra });
      if (rb) out.push({ z: b + e < zs[i] ? b + e : b, r: rb });
    }
    out.push({ z: zs[i], r: r.map((v) => Math.max(v, 0.2)) });
  }
  if (out.length < 3) return null;
  return { origin: f.O, axis: f.axis, xDir: f.x0, twist: lead, angles, sections: out.map((s) => ({ z: s.z, r: s.r.map((v) => Math.max(v, 0.2)) })) };
}
