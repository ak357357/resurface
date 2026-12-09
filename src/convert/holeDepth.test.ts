import { beforeAll, describe, expect, it } from "vitest";
import { OcctKernel } from "../cad/OcctKernel";
import { loadOcct } from "../cad/occt/loadOcct";
import type { ShapeId } from "../cad/kernelTypes";
import type { MeshData } from "../core/types";
import { WORLD_FRAME } from "../core/vec";
import { detectHoles, type Hole } from "./holes";
import { planPart } from "./partPlan";
import { build } from "./testBuild";
import { circle, rect, stlOf } from "./testShapes";

/** 120 x 80 x 15 plate: four counterbored holes (6.6 through, 11 x 6.5 deep) and one 8 mm blind hole, 9 deep */
function plate(k: OcctKernel): ShapeId {
  let body = k.extrude({ frame: WORLD_FRAME, profile: { loops: [rect(-60, -40, 60, 40)] }, distance: 15, solid: true });
  const drill = (x: number, y: number, r: number, from: number) =>
    (body = k.boolean("cut", body, k.extrude({ frame: { ...WORLD_FRAME, origin: [0, 0, from] }, profile: { loops: [circle(x, y, r)] }, distance: 16 - from, solid: true })));
  for (const x of [-45, 45])
    for (const y of [-25, 25]) {
      drill(x, y, 3.3, -1);
      drill(x, y, 5.5, 8.5);
    }
  drill(0, 0, 4, 6);
  return body;
}

describe("holes of a plate", () => {
  let k: OcctKernel, mesh: MeshData, holes: Hole[];
  beforeAll(async () => {
    k = new OcctKernel(await loadOcct());
    mesh = stlOf(k, plate(k), 0.02, 6);
    holes = detectHoles(mesh);
  }, 120000);

  it("measures a blind hole to its floor", () => {
    const blind = holes.filter((h) => Math.abs(h.diameter - 8) < 0.1);
    expect(blind).toHaveLength(1);
    expect(Math.abs(blind[0].depth - 9)).toBeLessThan(0.1);
  });

  it("cuts the blind hole to its floor in the tree", () => {
    const body = build(k, planPart(mesh));
    // the cut face at the bottom of the blind hole
    const t = k.tessellate(body, { linearDeflection: 0.02, angularDeflectionDeg: 6 });
    let floor = Infinity;
    for (let i = 0; i < t.positions.length; i += 3)
      if (Math.abs(Math.hypot(t.positions[i], t.positions[i + 1]) - 4) < 0.05) floor = Math.min(floor, t.positions[i + 2]);
    expect(Math.abs(floor - 6)).toBeLessThan(0.1);
  }, 120000);
});
