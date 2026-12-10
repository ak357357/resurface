/** Build the body a part plan describes, the way Auto Tree does (for tests). */
import type { OcctKernel } from "../cad/OcctKernel";
import type { ShapeId } from "../cad/kernelTypes";
import { helixPoints } from "../cad/helix";
import { radialSections } from "../cad/radialLoft";
import { extractProfiles } from "../sketch/profiles";
import { pickEdges } from "./chamfers";
import type { PartPlan } from "./partPlan";

export function build(k: OcctKernel, plan: PartPlan): ShapeId {
  let body: ShapeId | undefined;
  for (const s of plan.steps) {
    const { profile } = extractProfiles(s.sketch);
    let tool =
      s.feature.type === "radialLoft"
        ? k.loft({ sections: radialSections(s.feature.radial), solid: true })
        : s.feature.type === "sweep"
        ? k.sweep({ frame: s.frame, profile, path: { points: s.feature.path ?? helixPoints(s.feature.helix) }, frenet: true })
        : s.feature.type === "extrude"
        ? k.extrude({ frame: s.frame, profile, distance: s.feature.distance, draftDeg: s.feature.draftDeg })
        : k.revolve({ frame: s.frame, profile, axisOrigin: s.feature.axisOrigin, axisDir: s.feature.axisDir, angleDeg: 360 });
    if (s.pattern)
      tool =
        s.pattern.spacing === undefined
          ? k.circularPattern(tool, s.pattern.axisOrigin, s.pattern.axisDir, s.pattern.count, 360, { fuse: true })
          : k.linearPattern(tool, s.pattern.axisDir, s.pattern.count, s.pattern.spacing, { fuse: true });
    if (s.mirror) body = k.boolean("cut", k.boolean("cut", body!, tool, { simplify: true }), k.mirror(tool, s.mirror), { simplify: true });
    else body = body === undefined ? tool : k.boolean(s.op === "add" ? "union" : "cut", body, tool, { simplify: true });
  }
  for (const c of plan.chamfers ?? []) {
    const edges = pickEdges(k.tessellate(body!, { linearDeflection: 0.05, angularDeflectionDeg: 10 }).edges, c.loops, 0.3);
    if (edges.length) body = k.chamfer(body!, edges, c.distance);
  }
  return body!;
}
