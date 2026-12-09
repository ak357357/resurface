import { describe, expect, it } from "vitest";
import { OcctKernel } from "../cad/OcctKernel";
import type { ShapeId } from "../cad/kernelTypes";
import type { Frame, Loop2D, Vec2 } from "../core/types";
import { WORLD_FRAME } from "../core/vec";
import { checkModel, modelProblem } from "./checkModel";
import { planPart } from "./partPlan";
import { build } from "./testBuild";
import { circle, stlOf } from "./testShapes";

const flange = (k: OcctKernel): ShapeId => {
  const holes = Array.from({ length: 6 }, (_, i) => circle(45 * Math.cos((i * Math.PI) / 3), 45 * Math.sin((i * Math.PI) / 3), 5));
  return k.extrude({ frame: WORLD_FRAME, profile: { loops: [circle(0, 0, 60), circle(0, 0, 15), ...holes] }, distance: 12, solid: true });
};

/** L bracket, 70 x 80 x 60: two 9 mm holes in the base and a 20 mm hole sideways (along X) through the upright */
const bracket = (k: OcctKernel): ShapeId => {
  const side: Frame = { origin: [0, 40, 0], xAxis: [1, 0, 0], yAxis: [0, 0, 1], zAxis: [0, -1, 0] };
  const L: Vec2[] = [[0, 0], [70, 0], [70, 8], [8, 8], [8, 60], [0, 60]];
  const loop: Loop2D = L.map((a, i) => ({ type: "line", a, b: L[(i + 1) % L.length] }));
  let body = k.extrude({ frame: side, profile: { loops: [loop] }, distance: 80, solid: true });
  for (const y of [-25, 25]) body = k.boolean("cut", body, k.extrude({ frame: { ...WORLD_FRAME, origin: [0, 0, -1] }, profile: { loops: [circle(50, y, 4.5)] }, distance: 10, solid: true }));
  const sideways: Frame = { origin: [-1, 0, 38], xAxis: [0, 1, 0], yAxis: [0, 0, 1], zAxis: [1, 0, 0] };
  return k.boolean("cut", body, k.extrude({ frame: sideways, profile: { loops: [circle(0, 0, 10)] }, distance: 10, solid: true }));
};

async function check(make: (k: OcctKernel) => ShapeId, skipSideHoles = false) {
  const k = await OcctKernel.create();
  const scan = stlOf(k, make(k), 0.05, 10);
  const plan = planPart(scan);
  const body = build(k, skipSideHoles ? { ...plan, steps: plan.steps.filter((s) => !/side hole/.test(s.name)) } : plan);
  const result = checkModel(scan, k.tessellate(body, { linearDeflection: 0.05, angularDeflectionDeg: 10 }));
  return { result, solids: k.info(body).solids };
}

describe("Auto Tree self check", () => {
  it("passes a flange with six holes", async () => {
    const { result, solids } = await check(flange);
    expect(result.bad).toBe(false);
    expect(solids).toBe(1);
    expect(modelProblem(result, solids)).toBeNull();
  }, 120000);

  it("passes a bracket now that the tree cuts its side hole", async () => {
    const { result, solids } = await check(bracket);
    expect(result.bad).toBe(false);
    expect(modelProblem(result, solids)).toBeNull();
  }, 120000);

  it("flags the same bracket when the side hole step is missing", async () => {
    const { result, solids } = await check(bracket, true);
    expect(result.bad).toBe(true);
    expect(modelProblem(result, solids)!.text).toMatch(/separate solids|from the model/);
  }, 120000);

  it("reports separate solids only when the scan is one piece", () => {
    const fine = { bad: false, limit: 0.5, beyond: 0, worst: 0.1, pieces: 1 };
    expect(modelProblem(fine, 2)!.text).toBe("The tree made 2 separate solids. It is wrong: do not use it without fixing.");
    expect(modelProblem({ ...fine, pieces: 2 }, 2)).toBeNull();
  });
});
