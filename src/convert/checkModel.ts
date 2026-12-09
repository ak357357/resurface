/** Does a rebuilt model still look like the scan? Used by Auto Tree to check its own result. */
import type { MeshData, Vec3 } from "../core/types";
import { MeshSpatialIndex } from "../mesh/spatial";
import { connectedComponents } from "../mesh/topology";

export interface ModelCheck {
  /** some of the scan is far from the model */
  bad: boolean;
  /** distance that counts as far, mm */
  limit: number;
  /** share of the scan surface farther than the limit */
  beyond: number;
  /** largest distance found, mm */
  worst: number;
  /** separate pieces of the scan, ignoring specks */
  pieces: number;
}

const SAMPLES = 20000;

export function checkModel(scan: MeshData, model: MeshData): ModelCheck {
  const P = scan.positions, I = scan.indices, n = I.length / 3;
  const lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i < P.length; i++) {
    lo[i % 3] = Math.min(lo[i % 3], P[i]);
    hi[i % 3] = Math.max(hi[i % 3], P[i]);
  }
  const limit = Math.max(0.5, 0.005 * Math.hypot(hi[0] - lo[0], hi[1] - lo[1], hi[2] - lo[2]));
  const areas = new Float64Array(n);
  let total = 0;
  for (let t = 0; t < n; t++) {
    const a = 3 * I[3 * t], b = 3 * I[3 * t + 1], c = 3 * I[3 * t + 2];
    const ux = P[b] - P[a], uy = P[b + 1] - P[a + 1], uz = P[b + 2] - P[a + 2];
    const vx = P[c] - P[a], vy = P[c + 1] - P[a + 1], vz = P[c + 2] - P[a + 2];
    total += Math.hypot(uy * vz - uz * vy, uz * vx - ux * vz, ux * vy - uy * vx) / 2;
    areas[t] = total;
  }
  // points spread evenly by area, not by vertex: flat faces of a CAD mesh have very few vertices
  const index = new MeshSpatialIndex(model);
  const distances = new Float64Array(SAMPLES);
  const p: Vec3 = [0, 0, 0];
  for (let i = 0, t = 0; i < SAMPLES; i++) {
    const at = ((i + 0.5) / SAMPLES) * total;
    while (t < n - 1 && areas[t] < at) t++;
    // a low-discrepancy pair inside the triangle
    const r = Math.sqrt((i * 0.7548776662466927) % 1), s = (i * 0.5698402909980532) % 1;
    for (let k = 0; k < 3; k++) p[k] = (1 - r) * P[3 * I[3 * t] + k] + r * (1 - s) * P[3 * I[3 * t + 1] + k] + r * s * P[3 * I[3 * t + 2] + k];
    distances[i] = index.closestPoint(p)?.distance ?? Infinity;
  }
  index.dispose();
  distances.sort();
  const beyond = distances.filter((d) => d > limit).length / SAMPLES;
  const sizes = connectedComponents(scan).componentSizes;
  return {
    bad: beyond > 0.005 || distances[Math.floor(SAMPLES * 0.999)] > 2 * limit,
    limit,
    beyond,
    worst: distances[SAMPLES - 1],
    pieces: Array.from(sizes).filter((s) => s > 0.01 * n).length,
  };
}

/** What is wrong with a tree, in words, or null when it passes. */
export function modelProblem(check: ModelCheck, solids: number): { text: string; tag: string } | null {
  if (solids > 1 && check.pieces <= 1)
    return { text: `The tree made ${solids} separate solids. It is wrong: do not use it without fixing.`, tag: `check: ${solids} separate solids` };
  if (!check.bad) return null;
  const share = check.beyond < 0.001 ? "Under 0.1" : (check.beyond * 100).toFixed(1);
  return {
    text: `${share} % of the scan is more than ${check.limit.toFixed(2)} mm from the model (worst ${check.worst.toFixed(2)} mm). Some features are missing or wrong, often holes drilled from the side. Open Deviation to see where.`,
    tag: "check: wrong areas",
  };
}
