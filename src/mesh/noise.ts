/** How rough a scan is: the scatter of small patches about their own best planes. */
import { jacobiEigen } from "../fit/common";
import type { MeshData } from "../core/types";
import { buildVertexTriangles } from "./topology";

/** Meshes coarser than this are CAD exports, where a patch spans real curvature and says nothing. */
const MIN_TRIANGLES = 20_000;
const SEEDS = 2000;

/** Typical noise of the surface (RMS, in mesh units); 0 for coarse meshes. */
export function estimateNoise(mesh: MeshData): number {
  const P = mesh.positions, I = mesh.indices;
  if (I.length / 3 < MIN_TRIANGLES) return 0;
  const { offsets, triangles } = buildVertexTriangles(mesh);
  const count = P.length / 3, step = Math.max(1, Math.floor(count / SEEDS));
  const found: number[] = [];
  for (let seed = 0; seed < count; seed += step) {
    const patch = new Set<number>([seed]);
    for (let ring = 0; ring < 2; ring++)
      for (const v of [...patch])
        for (let k = offsets[v]; k < offsets[v + 1]; k++) for (let c = 0; c < 3; c++) patch.add(I[3 * triangles[k] + c]);
    if (patch.size < 8) continue;
    const mean = [0, 0, 0];
    for (const v of patch) for (let c = 0; c < 3; c++) mean[c] += P[3 * v + c] / patch.size;
    const cov = [0, 0, 0, 0, 0, 0, 0, 0, 0];
    for (const v of patch) for (let a = 0; a < 3; a++) for (let b = 0; b < 3; b++) cov[3 * a + b] += ((P[3 * v + a] - mean[a]) * (P[3 * v + b] - mean[b])) / patch.size;
    found.push(Math.sqrt(Math.max(0, Math.min(...jacobiEigen(cov, 3).values))));
  }
  // edges and curved areas read high: take a low percentile, which comes from the flat ones
  found.sort((a, b) => a - b);
  return found.length ? found[Math.floor(found.length * 0.25)] : 0;
}
