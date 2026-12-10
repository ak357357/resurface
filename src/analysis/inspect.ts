/**
 * Diameter inspection of a scanned turned part (shaft, screw, journals): the axis is found, the part
 * is cut across at every millimetre or so, and a circle is fitted to the outline of each cut.
 * The diameter of a zone is the median over its cuts, so noise on single points and a single
 * bad cut do not count; the spread over the cuts is reported with it. A fitted circle uses all the
 * points of an outline, not the largest radius, which is biased by every noisy point.
 */
import type { MeshData, Vec3 } from "../core/types";
import { refineAxis, type AxisFrame } from "../convert/radialScan";
import { add, cross, dot, normalize, scale, sub } from "../core/vec";
import { sectionMeshParallel } from "../mesh/section";

export interface InspectZone {
  id: number;
  /** "od": the outer diameter of a plain zone or the tops of a flight; "root": the core of a flighted zone */
  kind: "od" | "root";
  flighted: boolean;
  /** mm along the axis from the start of the part */
  z0: number;
  z1: number;
  diameter: number;
  /** 5th and 95th percentile of the diameter over the cuts (the range of a flight whose tops vary) */
  dLow: number;
  dHigh: number;
  /** standard deviation of the diameter over the cuts of the zone */
  sigma: number;
  /** peak to valley of the radius round the fitted circle (median over the cuts) */
  roundness: number | null;
  /** largest distance of the circle centres from the line through them (plain zones) */
  straightness: number | null;
  /** largest distance of the circle centres from the axis of the whole part (plain zones) */
  runout: number | null;
  cuts: number;
}

export interface InspectResult {
  frame: AxisFrame;
  /** position of the first end along the axis, from the frame origin */
  zMin: number;
  length: number;
  zones: InspectZone[];
  /** the outer radius along the axis, for a drawing */
  silhouette: { z: number; r: number }[];
  /** the side view of the scan: highest and lowest point across the axis at each position, for a drawing */
  outline: { z: number; top: number; bot: number }[];
  /** how the numbers were found, for the report */
  notes: string[];
}

interface Cut {
  z: number;
  rmax: number;
  rmin: number;
  flighted: boolean;
  /** diameter of the tops (or of the whole outline when plain) */
  d: number;
  /** diameter of the root, flighted cuts only */
  droot: number | null;
  round: number;
  /** centre of the circle fitted free (plain cuts with a full outline only) */
  centre: [number, number] | null;
}

export function principalAxis(mesh: MeshData): Vec3 {
  const P = mesh.positions;
  const n = P.length / 3;
  const stride = Math.max(1, Math.floor(n / 50000));
  let mx = 0, my = 0, mz = 0, k = 0;
  for (let i = 0; i < n; i += stride) (mx += P[3 * i]), (my += P[3 * i + 1]), (mz += P[3 * i + 2]), k++;
  mx /= k, my /= k, mz /= k;
  const C = [0, 0, 0, 0, 0, 0]; // xx xy xz yy yz zz
  for (let i = 0; i < n; i += stride) {
    const x = P[3 * i] - mx, y = P[3 * i + 1] - my, z = P[3 * i + 2] - mz;
    C[0] += x * x, C[1] += x * y, C[2] += x * z, C[3] += y * y, C[4] += y * z, C[5] += z * z;
  }
  let v: Vec3 = [1, 0.37, 0.21];
  for (let it = 0; it < 60; it++) {
    const w: Vec3 = [C[0] * v[0] + C[1] * v[1] + C[2] * v[2], C[1] * v[0] + C[3] * v[1] + C[4] * v[2], C[2] * v[0] + C[4] * v[1] + C[5] * v[2]];
    v = normalize(w);
  }
  return v;
}

const median = (a: number[]) => {
  const s = [...a].sort((x, y) => x - y);
  return s.length ? s[Math.floor((s.length - 1) / 2)] : NaN;
};
const std = (a: number[]) => {
  const m = a.reduce((x, y) => x + y, 0) / a.length;
  return Math.sqrt(a.reduce((x, y) => x + (y - m) ** 2, 0) / a.length);
};

