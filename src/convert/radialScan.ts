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
 * Sections along the axis: even steps of at most dz, with a pair of close sections where the core
 * jumps (a shoulder), so the loft keeps the step instead of a ramp. The angles of each section are
 * turned to follow the flight (found from how the outline of one section turns into the next, so
 * a pitch that changes along the screw is followed too): then a point of the loft stays on the
 * flank of the flight from section to section and the loft has no wiggles to smooth out.
 */
export function radialLoftOf(mesh: MeshData, f: AxisFrame, zMin: number, zMax: number, dz: number, M = 300): RadialLoft | null {
  const TWO = 2 * Math.PI, FINE = 720;
  const edge = Math.min(0.05, dz / 20);
  const n = Math.max(2, Math.ceil((zMax - zMin - 2 * edge) / dz));
  const zs = Array.from({ length: n + 1 }, (_, i) => zMin + edge + ((zMax - zMin - 2 * edge) * i) / n);
  const fine = Array.from({ length: FINE }, (_, i) => (TWO * i) / FINE);
  const angles = Array.from({ length: M }, (_, i) => (TWO * i) / M);
  const outline = new Map<number, number[] | null>();
  const prof = (z: number) => {
    if (!outline.has(z)) outline.set(z, radiiAt(mesh, f, z, fine, 0));
    return outline.get(z)!;
  };
  // turn of the outline from section a to section b, in fine steps (parabolic), within a quarter turn
  const shiftOf = (a: number[], b: number[]): number => {
    const cost = (s: number) => {
      let c = 0;
      for (let i = 0; i < FINE; i += 2) c += Math.abs(b[(((i + s) % FINE) + FINE) % FINE] - a[i]);
      return c;
    };
    let best = 0, bc = Infinity;
    const cs = new Map<number, number>();
    for (let s = -FINE / 4; s <= FINE / 4; s++) {
      const c = cost(s);
      cs.set(s, c);
      if (c < bc) (bc = c), (best = s);
    }
    const l = cs.get(best - 1), r = cs.get(best + 1);
    const sub = l !== undefined && r !== undefined && l + r - 2 * bc > 1e-9 ? (0.5 * (l - r)) / (l + r - 2 * bc) : 0;
    return best + sub;
  };
  const low = (r: number[]) => Math.min(...r);
  const list: { z: number; r: number[] }[] = [];
  for (let i = 0; i < zs.length; i++) {
    const r = prof(zs[i]);
    if (!r) continue;
    const prev = list[list.length - 1];
    if (prev && Math.abs(low(r) - low(prev.r)) > 1.2 * (zs[i] - prev.z)) {
      // a shoulder between prev.z and zs[i]: find it and put a section each side
      let a = prev.z, b = zs[i];
      const base = low(prev.r);
      for (let it = 0; it < 8; it++) {
        const m = (a + b) / 2, rm = prof(m);
        if (rm && Math.abs(low(rm) - base) < Math.abs(low(r) - base) / 2) a = m;
        else b = m;
      }
      const e = Math.min(edge, (b - a) / 2, 0.02);
      const za = a - e > prev.z ? a - e : a, zb = b + e < zs[i] ? b + e : b;
      const ra = prof(za), rb = prof(zb);
      if (ra) list.push({ z: za, r: ra });
      if (rb) list.push({ z: zb, r: rb });
    }
    list.push({ z: zs[i], r });
  }
  if (list.length < 3) return null;
  // phase of each section: the turns between neighbours added up
  const phase: number[] = [0];
  for (let i = 1; i < list.length; i++) phase.push(phase[i - 1] + ((shiftOf(list[i - 1].r, list[i].r) * TWO) / FINE) * (list[i].z - list[i - 1].z > 0.5 * dz ? 1 : 0));
  const sections = list.map((s, i) => {
    const r = radiiAt(mesh, f, s.z, angles, phase[i]);
    return { z: s.z, r: (r ?? s.r.slice(0, M)).map((v) => Math.max(v, 0.2)), phase: phase[i] };
  });
  return { origin: f.O, axis: f.axis, xDir: f.x0, angles, sections };
}
