/**
 * Recover a helix from a scanned spring or thread. On a helical surface every normal n at x is
 * perpendicular to the screw motion: n·(cbar + c × x) = 0 (kinematic surface fitting).
 */
import type { MeshData, Vec3 } from "../core/types";
import { eigenSym3 } from "../core/linalg";
import { add, cross, dot, normalize, scale, sub } from "../core/vec";

export interface DetectedHelix {
  /** point on the axis where the curve starts (at its height) */
  origin: Vec3;
  axis: Vec3;
  /** direction from the axis to the first point of the curve */
  xDir: Vec3;
  radius: number;
  pitch: number;
  turns: number;
  leftHand: boolean;
  outerDiameter: number;
  innerDiameter: number;
}

const FAIL = "This does not look like a helix. Select only the spring coil or thread surface and try again.";

export function detectHelix(mesh: MeshData, triangles?: ArrayLike<number>): DetectedHelix {
  const P = mesh.positions, I = mesh.indices;
  const count = triangles?.length ?? I.length / 3;
  if (count < 50) throw new Error("Select a larger part of the spring or thread");
  const vertex = (v: number): Vec3 => [P[3 * v], P[3 * v + 1], P[3 * v + 2]];
  const samples: { x: Vec3; n: Vec3; w: number }[] = [];
  let mean: Vec3 = [0, 0, 0], area = 0;
  for (let i = 0; i < count; i++) {
    const t = triangles ? triangles[i] : i;
    const a = vertex(I[3 * t]), b = vertex(I[3 * t + 1]), c = vertex(I[3 * t + 2]);
    const n = cross(sub(b, a), sub(c, a));
    const w = Math.hypot(...n);
    if (!(w > 0)) continue;
    const x = scale(add(add(a, b), c), 1 / 3);
    samples.push({ x, n: scale(n, 1 / w), w });
    mean = add(mean, scale(x, w));
    area += w;
  }
  mean = scale(mean, 1 / area);

  // least squares over (c, cbar) with |c| = 1: eliminate cbar, then smallest eigenvector.
  // Repeated with outliers (end faces, burrs) left out.
  const mul = (a: number[], b: number[]) => a.map((_, i) => [0, 1, 2].reduce((s, k) => s + a[3 * Math.floor(i / 3) + k] * b[3 * k + (i % 3)], 0));
  let axis: Vec3 = [0, 0, 1], cbar: Vec3 = [0, 0, 0], used = samples, rms = 0;
  for (let pass = 0; pass < 6; pass++) {
    const M = new Array(9).fill(0), B = new Array(9).fill(0), N = new Array(9).fill(0);
    for (const s of used) {
      const n = s.n, m = cross(sub(s.x, mean), n);
      for (let r = 0; r < 3; r++)
        for (let c = 0; c < 3; c++) {
          M[3 * r + c] += s.w * m[r] * m[c];
          B[3 * r + c] += s.w * m[r] * n[c];
          N[3 * r + c] += s.w * n[r] * n[c];
        }
    }
    const e = eigenSym3(N);
    if (!(e.values[0] > 1e-6 * e.values[2])) throw new Error(FAIL);
    const inv = new Array(9).fill(0);
    for (let k = 0; k < 3; k++) for (let r = 0; r < 3; r++) for (let c = 0; c < 3; c++) inv[3 * r + c] += (e.vectors[k][r] * e.vectors[k][c]) / e.values[k];
    const Bt = B.map((_, i) => B[3 * (i % 3) + Math.floor(i / 3)]);
    const corr = mul(mul(B, inv), Bt);
    axis = normalize(eigenSym3(M.map((v, i) => v - corr[i])).vectors[0]);
    const bta = [0, 1, 2].map((c) => B[c] * axis[0] + B[3 + c] * axis[1] + B[6 + c] * axis[2]);
    cbar = [0, 1, 2].map((r) => -(inv[3 * r] * bta[0] + inv[3 * r + 1] * bta[1] + inv[3 * r + 2] * bta[2])) as Vec3;

    const residual = samples.map((s) => {
      const v = add(cbar, cross(axis, sub(s.x, mean)));
      return Math.abs(dot(s.n, v)) / (Math.hypot(...v) || 1);
    });
    const median = [...residual].sort((a, b) => a - b)[residual.length >> 1];
    const limit = Math.max(0.03, 3 * median);
    used = samples.filter((_, i) => residual[i] <= limit);
    let kept = 0;
    rms = 0;
    for (const s of used) kept += s.w;
    samples.forEach((s, i) => {
      if (residual[i] <= limit) rms += (s.w * residual[i] ** 2) / kept;
    });
    if (used.length < 0.6 * samples.length) throw new Error(FAIL);
  }
  if (Math.sqrt(rms) > 0.2) throw new Error(FAIL);
  const rise = dot(axis, cbar); // advance along the axis per radian
  const onAxis = add(mean, cross(axis, cbar));

  const x0 = normalize(cross(Math.abs(axis[2]) < 0.9 ? [0, 0, 1] : [1, 0, 0], axis));
  const y0 = cross(axis, x0);
  const polar = samples.map((s) => {
    const d = sub(s.x, onAxis);
    const u = dot(d, x0), v = dot(d, y0);
    return { r: Math.hypot(u, v), a: Math.atan2(v, u), z: dot(d, axis), w: s.w };
  });
  const radii = polar.map((p) => p.r).sort((a, b) => a - b);
  const rMin = radii[Math.floor(radii.length * 0.005)], rMax = radii[Math.floor(radii.length * 0.995)];
  const radius = (rMin + rMax) / 2;
  const pitch = Math.abs(rise) * 2 * Math.PI;
  if (!(pitch > 0.02 * radius && pitch < 40 * radius)) throw new Error(FAIL);

  // height of the coil / crest at angle 0: circular mean of the outer half, unwound
  let cs = 0, sn = 0;
  for (const p of polar) {
    if (p.r < radius) continue;
    const phase = (2 * Math.PI * (p.z - rise * p.a)) / pitch;
    cs += p.w * Math.cos(phase);
    sn += p.w * Math.sin(phase);
  }
  const z0 = (Math.atan2(sn, cs) / (2 * Math.PI)) * pitch;
  let zMin = Infinity, zMax = -Infinity;
  for (const p of polar) {
    zMin = Math.min(zMin, p.z);
    zMax = Math.max(zMax, p.z);
  }
  const section = Math.min(rMax - rMin, 0.9 * pitch);
  const turns = Math.max(0.25, (zMax - zMin - section) / pitch);
  // parameter u = turns from angle 0; rise > 0 means right hand
  const sign = rise > 0 ? 1 : -1;
  const startHeight = zMin + section / 2;
  const u = (startHeight - z0) / pitch;
  const startAngle = sign * 2 * Math.PI * u;
  return {
    origin: add(onAxis, scale(axis, startHeight)),
    axis,
    xDir: normalize(add(scale(x0, Math.cos(startAngle)), scale(y0, Math.sin(startAngle)))),
    radius,
    pitch,
    turns,
    leftHand: sign < 0,
    outerDiameter: 2 * rMax,
    innerDiameter: 2 * rMin,
  };
}