/** Circle through points: algebraic fit, then a few steps on the true distances. */
export function fitCircle(pts: [number, number][]): { cx: number; cy: number; r: number } | null {
  const n = pts.length;
  if (n < 6) return null;
  let mx = 0, my = 0;
  for (const [x, y] of pts) (mx += x), (my += y);
  mx /= n, my /= n;
  let suu = 0, suv = 0, svv = 0, suuu = 0, svvv = 0, suvv = 0, svuu = 0;
  for (const [x, y] of pts) {
    const u = x - mx, v = y - my;
    suu += u * u, suv += u * v, svv += v * v, suuu += u * u * u, svvv += v * v * v, suvv += u * v * v, svuu += v * u * u;
  }
  const det = suu * svv - suv * suv;
  if (Math.abs(det) < 1e-12) return null;
  const a = (0.5 * (suuu + suvv) * svv - 0.5 * (svvv + svuu) * suv) / det;
  const b = (0.5 * (svvv + svuu) * suu - 0.5 * (suuu + suvv) * suv) / det;
  let cx = mx + a, cy = my + b;
  let r = 0;
  // fixed point: r is the mean distance, and the centre is the mean point less r times the mean direction
  for (let it = 0; it < 20; it++) {
    let sr = 0, ux = 0, uy = 0;
    for (const [x, y] of pts) {
      const d = Math.hypot(x - cx, y - cy) || 1e-12;
      sr += d, ux += (x - cx) / d, uy += (y - cy) / d;
    }
    r = sr / n;
    const nx = mx - (r * ux) / n, ny = my - (r * uy) / n;
    const moved = Math.hypot(nx - cx, ny - cy);
    cx = nx, cy = ny;
    if (moved < 1e-9) break;
  }
  r = pts.reduce((s, [x, y]) => s + Math.hypot(x - cx, y - cy), 0) / n;
  return { cx, cy, r };
}

/** Measure one cut: the closed loops of the section in local (u, v) coordinates about the axis. */
function measureCut(loops: [number, number][][], z: number): Cut | null {
  // the outer loop: the one reaching farthest from the axis (others are bores)
  let best: [number, number][] | null = null, bestR = 0;
  for (const l of loops) {
    const r = Math.max(...l.map(([x, y]) => Math.hypot(x, y)));
    if (r > bestR) (bestR = r), (best = l);
  }
  if (!best || best.length < 12) return null;
  const pts = best;
  // arc-length weights: points on a polyline are not evenly spaced
  const w = pts.map((p, i) => {
    const a = pts[(i + pts.length - 1) % pts.length], b = pts[(i + 1) % pts.length];
    return 0.5 * (Math.hypot(p[0] - a[0], p[1] - a[1]) + Math.hypot(p[0] - b[0], p[1] - b[1]));
  });
  const r = pts.map(([x, y]) => Math.hypot(x, y));
  const rmax = Math.max(...r), rmin = Math.min(...r);
  const flighted = rmax - rmin > 1.0;
  const wmedian = (sel: number[]) => {
    const s = sel.map((i) => [r[i], w[i]] as const).sort((p, q) => p[0] - q[0]);
    const tot = s.reduce((a, [, ww]) => a + ww, 0);
    let acc = 0;
    for (const [v, ww] of s) if ((acc += ww) >= tot / 2) return v;
    return s[s.length - 1][0];
  };
  if (!flighted) {
    const f = fitCircle(pts);
    if (!f) return null;
    const res = pts.map(([x, y]) => Math.hypot(x - f.cx, y - f.cy) - f.r);
    return { z, rmax, rmin, flighted: false, d: 2 * f.r, droot: null, round: Math.max(...res) - Math.min(...res), centre: [f.cx, f.cy] };
  }
  // the crest of the flight is a flat land at one radius, so many points pile up there: the radius where the
  // arc length is densest within 0.4 mm of the highest point (flanks spread thin, noise on the highest point is
  // not followed). The points around that peak give the radius.
  const tip = r.map((v, i) => (v >= rmax - 0.4 ? i : -1)).filter((i) => i >= 0);
  const BIN = 0.025, nb = Math.ceil(0.4 / BIN) + 1;
  const hist = new Float64Array(nb);
  for (const i of tip) hist[Math.min(nb - 1, Math.floor((rmax - r[i]) / BIN))] += w[i];
  let pk = 0, pv = -1;
  for (let b = 0; b < nb; b++) {
    const v = (hist[b - 1] ?? 0) + hist[b] + (hist[b + 1] ?? 0);
    if (v > pv) (pv = v), (pk = b);
  }
  const pr = rmax - (pk + 0.5) * BIN;
  const near = tip.filter((i) => Math.abs(r[i] - pr) <= 0.05);
  if (near.length < 3) return null;
  const root = r.map((v, i) => (v <= rmin + 0.3 ? i : -1)).filter((i) => i >= 0);
  if (tip.length < 4 || root.length < 4) return null;
  const rt = tip.map((i) => r[i]).sort((a, b) => a - b);
  const round = rt[Math.floor(0.98 * (rt.length - 1))] - rt[Math.floor(0.02 * (rt.length - 1))];
  return { z, rmax, rmin, flighted: true, d: 2 * wmedian(near), droot: 2 * wmedian(root), round, centre: null };
}

