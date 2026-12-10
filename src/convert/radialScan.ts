/** Radial sections of a scan round an axis, for the radial loft (see cad/radialLoft). */
import type { MeshData, Vec3 } from "../core/types";
import { add, cross, dot, normalize, scale, sub } from "../core/vec";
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
 * The axis of a detected helix can be a fraction of a degree off (a millimetre over a metre), which
 * shows as an outer diameter that is off-centre. The centre of the outer circle is fitted in
 * a few sections (flight tops and plain cylinders lie on it) and a straight line through those
 * centres is the axis.
 */
export function refineAxis(mesh: MeshData, f: AxisFrame, zMin: number, zMax: number): AxisFrame {
  const FINE = 720, TWO = 2 * Math.PI;
  const fine = Array.from({ length: FINE }, (_, i) => (TWO * i) / FINE);
  const pts: { z: number; cx: number; cy: number }[] = [];
  const N = 48;
  for (let i = 0; i < N; i++) {
    const z = zMin + ((zMax - zMin) * (i + 0.5)) / N;
    const r = radiiAt(mesh, f, z, fine, 0);
    if (!r) continue;
    const top = Math.max(...r);
    const xy: [number, number][] = [];
    const used: number[] = [];
    r.forEach((v, j) => {
      if (v >= top - 0.6) (xy.push([v * Math.cos(fine[j]), v * Math.sin(fine[j])]), used.push(j));
    });
    // spread of the points round the circle: no gap bigger than 200 degrees
    const gaps = used.map((j, q) => (((used[(q + 1) % used.length] - j) % FINE) + FINE) % FINE || FINE);
    if (xy.length < 12 || Math.max(...gaps) > (200 / 360) * FINE) continue;
    // Kasa fit: x² + y² = 2ax + 2by + c
    let sxx = 0, sxy = 0, syy = 0, sx = 0, sy = 0, sb = 0, sbx = 0, sby = 0;
    const n = xy.length;
    for (const [x, y] of xy) {
      const b = x * x + y * y;
      sxx += x * x, sxy += x * y, syy += y * y, sx += x, sy += y, sb += b, sbx += b * x, sby += b * y;
    }
    // normal equations for (a, b, c)
    const A = [[sxx, sxy, sx], [sxy, syy, sy], [sx, sy, n]];
    const B = [sbx / 2, sby / 2, sb / 2];
    const det = (m: number[][]) => m[0][0] * (m[1][1] * m[2][2] - m[1][2] * m[2][1]) - m[0][1] * (m[1][0] * m[2][2] - m[1][2] * m[2][0]) + m[0][2] * (m[1][0] * m[2][1] - m[1][1] * m[2][0]);
    const D = det(A);
    if (Math.abs(D) < 1e-9) continue;
    const col = (k: number) => A.map((row, i) => row.map((v, j) => (j === k ? B[i] : v)));
    pts.push({ z, cx: det(col(0)) / D, cy: det(col(1)) / D });
  }
  if (pts.length < 6) return f;
  // straight line through the centres, dropping the ones far off it
  const fit = (use: typeof pts) => {
    const n = use.length, mz = use.reduce((a, p) => a + p.z, 0) / n;
    const line = (key: "cx" | "cy") => {
      const m = use.reduce((a, p) => a + p[key], 0) / n;
      const slope = use.reduce((a, p) => a + (p.z - mz) * (p[key] - m), 0) / use.reduce((a, p) => a + (p.z - mz) ** 2, 0);
      return { slope, at: (z: number) => m + slope * (z - mz) };
    };
    return { x: line("cx"), y: line("cy") };
  };
  let use = pts;
  for (let it = 0; it < 3; it++) {
    const l = fit(use);
    const kept = pts.filter((p) => Math.hypot(p.cx - l.x.at(p.z), p.cy - l.y.at(p.z)) < 0.15);
    if (kept.length < 6) break;
    use = kept;
  }
  const l = fit(use);
  const move = (a: Vec3, b: Vec3, k: number): Vec3 => [a[0] + b[0] * k, a[1] + b[1] * k, a[2] + b[2] * k];
  const toWorld = (cx: number, cy: number): Vec3 => [f.x0[0] * cx + f.y0[0] * cy, f.x0[1] * cx + f.y0[1] * cy, f.x0[2] * cx + f.y0[2] * cy];
  const O2 = move(f.O, toWorld(l.x.at(0), l.y.at(0)), 1);
  const dir = toWorld(l.x.slope, l.y.slope);
  const axis2 = normalize(move(f.axis, dir, 1));
  const xd = normalize(sub(f.x0, scale(axis2, dot(f.x0, axis2))));
  return { O: O2, axis: axis2, x0: xd, y0: cross(axis2, xd) };
}

