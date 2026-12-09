/**
 * Holes that run across the extrude axis of a part (a hole through a wall, bolt holes in a side
 * face). The level plan only sees holes along its own axis; these are found with the hole
 * detector and cut as extra steps, each in a sketch on a plane square to the hole.
 */
import type { Frame, MeshData, Vec3 } from "../core/types";
import { add, cross, dot, normalize, scale } from "../core/vec";
import { fillHoles } from "../mesh/holes";
import { deleteTriangles } from "../mesh/repair";
import { MeshSpatialIndex } from "../mesh/spatial";
import { addCircle, addPoint, createSketch, ensureOrigin } from "../sketch/model";
import { detectHoles, type Hole } from "./holes";
import type { TreeStep } from "./partPlan";

/** A hole counts as a side hole when its axis is within this of square to the extrude axis. */
const SQUARE = 0.1;
const OVER = 0.5;

const unit = (v: Vec3): Vec3 => normalize(v);

/** Material test by ray parity along a skewed direction (axis-aligned edges give false hits). */
function insideTest(index: MeshSpatialIndex) {
  const dir: Vec3 = [0.5773, 0.5779, 0.5767];
  return (p: Vec3): boolean => {
    let o: Vec3 = [p[0], p[1], p[2]];
    let count = 0;
    for (let k = 0; k < 64; k++) {
      const h = index.raycast(o, dir);
      if (!h) break;
      count++;
      o = [h.point[0] + dir[0] * 1e-4, h.point[1] + dir[1] * 1e-4, h.point[2] + dir[2] * 1e-4];
    }
    return (count & 1) === 1;
  };
}

export function sideHoleSteps(mesh: MeshData, side: Hole[]): TreeStep[] {
  if (!side.length) return [];
  const index = new MeshSpatialIndex(mesh);
  const inside = insideTest(index);
  const steps: TreeStep[] = [];
  try {
    for (const h of side) {
      const axis = unit(h.def.axis);
      // a through hole must run past its faces; a blind hole floor must stay where it is
      const probe = (at: number): number => {
        const p = add(h.def.origin, scale(axis, at));
        return inside(p) ? 0 : OVER;
      };
      const before = probe(h.def.hMin - 0.4), after = probe(h.def.hMax + 0.4);
      const from = h.def.hMin - before, to = h.def.hMax + after;
      const x = unit(cross(Math.abs(axis[2]) < 0.9 ? [0, 0, 1] : [1, 0, 0], axis));
      const origin = add(h.def.origin, scale(axis, from));
      const frame: Frame = { origin, xAxis: x, yAxis: cross(axis, x), zAxis: axis };
      const sketch = createSketch();
      ensureOrigin(sketch);
      // the hole axis runs through the frame origin, so the circle sits at the sketch origin
      addCircle(sketch, addPoint(sketch, [0, 0]), h.def.radius);
      steps.push({
        op: "cut",
        name: `Cut side hole D${h.diameter.toFixed(1)}`,
        frame,
        sketch,
        feature: { type: "extrude", distance: to - from },
      });
    }
  } finally {
    index.dispose();
  }
  return steps;
}

/** The holes across the extrude axis, found once; `sideHoleSteps` and `plugSideHoles` share them. */
export function findSideHoles(mesh: MeshData, extrudeAxis: Vec3): Hole[] {
  return detectHoles(mesh, undefined, { quick: true }).filter((h) => Math.abs(dot(unit(h.def.axis), unit(extrudeAxis))) < SQUARE && h.diameter >= 1.5);
}

/**
 * The scan with its side holes closed. The level plan reads cross-sections of the part; a hole
 * through a wall turns one wall into a staircase of narrower and narrower slabs, which the plan
 * would build step by step. Closed first, the wall is one block and the hole is cut afterwards.
 */
export function plugSideHoles(mesh: MeshData, holes: Hole[]): MeshData {
  if (!holes.length) return mesh;
  const P = mesh.positions, I = mesh.indices;
  const nt = I.length / 3;
  const mask = new Uint8Array(nt);
  for (let t = 0; t < nt; t++) {
    for (const h of holes) {
      const axis = unit(h.def.axis);
      let inside = true;
      for (let k = 0; k < 3 && inside; k++) {
        const v = I[3 * t + k];
        const off: Vec3 = [P[3 * v] - h.def.origin[0], P[3 * v + 1] - h.def.origin[1], P[3 * v + 2] - h.def.origin[2]];
        const along = dot(off, axis);
        const radial = Math.hypot(off[0] - axis[0] * along, off[1] - axis[1] * along, off[2] - axis[2] * along);
        inside = Math.abs(radial - h.def.radius) < Math.max(0.3, 0.06 * h.def.radius) && along > h.def.hMin - 0.2 && along < h.def.hMax + 0.2;
      }
      if (inside) {
        mask[t] = 1;
        break;
      }
    }
  }
  const opened = deleteTriangles(mesh, mask);
  // a flat disc at each end: only the rims left by the removed bore are closed
  return fillHoles(opened, { smooth: false, refine: false, maxBoundaryEdges: 2000 }).mesh;
}