export function inspectDiameters(mesh: MeshData, opts: { step?: number; axis?: AxisFrame } = {}): InspectResult | null {
  const P = mesh.positions;
  const n = P.length / 3;
  let f: AxisFrame;
  if (opts.axis) f = opts.axis;
  else {
    const axis = principalAxis(mesh);
    let mx = 0, my = 0, mz = 0;
    for (let i = 0; i < n; i++) (mx += P[3 * i]), (my += P[3 * i + 1]), (mz += P[3 * i + 2]);
    const O: Vec3 = [mx / n, my / n, mz / n];
    const x0 = normalize(cross(Math.abs(axis[2]) < 0.9 ? [0, 0, 1] : [1, 0, 0], axis));
    f = { O, axis, x0, y0: cross(axis, x0) };
  }
  // extent along the axis
  let zMin = Infinity, zMax = -Infinity;
  for (let i = 0; i < n; i++) {
    const z = (P[3 * i] - f.O[0]) * f.axis[0] + (P[3 * i + 1] - f.O[1]) * f.axis[1] + (P[3 * i + 2] - f.O[2]) * f.axis[2];
    if (z < zMin) zMin = z;
    if (z > zMax) zMax = z;
  }
  if (!(zMax - zMin > 1)) return null;
  f = refineAxis(mesh, f, zMin + 0.02 * (zMax - zMin), zMax - 0.02 * (zMax - zMin));
  // the refined axis keeps its origin: measure z again from the first cut
  const length = zMax - zMin;
  const step = opts.step ?? Math.max(0.5, Math.min(2, length / 500));
  const count = Math.floor((length - 0.4) / step);
  const offsets = Array.from({ length: count + 1 }, (_, i) => zMin + 0.2 + i * step);
  const loopsAt = (zs: number[]): [number, number][][][] => {
    const base = add(f.O, scale(f.axis, 0));
    const secs = sectionMeshParallel(mesh, base, f.axis, zs);
    return secs.map((polys, k) =>
      polys
        .filter((p) => p.closed)
        .map((p) => {
          const c = add(f.O, scale(f.axis, zs[k]));
          return p.points.map((q): [number, number] => [dot(sub(q, c), f.x0), dot(sub(q, c), f.y0)]);
        }),
    );
  };
  const all = loopsAt(offsets);
  const cuts: Cut[] = [];
  all.forEach((loops, i) => {
    const c = measureCut(loops, offsets[i]);
    if (c) cuts.push(c);
  });
  if (cuts.length < 3) return null;

  // zones: runs of cuts of one kind whose diameter stays within 0.25 mm of the run
  interface Run { kind: "od" | "root"; flighted: boolean; idx: number[] }
  const runs: Run[] = [];
  const build = (kind: "od" | "root") => {
    let cur: Run | null = null;
    cuts.forEach((c, i) => {
      const d = kind === "od" ? c.d : c.droot;
      if (d === null) {
        cur = null;
        return;
      }
      const flighted = c.flighted;
      if (cur && cur.flighted === flighted && Math.abs(median(cur.idx.map((j) => (kind === "od" ? cuts[j].d : (cuts[j].droot as number)))) - d) < (flighted ? (kind === "od" ? 0.8 : 1.2) : 0.25) && cuts[i].z - cuts[cur.idx[cur.idx.length - 1]].z < 3 * step + 0.5) cur.idx.push(i);
      else runs.push((cur = { kind, flighted, idx: [i] }));
    });
  };
  build("od");
  build("root");
  // flighted runs of one kind that are split by a short gap in the flight or a run-out ramp are one zone
  const dOf = (r: Run) => median(r.idx.map((j) => (r.kind === "od" ? cuts[j].d : (cuts[j].droot as number))));
  for (const kind of ["od", "root"] as const) {
    const fl = runs.filter((r) => r.kind === kind && r.flighted && r.idx.length > 0).sort((a, b) => cuts[a.idx[0]].z - cuts[b.idx[0]].z);
    const tol = kind === "od" ? 0.8 : 1.2;
    const groups: Run[] = [];
    for (const r of fl) {
      const g = groups.find((q) => Math.abs(dOf(q) - dOf(r)) < tol && cuts[r.idx[0]].z - cuts[q.idx[q.idx.length - 1]].z < 40);
      if (g) {
        g.idx = [...g.idx, ...r.idx].sort((x, y) => x - y);
        r.idx = [];
      } else groups.push(r);
    }
  }
  // the flight is not one diameter: its outer diameter is reported every WIN mm along the screw
  const WIN = 40;
  for (const r of [...runs]) {
    if (r.kind !== "od" || !r.flighted || r.idx.length < 8) continue;
    const z0 = cuts[r.idx[0]].z;
    const parts = new Map<number, number[]>();
    for (const i of r.idx) {
      const k = Math.floor((cuts[i].z - z0) / WIN);
      parts.set(k, [...(parts.get(k) ?? []), i]);
    }
    const ks = [...parts.keys()].sort((a, b) => a - b);
    const last = ks[ks.length - 1];
    // a short tail joins the window before it
    if (ks.length > 1 && cuts[parts.get(last)![parts.get(last)!.length - 1]].z - cuts[parts.get(last)![0]].z < WIN / 2) {
      parts.set(last - 1, [...(parts.get(last - 1) ?? []), ...parts.get(last)!]);
      parts.delete(last);
    }
    r.idx = [];
    for (const idx of parts.values()) runs.push({ kind: "od", flighted: true, idx });
  }
  // a run needs at least 3 mm of length and 4 cuts to be a zone, not the edge of one
  const good = runs.filter((r) => r.idx.length >= 4 && cuts[r.idx[r.idx.length - 1]].z - cuts[r.idx[0]].z >= 3);
  good.sort((a, b) => cuts[a.idx[0]].z - cuts[b.idx[0]].z || (a.kind === "od" ? -1 : 1));
  const zones: InspectZone[] = good.map((r, k) => {
    const cs = r.idx.map((i) => cuts[i]);
    // the first and last millimetre of a zone are its edges (chamfers, fillets, run-outs): left out
    const inner = cs.filter((c) => c.z - cs[0].z >= 1 && cs[cs.length - 1].z - c.z >= 1);
    const use = inner.length >= 3 ? inner : cs;
    const ds = use.map((c) => (r.kind === "od" ? c.d : (c.droot as number)));
    const centres = use.filter((c) => c.centre).map((c) => ({ z: c.z, u: c.centre![0], v: c.centre![1] }));
    let straight: number | null = null, run: number | null = null;
    if (!r.flighted && centres.length >= 5) {
      const mz = centres.reduce((a, c) => a + c.z, 0) / centres.length;
      const line = (key: "u" | "v") => {
        const m = centres.reduce((a, c) => a + c[key], 0) / centres.length;
        const sl = centres.reduce((a, c) => a + (c.z - mz) * (c[key] - m), 0) / centres.reduce((a, c) => a + (c.z - mz) ** 2, 0);
        return (z: number) => m + sl * (z - mz);
      };
      const lu = line("u"), lv = line("v");
      straight = Math.max(...centres.map((c) => Math.hypot(c.u - lu(c.z), c.v - lv(c.z)))) * 2;
      run = Math.max(...centres.map((c) => Math.hypot(c.u, c.v))) * 2;
    }
    return {
      id: k + 1,
      kind: r.kind,
      flighted: r.flighted,
      z0: cs[0].z - zMin,
      z1: cs[cs.length - 1].z - zMin,
      // a flight top measured on a cut that meets a flank or run-out reads small: the upper half is the plateau
      diameter: r.flighted && r.kind === "od" ? median([...ds].sort((a, b) => a - b).slice(Math.floor(ds.length / 2))) : median(ds),
      dLow: [...ds].sort((a, b) => a - b)[Math.floor(0.05 * (ds.length - 1))],
      dHigh: [...ds].sort((a, b) => a - b)[Math.floor(0.95 * (ds.length - 1))],
      sigma: ds.length > 1 ? std(ds) : 0,
      roundness: median(use.map((c) => c.round)),
      straightness: straight,
      runout: run,
      cuts: use.length,
    };
  });
  // the edges of the zones: between the last cut of a zone and the first one after it, the position
  // where the diameter changes is looked for on a fine set of cuts
  const refineEdge = (za: number, zb: number, dA: number, flightedA: boolean, kind: "od" | "root"): number => {
    const zs = Array.from({ length: 21 }, (_, i) => za + ((zb - za) * i) / 20);
    const ls = loopsAt(zs);
    let last = za;
    for (let i = 0; i < zs.length; i++) {
      const c = measureCut(ls[i], zs[i]);
      const d = c ? (kind === "od" ? c.d : c.droot) : null;
      if (c && d !== null && c.flighted === flightedA && Math.abs(d - dA) < 0.25) last = zs[i];
      else break;
    }
    return last;
  };
  for (const z of zones) {
    const r = good[z.id - 1];
    const a = cuts[r.idx[0]], b = cuts[r.idx[r.idx.length - 1]];
    const ia = cuts.indexOf(a), ib = cuts.indexOf(b);
    if (ia > 0) z.z0 = refineEdge(cuts[ia].z, cuts[ia - 1].z, z.diameter, r.flighted, r.kind) - zMin;
    if (ib + 1 < cuts.length) z.z1 = refineEdge(cuts[ib].z, cuts[ib + 1].z, z.diameter, r.flighted, r.kind) - zMin;
  }
  const silhouette = cuts.map((c) => ({ z: c.z - zMin, r: c.rmax }));
  return {
    frame: f,
    zMin,
    length,
    zones,
    silhouette,
    outline: sideOutline(mesh, f, zMin, zMax),
    notes: [
      `Cut across the axis every ${step.toFixed(2)} mm (${cuts.length} cuts); a circle is fitted to the outline of each cut.`,
      "Diameter: median over the cuts of a zone, the first and last millimetre of a zone left out; spread: standard deviation over those cuts.",
      "Flight tops and roots are read from the points near the largest and the smallest radius of a cut.",
      "These figures are as good as the scan: the scanner's own accuracy and any scale error are not included.",
    ],
  };
}

/** Side view of the scan in the plane of the axis and x0, in 0.5 mm steps. */
function sideOutline(mesh: MeshData, f: AxisFrame, zMin: number, zMax: number): { z: number; top: number; bot: number }[] {
  const bin = 0.5, n = Math.max(1, Math.ceil((zMax - zMin) / bin));
  const top = new Float64Array(n).fill(-Infinity), bot = new Float64Array(n).fill(Infinity);
  const P = mesh.positions;
  for (let i = 0; i < P.length; i += 3) {
    const x = P[i] - f.O[0], y = P[i + 1] - f.O[1], w = P[i + 2] - f.O[2];
    const z = x * f.axis[0] + y * f.axis[1] + w * f.axis[2] - zMin;
    const b = Math.min(n - 1, Math.max(0, Math.floor(z / bin)));
    const u = x * f.x0[0] + y * f.x0[1] + w * f.x0[2];
    if (u > top[b]) top[b] = u;
    if (u < bot[b]) bot[b] = u;
  }
  const out: { z: number; top: number; bot: number }[] = [];
  for (let b = 0; b < n; b++) if (top[b] > -Infinity) out.push({ z: (b + 0.5) * bin, top: top[b], bot: bot[b] });
  return out;
}
