/** One-click repair: weld cracks, drop bad triangles, orient, and close every hole. */
import type { MeshData } from "../core/types";
import { fillHoles } from "./holes";
import { orientConsistently, removeDegenerateTriangles, weldVertices } from "./repair";
import { buildTriangleNeighbors, findBoundaryLoops } from "./topology";

export interface AutoRepairResult {
  mesh: MeshData;
  holesFound: number;
  holesFilled: number;
  /** boundary loops still open after the repair (0 = no open edges found) */
  holesLeft: number;
}

const loopsOf = (m: MeshData) => findBoundaryLoops(m, buildTriangleNeighbors(m));

export function autoRepair(input: MeshData): AutoRepairResult {
  const P = input.positions;
  const min = [Infinity, Infinity, Infinity], max = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i < P.length; i++) {
    min[i % 3] = Math.min(min[i % 3], P[i]);
    max[i % 3] = Math.max(max[i % 3], P[i]);
  }
  // only hairline cracks are welded: 1/100000 of the part size (0.001 mm on a 100 mm part)
  const tolerance = Math.hypot(max[0] - min[0], max[1] - min[1], max[2] - min[2]) * 1e-5;
  let mesh = orientConsistently(removeDegenerateTriangles(weldVertices(input, tolerance)));
  const holesFound = loopsOf(mesh).length;
  const filled = fillHoles(mesh, { smooth: true });
  mesh = orientConsistently(filled.mesh);
  return { mesh, holesFound, holesFilled: filled.stats.holesFilled, holesLeft: loopsOf(mesh).length };
}
