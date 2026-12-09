/**
 * One-click repair: weld cracks, drop bad triangles, orient, and close the holes. Large openings
 * may be real bores the scanner could not see into, so they are closed only when asked to.
 */
import type { MeshData } from "../core/types";
import { fillBoundaryLoops } from "./holes";
import { orientConsistently, removeDegenerateTriangles, weldVertices } from "./repair";
import { buildTriangleNeighbors, findBoundaryLoops } from "./topology";

export interface AutoRepairResult {
  mesh: MeshData;
  holesFound: number;
  holesFilled: number;
  /** boundary loops still open after the repair (0 = no open edges found) */
  holesLeft: number;
  /** equivalent diameters of the large openings found, biggest first */
  large: number[];
  /** equivalent diameter of the largest opening that was closed (0 = none) */
  largestClosed: number;
}

/** Diameter of a circle as long as the loop. */
function diameterOf(P: Float32Array, loop: Uint32Array): number {
  let length = 0;
  for (let i = 0; i < loop.length; i++) {
    const a = 3 * loop[i], b = 3 * loop[(i + 1) % loop.length];
    length += Math.hypot(P[a] - P[b], P[a + 1] - P[b + 1], P[a + 2] - P[b + 2]);
  }
  return length / Math.PI;
}

const loopsOf = (m: MeshData) => findBoundaryLoops(m, buildTriangleNeighbors(m));

export function autoRepair(input: MeshData, opts: { closeLarge?: boolean } = {}): AutoRepairResult {
  const P = input.positions;
  const min = [Infinity, Infinity, Infinity], max = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i < P.length; i++) {
    min[i % 3] = Math.min(min[i % 3], P[i]);
    max[i % 3] = Math.max(max[i % 3], P[i]);
  }
  const diagonal = Math.hypot(max[0] - min[0], max[1] - min[1], max[2] - min[2]);
  // only hairline cracks are welded: 1/100000 of the part size (0.001 mm on a 100 mm part)
  const tolerance = diagonal * 1e-5;
  let mesh = orientConsistently(removeDegenerateTriangles(weldVertices(input, tolerance)));
  const loops = loopsOf(mesh);
  const limit = Math.min(0.08 * diagonal, 15);
  const sizes = loops.map((l) => diameterOf(mesh.positions, l));
  const chosen = loops.filter((_, i) => opts.closeLarge || sizes[i] <= limit);
  const filled = fillBoundaryLoops(mesh, chosen, { smooth: true });
  mesh = orientConsistently(filled.mesh);
  const left = loopsOf(mesh);
  const open = new Set(left.flatMap((l) => Array.from(l)));
  const closed = loops.flatMap((l, i) => (l.some((v) => open.has(v)) ? [] : [sizes[i]]));
  return {
    mesh,
    holesFound: loops.length,
    holesFilled: filled.stats.holesFilled,
    holesLeft: left.length,
    large: sizes.filter((d) => d > limit).sort((a, b) => b - a),
    largestClosed: closed.reduce((m, d) => Math.max(m, d), 0),
  };
}

const about = (d: number) => `Ø${d < 10 ? d.toFixed(1) : d.toFixed(0)}`;
const list = (sizes: number[]) => `${sizes.slice(0, 6).map(about).join(", ")}${sizes.length > 6 ? ", ..." : ""}`;

/** The question to ask before closing large openings. */
export function largeQuestion(large: number[]): string {
  const [noun, they] = large.length > 1 ? ["openings", "They may be real bores"] : ["opening", "It may be a real bore"];
  return `${large.length} large ${noun} found (about ${list(large)}). ${they} that the scanner could not see inside. OK = close them too. Cancel = leave them open.`;
}

/** What the repair did, in words. */
export function repairSummary(r: Omit<AutoRepairResult, "mesh">): string {
  const closed = r.holesFilled ? `${r.holesFilled} ${r.holesFilled > 1 ? "holes" : "hole"} closed (largest about ${about(r.largestClosed)})` : "no holes closed";
  return r.holesLeft ? `Repair done: ${closed}. ${r.holesLeft} left open.` : `Repair done: ${closed}, no open edges left.`;
}
