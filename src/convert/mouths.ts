/**
 * Countersunk and chamfered hole mouths as cone cuts: one revolve cut about the hole's own axis
 * for each mouth, a small triangle in a sketch plane that holds the axis.
 */
import type { MeshData, Vec2, Vec3 } from "../core/types";
import { add, cross, normalize, scale } from "../core/vec";
import { addLine, addPoint, createSketch, ensureOrigin } from "../sketch/model";
import { countersinkFinder } from "./countersink";
import type { Hole } from "./holes";
import type { TreeStep } from "./partPlan";

/** The cone reaches this far past the face so the cut leaves no skin behind. */
const OVER = 0.5;
const MAX_CUTS = 60;

/** A cone cut for every countersunk mouth of the holes; the same mouth seen twice is cut once. */
export function mouthSteps(mesh: MeshData, holes: Hole[], skip?: (hole: Hole) => boolean): TreeStep[] {
  const mouthsOf = countersinkFinder(mesh);
  const steps: TreeStep[] = [];
  const seen = new Set<string>();
  for (const h of holes) {
    if (skip?.(h)) continue;
    const axis = normalize(h.def.axis);
    for (const m of mouthsOf({ ...h.def, axis })) {
      if (steps.length >= MAX_CUTS) return steps;
      const face = add(h.def.origin, scale(axis, m.at));
      const key = [...face.map((v) => Math.round(v * 2) / 2), ...axis.map((v) => Math.round(Math.abs(v)))].join();
      if (seen.has(key)) continue;
      seen.add(key);
      // the face is at the end the cone opens towards
      const s = m.at >= (h.def.hMin + h.def.hMax) / 2 ? 1 : -1;
      const wide = m.diameter / 2, narrow = m.radius;
      const slope = m.depth > 0 ? (wide - narrow) / m.depth : 1;
      const x = normalize(cross(Math.abs(axis[2]) < 0.9 ? [0, 0, 1] : [1, 0, 0], axis));
      // sketch x = radius, sketch y = distance from the face (positive into the material)
      const pts: Vec2[] = [[0, -OVER], [wide + slope * OVER, -OVER], [narrow, m.depth], [0, m.depth]];
      const sketch = createSketch();
      ensureOrigin(sketch);
      const ids = pts.map((p) => addPoint(sketch, [p[0], -s * p[1]]));
      ids.forEach((id, i) => addLine(sketch, id, ids[(i + 1) % ids.length]));
      steps.push({
        op: "cut",
        name: `Cut countersink Ø${m.diameter.toFixed(1)} × ${Math.round(m.angleDeg)}°`,
        frame: { origin: face, xAxis: x, yAxis: axis, zAxis: cross(x, axis) as Vec3 },
        sketch,
        feature: { type: "revolve", axisOrigin: face, axisDir: axis },
      });
    }
  }
  return steps;
}

