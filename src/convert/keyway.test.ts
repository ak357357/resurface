import { beforeAll, describe, expect, it } from "vitest";
import { OcctKernel } from "../cad/OcctKernel";
import { loadOcct } from "../cad/occt/loadOcct";
import type { Frame, Loop2D } from "../core/types";
import { planPart } from "./partPlan";
import { build } from "./testBuild";
import { circle, stlOf } from "./testShapes";

const XY = (z: number): Frame => ({ origin: [0, 0, z], xAxis: [1, 0, 0], yAxis: [0, 1, 0], zAxis: [0, 0, 1] });
/** on the plane x = 15: sketch X runs along the shaft, extrusion goes outwards */
const FLOOR: Frame = { origin: [15, 0, 65], xAxis: [0, 0, 1], yAxis: [0, -1, 0], zAxis: [1, 0, 0] };

describe("keyway", () => {
  let k: OcctKernel;
  beforeAll(async () => {
    k = new OcctKernel(await loadOcct());
  }, 60000);

  /** 30 / 40 / 30 mm shaft with a keyway 12 wide, 5 deep in the middle 60 mm */
  function shaft(keyway: Loop2D) {
    const rod = (z: number, r: number, length: number) => k.extrude({ frame: XY(z), profile: { loops: [circle(0, 0, r)] }, distance: length });
    const body = k.boolean("union", k.boolean("union", rod(0, 15, 35), rod(35, 20, 60), { simplify: true }), rod(95, 15, 40), { simplify: true });
    return k.boolean("cut", body, k.extrude({ frame: FLOOR, profile: { loops: [keyway] }, distance: 10 }), { simplify: true });
  }

  it("keeps the length of a round-ended keyway instead of cutting the whole shoulder", () => {
    // 40 long over all, with 6 mm round ends
    const slot: Loop2D = [
      { type: "line", a: [-14, -6], b: [14, -6] },
      { type: "arc", start: [14, -6], mid: [20, 0], end: [14, 6] },
      { type: "line", a: [14, 6], b: [-14, 6] },
      { type: "arc", start: [-14, 6], mid: [-20, 0], end: [-14, -6] },
    ];
    const part = shaft(slot);
    const plan = planPart(stlOf(k, part, 0.02, 6));
    const trim = plan.steps.filter((s) => s.name.startsWith("Trim outline"));
    expect(trim).toHaveLength(1);
    expect(trim[0].name).toBe("Trim outline (check end shape)");
    const length = trim[0].feature.type === "extrude" ? trim[0].feature.distance : 0;
    expect(length).toBeGreaterThan(39);
    expect(length).toBeLessThan(40.5);
    const body = k.info(build(k, plan));
    // the full diameter is left at both ends of the shoulder
    expect(Math.abs(body.bbox.max[0] - body.bbox.min[0] - 40)).toBeLessThan(0.1);
    const truth = k.info(part).volume!;
    expect(Math.abs(body.volume! - truth) / truth).toBeLessThan(0.0025);
  }, 120000);

  it("leaves a flat that runs the whole level as it is", () => {
    const flat: Loop2D = [[-30, -20], [30, -20], [30, 20], [-30, 20]].map((a, i, p) => ({ type: "line", a: a as [number, number], b: p[(i + 1) % 4] as [number, number] }));
    const plan = planPart(stlOf(k, shaft(flat), 0.02, 6));
    const trim = plan.steps.filter((s) => s.name.startsWith("Trim outline"));
    expect(trim.map((s) => s.name)).toEqual(["Trim outline"]);
    expect(trim[0].feature.type === "extrude" && trim[0].feature.distance).toBeCloseTo(60, 1);
  }, 120000);
});
