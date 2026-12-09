/**
 * One-click alignment of a scan to the world axes: the largest flat face faces down (-Z), the
 * main side walls run along X / Y, the part stands on Z = 0 and the origin is on the central bore
 * (or the middle of the part). Parts without flat faces use their principal axes.
 */
import type { Mat4, MeshData, Vec2, Vec3 } from "../core/types";
import { add, cross, dot, normalize, scale, sub } from "../core/vec";
import { sectionMesh } from "../mesh/section";
import { fitCircle2D } from "../sketch/fit2d";
import { jacobiEigen } from "./common";

export interface AutoAlignResult {
  matrix: Mat4;
  /** what fixed the Z axis, the X axis and the origin */
  z: "flat face" | "shape";
  x: "side walls" | "shape" | "kept";
  origin: "axis" | "centre";
}

interface Faces {
  /** unit normal and area per triangle */
  n: Float32Array;
  a: Float32Array;
  /** area centroid and covariance of the surface */
  centre: Vec3;
  cov: number[];
  total: number;
}

function faces(mesh: MeshData): Faces {
  const P = mesh.positions, I = mesh.indices, count = I.length / 3;
  const n = new Float32Array(count * 3), a = new Float32Array(count);
  const sum = [0, 0, 0], second = [0, 0, 0, 0, 0, 0, 0, 0, 0];
  let total = 0;
  for (let t = 0; t < count; t++) {
    const i = I[3 * t] * 3, j = I[3 * t + 1] * 3, k = I[3 * t + 2] * 3;
    const ux = P[j] - P[i], uy = P[j + 1] - P[i + 1], uz = P[j + 2] - P[i + 2];
    const vx = P[k] - P[i], vy = P[k + 1] - P[i + 1], vz = P[k + 2] - P[i + 2];
    const x = uy * vz - uz * vy, y = uz * vx - ux * vz, z = ux * vy - uy * vx;
    const len = Math.hypot(x, y, z);
    if (!len) continue;
    n[3 * t] = x / len;
    n[3 * t + 1] = y / len;
    n[3 * t + 2] = z / len;
    const area = len / 2;
    a[t] = area;
    total += area;
    const c = [(P[i] + P[j] + P[k]) / 3, (P[i + 1] + P[j + 1] + P[k + 1]) / 3, (P[i + 2] + P[j + 2] + P[k + 2]) / 3];
    for (let r = 0; r < 3; r++) {
      sum[r] += area * c[r];
      for (let s = 0; s < 3; s++) second[3 * r + s] += area * c[r] * c[s];
    }
  }
  if (!total) throw new Error("The mesh has no surface to align");
  const centre = sum.map((v) => v / total) as Vec3;
  return { n, a, centre, cov: second.map((v, i) => v / total - centre[Math.floor(i / 3)] * centre[i % 3]), total };
}

const COS = (deg: number) => Math.cos((deg * Math.PI) / 180);

/** Mean normal and area of the faces pointing within `deg` of `dir` (one side only). */
function cluster(f: Faces, dir: Vec3, deg: number): { dir: Vec3; area: number } {
  const lim = COS(deg);
  let x = 0, y = 0, z = 0, area = 0;
  for (let t = 0; t < f.a.length; t++) {
    const a = f.a[t];
    if (f.n[3 * t] * dir[0] + f.n[3 * t + 1] * dir[1] + f.n[3 * t + 2] * dir[2] < lim) continue;
    x += a * f.n[3 * t];
    y += a * f.n[3 * t + 1];
    z += a * f.n[3 * t + 2];
    area += a;
  }
  return { dir: area ? normalize([x, y, z]) : dir, area };
}

/** The largest flat face: normals are binned coarsely, then the best bins are refined. */
function largestFace(f: Faces): { dir: Vec3; area: number } {
  const bins = new Map<string, number>();
  for (let t = 0; t < f.a.length; t++) {
    if (!f.a[t]) continue;
    const key = `${Math.round(f.n[3 * t] * 12)},${Math.round(f.n[3 * t + 1] * 12)},${Math.round(f.n[3 * t + 2] * 12)}`;
    bins.set(key, (bins.get(key) ?? 0) + f.a[t]);
  }
  let best = { dir: [0, 0, 1] as Vec3, area: 0 };
  for (const [key] of [...bins].sort((a, b) => b[1] - a[1]).slice(0, 12)) {
    let c = cluster(f, normalize(key.split(",").map(Number) as Vec3), 8);
    for (const deg of [4, 2, 1.5]) c = cluster(f, c.dir, deg);
    if (c.area > best.area) best = c;
  }
  return best;
}

/** Direction of the walls standing on the base, modulo 90°. */
function wallAngle(f: Faces, u: Vec3, v: Vec3, z: Vec3): number | null {
  const BINS = 180; // 0.5° over a quarter turn
  const hist = new Float64Array(BINS);
  const walls: [number, number][] = [];
  let total = 0;
  for (let t = 0; t < f.a.length; t++) {
    const n: Vec3 = [f.n[3 * t], f.n[3 * t + 1], f.n[3 * t + 2]];
    if (!f.a[t] || Math.abs(dot(n, z)) > 0.1) continue;
    const quarter = Math.PI / 2;
    const angle = ((Math.atan2(dot(n, v), dot(n, u)) % quarter) + quarter) % quarter;
    walls.push([angle, f.a[t]]);
    hist[Math.floor((angle / quarter) * BINS) % BINS] += f.a[t];
    total += f.a[t];
  }
  if (!total) return null;
  const near = (i: number) => [-2, -1, 0, 1, 2].reduce((s, d) => s + hist[(i + d + BINS) % BINS], 0);
  let peak = 0;
  for (let i = 1; i < BINS; i++) if (near(i) > near(peak)) peak = i;
  // evenly spread normals (a round part) have about 5/180 of the area in any window
  if (near(peak) < total * 0.15) return null;
  const mid = ((peak + 0.5) / BINS) * (Math.PI / 2);
  let s = 0, w = 0;
  for (const [angle, a] of walls) {
    let d = angle - mid;
    d -= Math.round(d / (Math.PI / 2)) * (Math.PI / 2);
    if (Math.abs(d) > (1.5 * Math.PI) / 180) continue;
    s += a * d;
    w += a;
  }
  return mid + (w ? s / w : 0);
}