/**
 * The even grid of angles plus the corners of the outline (the edges of the flights), found in a few
 * sections with their angles turned to follow the flight. A corner gets a pair of angles close
 * to it on each side, so the edge of a flight stays sharp and not a slope across a whole step.
 */
function withCorners(mesh: MeshData, f: AxisFrame, zs: number[], phase: number[], base: number[]): number[] {
  const FINE = 1440, TWO = 2 * Math.PI, tol = 0.3;
  const fine = Array.from({ length: FINE }, (_, i) => (TWO * i) / FINE);
  const found: number[] = [];
  const simplify = (xy: [number, number][], lo: number, hi: number, keep: number[]) => {
    let worst = 0, at = -1;
    const [ax, ay] = xy[lo % FINE], [bx, by] = xy[hi % FINE];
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
  const picks = Array.from({ length: 8 }, (_, i) => Math.floor(((i + 0.5) * zs.length) / 8));
  for (const idx of picks) {
    const r = radiiAt(mesh, f, zs[idx], fine, phase[idx]);
    if (!r) continue;
    const xy = r.map((v, i): [number, number] => [v * Math.cos(fine[i]), v * Math.sin(fine[i])]);
    const keep: number[] = [0, FINE / 2];
    simplify(xy, 0, FINE / 2, keep);
    simplify(xy, FINE / 2, FINE, keep);
    found.push(...keep);
  }
  found.sort((a, b) => a - b);
  const merged: number[] = [];
  for (const k of found) if (!merged.length || k - merged[merged.length - 1] > 1) merged.push(k);
  const extra = merged.flatMap((k) => [fine[(k - 1 + FINE) % FINE], fine[k], fine[(k + 1) % FINE]]);
  const all = [...base, ...extra].sort((a, b) => a - b).filter((a, i, arr) => i === 0 || a - arr[i - 1] > 2e-3);
  return all.length > 360 ? base : all;
}

/**
 * The outer diameter of a screw must be exact. Along the flight tops (and the core) the scan has
 * noise of a tenth of a millimetre, which would show as a rough surface: the radii on a plateau
 * are set to their median, itself smoothed over the neighbouring sections.
 */
function snapPlateaus(sections: { z: number; r: number[] }[]): void {
  const median = (a: number[]) => [...a].sort((x, y) => x - y)[Math.floor((a.length - 1) / 2)];
  const band = 0.15;
  for (const side of ["tip", "core"] as const) {
    const level: (number | null)[] = sections.map((s) => {
      const ref = side === "tip" ? Math.max(...s.r) : Math.min(...s.r);
      const lo = Math.min(...s.r), hi = Math.max(...s.r);
      // a plateau needs the other level to be well away, or it is the whole outline
      if (hi - lo < 1.5 && side === "core") return null;
      const near = s.r.filter((v) => Math.abs(v - ref) <= band);
      return near.length >= 3 ? median(near) : null;
    });
    // zones of one diameter along z: sections whose level stays within 0.3 mm of the zone so far
    const zone = new Array<number>(sections.length).fill(-1);
    const members: number[][] = [];
    level.forEach((v, i) => {
      if (v === null) return;
      const last = members[members.length - 1];
      if (last && zone[i - 1] >= 0 && Math.abs(median(last.map((j) => level[j] as number)) - v) < 0.3 && sections[i].z - sections[i - 1].z < 12) (last.push(i), (zone[i] = members.length - 1));
      else (members.push([i]), (zone[i] = members.length - 1));
    });
    // the diameter of each zone, to 0.5 mm if it is within 0.12 of that, else to 0.1 mm
    const nominal = members.map((m) => {
      const d = 2 * median(m.map((j) => level[j] as number));
      const half = Math.round(d * 2) / 2;
      return (Math.abs(d - half) <= 0.12 ? half : Math.round(d * 10) / 10) / 2;
    });
    sections.forEach((s, i) => {
      if (zone[i] < 0 || members[zone[i]].length < 3) return;
      const t = nominal[zone[i]];
      const ref = side === "tip" ? Math.max(...s.r) : Math.min(...s.r);
      s.r = s.r.map((v) => (Math.abs(v - ref) <= band ? t : v));
    });
  }
}

/**
 * Sections along the axis: even steps of at most dz, with a pair of close sections where the core
 * jumps (a shoulder), so the loft keeps the step instead of a ramp. The angles of each section are
 * turned to follow the flight (found from how the outline of one section turns into the next, so
 * a pitch that changes along the screw is followed too): then a point of the loft stays on the
 * flank of the flight from section to section and the loft has no wiggles to smooth out.
 */
export function radialLoftOf(mesh: MeshData, frame0: AxisFrame, zMin: number, zMax: number, dz: number, M = 200): RadialLoft | null {
  const f = refineAxis(mesh, frame0, zMin, zMax);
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
  // turn of the outline from section a to section b, in fine steps (parabolic), searched within +-win of centre
  const shiftOf = (a: number[], b: number[], centre: number, win: number): number => {
    const cost = (s: number) => {
      let c = 0;
      for (let i = 0; i < FINE; i += 2) c += Math.abs(b[(((i + s) % FINE) + FINE) % FINE] - a[i]);
      return c;
    };
    let best = Math.round(centre), bc = Infinity;
    const cs = new Map<number, number>();
    for (let s = Math.round(centre) - win; s <= Math.round(centre) + win; s++) {
      const c = cost(s);
      cs.set(s, c);
      if (c < bc) (bc = c), (best = s);
    }
    const l = cs.get(best - 1), r = cs.get(best + 1);
    const sub = l !== undefined && r !== undefined && l + r - 2 * bc > 1e-9 ? (0.5 * (l - r)) / (l + r - 2 * bc) : 0;
    return best + sub;
  };
  const low = (r: number[]) => Math.min(...r);
  const high = (r: number[]) => Math.max(...r);
  const list: { z: number; r: number[] }[] = [];
  for (let i = 0; i < zs.length; i++) {
    const r = prof(zs[i]);
    if (!r) continue;
    const prev = list[list.length - 1];
    // a shoulder (the core steps) or the start or end of a flight (the outer radius jumps)
    const jump = (g: (r: number[]) => number) => prev && Math.abs(g(r) - g(prev.r)) > 1.2 * (zs[i] - prev.z) && Math.abs(g(r) - g(prev.r)) > 1;
    const metric = prev ? (jump(low) ? low : jump(high) ? high : null) : null;
    if (prev && metric) {
      // between prev.z and zs[i]: find it and put a section each side
      let a = prev.z, b = zs[i];
      const base = metric(prev.r);
      for (let it = 0; it < 8; it++) {
        const m = (a + b) / 2, rm = prof(m);
        if (rm && Math.abs(metric(rm) - base) < Math.abs(metric(r) - base) / 2) a = m;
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
  // The angles follow the flight, whose turn from section to section is found from the outlines. Where
  // there is no flight to see (a gap in the flight, or the plain shaft) the turn goes on at the last rate;
  // after such a gap the outline is compared with the last one that showed a flight.
  const phase: number[] = [0];
  const relief = (r: number[]) => Math.max(...r) - Math.min(...r);
  let lastRel = -1, rate = 0; // rate: fine steps per mm
  for (let i = 1; i < list.length; i++) {
    const shows = relief(list[i].r) > 3;
    if (lastRel < 0) {
      phase.push(0);
      if (shows) lastRel = i;
      continue;
    }
    const dzi = list[i].z - list[lastRel].z;
    if (list[i].z - list[i - 1].z <= 0.5 * dz && i - 1 === lastRel) {
      // the second section of a step: no turn between them
      phase.push(phase[i - 1]);
      continue;
    }
    if (shows) {
      const centre = rate * dzi, win = rate === 0 ? FINE / 4 : Math.max(8, Math.min(FINE / 4, Math.round(0.35 * Math.abs(centre)) + 8));
      const sh = shiftOf(list[lastRel].r, list[i].r, centre, win);
      phase.push(phase[lastRel] + (sh * TWO) / FINE);
      if (dzi > 0.5 * dz && dzi < 40) rate = sh / dzi;
      lastRel = i;
    } else phase.push(phase[lastRel] + (rate * dzi * TWO) / FINE);
  }
  const gridAngles = withCorners(mesh, f, list.map((l) => l.z), phase, angles);
  const sampled = list.map((s, i) => radiiAt(mesh, f, s.z, gridAngles, phase[i]) ?? new Array<number>(gridAngles.length).fill(s.r[0]));
  const sections = list.map((s, i) => ({ z: s.z, r: sampled[i].map((v) => Math.max(v, 0.2)), phase: phase[i] }));
  snapPlateaus(sections);
  return { origin: f.O, axis: f.axis, xDir: f.x0, angles: gridAngles, sections };
}