function extent(mesh: MeshData, dir: Vec3): [number, number] {
  const P = mesh.positions;
  let lo = Infinity, hi = -Infinity;
  for (let i = 0; i < P.length; i += 3) {
    const d = P[i] * dir[0] + P[i + 1] * dir[1] + P[i + 2] * dir[2];
    if (d < lo) lo = d;
    if (d > hi) hi = d;
  }
  return [lo, hi];
}

/** Centre of a round section loop (bore or shaft) near the middle of the part, in (x, y) coordinates. */
function centralBore(mesh: MeshData, x: Vec3, y: Vec3, z: Vec3, height: [number, number], mid: Vec2, size: number): Vec2 | null {
  for (const at of [0.5, 0.25, 0.75]) {
    const origin = scale(z, height[0] + at * (height[1] - height[0]));
    let best: { c: Vec2; off: number } | null = null;
    for (const loop of sectionMesh(mesh, { kind: "plane", origin, normal: z })) {
      if (!loop.closed || loop.points.length < 12) continue;
      const circle = fitCircle2D(loop.points.map((p): Vec2 => [dot(p, x), dot(p, y)]));
      if (!circle || circle.stats.rms > Math.max(0.1, circle.radius * 0.02)) continue;
      const off = Math.hypot(circle.center[0] - mid[0], circle.center[1] - mid[1]);
      if (off < size * 0.03 && (!best || off < best.off)) best = { c: circle.center, off };
    }
    if (best) return best.c;
  }
  return null;
}

export function autoAlign(mesh: MeshData): AutoAlignResult {
  const f = faces(mesh);
  const { values, vectors } = jacobiEigen(f.cov, 3);
  // principal axes, widest first
  const principal = [0, 1, 2].sort((i, j) => values[j] - values[i]).map((i) => normalize(Array.from(vectors[i]) as Vec3));
  const toward = (d: Vec3, ref: Vec3): Vec3 => (dot(d, ref) < 0 ? scale(d, -1) : d);

  const base = largestFace(f);
  // a small face (turned end, machined pad on a casting) counts when the overall shape agrees
  const agrees = principal.some((p) => Math.abs(dot(p, base.dir)) > COS(10));
  const flat = base.area > f.total * 0.04 || (base.area > f.total * 0.005 && agrees);
  // on a round part with only a small face, the axis of symmetry of the whole surface is steadier
  const [v0, v1, v2] = [...values].sort((a, b) => b - a);
  const axis = v1 - v2 < 0.05 * v1 ? principal[0] : v0 - v1 < 0.05 * v0 ? principal[2] : null;
  const face = flat && base.area <= f.total * 0.04 && axis && Math.abs(dot(axis, base.dir)) > COS(2) ? toward(axis, base.dir) : base.dir;
  // the base face looks down; without one, keep whichever way is up now
  const z = flat ? scale(face, -1) : toward(principal[2], [0, 0, 1]);

  // reference direction in the plane: world X as the scan has it now, to turn the part least
  const inPlane = (d: Vec3) => sub(d, scale(z, dot(d, z)));
  const ref = Math.abs(z[0]) < 0.9 ? normalize(inPlane([1, 0, 0])) : normalize(inPlane([0, 1, 0]));
  const side = cross(z, ref);

  let x = ref;
  let from: AutoAlignResult["x"] = "kept";
  const angle = wallAngle(f, ref, side, z);
  if (angle !== null) {
    x = add(scale(ref, Math.cos(angle)), scale(side, Math.sin(angle)));
    from = "side walls";
  } else {
    // no walls: use the long axis when the part clearly has one
    const long = inPlane(principal[0]);
    const spread = (d: Vec3) => dot(d, [0, 1, 2].map((r) => dot(f.cov.slice(3 * r, 3 * r + 3) as Vec3, d)) as Vec3);
    if (Math.hypot(...long) > 0.5 && spread(normalize(long)) > 1.2 * spread(cross(z, normalize(long)))) {
      x = normalize(long);
      from = "shape";
    }
  }
  // the longer side goes along X, turning as little as possible
  if (from !== "kept") {
    const other = cross(z, x);
    const [a0, a1] = extent(mesh, x), [b0, b1] = extent(mesh, other);
    if (b1 - b0 > (a1 - a0) * 1.02) x = other;
    x = toward(x, ref);
  }
  const y = cross(z, x);

  const [x0, x1] = extent(mesh, x), [y0, y1] = extent(mesh, y), height = extent(mesh, z);
  const mid: Vec2 = [(x0 + x1) / 2, (y0 + y1) / 2];
  const bore = centralBore(mesh, x, y, z, height, mid, Math.max(x1 - x0, y1 - y0));
  const [ox, oy] = bore ?? mid;
  const o: Vec3 = [ox, oy, height[0]];

  // column-major: new = R · old - o
  const matrix: Mat4 = [x[0], y[0], z[0], 0, x[1], y[1], z[1], 0, x[2], y[2], z[2], 0, -o[0], -o[1], -o[2], 1];
  return { matrix, z: flat ? "flat face" : "shape", x: from, origin: bore ? "axis" : "centre" };
}
