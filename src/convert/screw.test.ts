import { beforeAll, describe, expect, it } from "vitest";
import { OcctKernel } from "../cad/OcctKernel";
import { helixPoints } from "../cad/helix";
import { loadOcct } from "../cad/occt/loadOcct";
import type { Frame, Loop2D, Vec2 } from "../core/types";
import { planPart } from "./partPlan";
import { build } from "./testBuild";
import { stlOf } from "./testShapes";
import { buildRadial } from "../cad/radialBuild";
import { meshVolume } from "../mesh/meshVolume";

const poly = (pts: Vec2[]): Loop2D => pts.map((a, i) => ({ type: "line", a, b: pts[(i + 1) % pts.length] }));

describe("feeder screw", () => {
  let k: OcctKernel;
  beforeAll(async () => {
    k = new OcctKernel(await loadOcct());
  }, 60000);

  /** shaft Ø20 with Ø16 journals at both ends, and a trapezoid flight out to R 20 */
  function screw(leftHand: boolean) {
    const shaft = k.revolve({
      frame: { origin: [0, 0, 0], xAxis: [1, 0, 0], yAxis: [0, 0, 1], zAxis: [0, -1, 0] },
      profile: { loops: [poly([[0, 0], [8, 0], [8, 15], [10, 15], [10, 125], [8, 125], [8, 140], [0, 140]])] },
      axisOrigin: [0, 0, 0],
      axisDir: [0, 0, 1],
      angleDeg: 360,
    });
    // section in the XZ plane at the helix start (x = 10, z = 30): base 6 wide at r 9.5, tip 3 wide at r 20
    const frame: Frame = { origin: [0, 0, 30], xAxis: [1, 0, 0], yAxis: [0, 0, 1], zAxis: [0, -1, 0] };
    const flight = k.sweep({
      frame,
      profile: { loops: [poly([[9, -3], [20, -1.5], [20, 1.5], [9, 3]])] },
      path: { points: helixPoints({ origin: [0, 0, 30], axis: [0, 0, 1], radius: 12, pitch: 30, turns: 2.9, leftHand, xDir: [1, 0, 0] }) },
      frenet: true,
    });
    return k.boolean("union", shaft, flight, { simplify: true });
  }

  for (const leftHand of [false, true])
    it(`reads a ${leftHand ? "left" : "right"} hand screw as a core and one swept flight`, () => {
      const part = screw(leftHand);
      const truth = k.info(part).volume!;
      const plan = planPart(stlOf(k, part, 0.03, 8));
      expect(plan.type).toBe("screw");
      expect(plan.steps.map((s) => s.feature.type)).toEqual(["revolve", "sweep"]);
      const flight = plan.steps[1].feature;
      if (flight.type !== "sweep") throw new Error("no sweep");
      expect(Math.abs(flight.helix.pitch - 30)).toBeLessThan(0.6);
      expect(flight.helix.leftHand).toBe(leftHand);
      const body = build(k, plan);
      expect(Math.abs(k.info(body).volume! - truth) / truth).toBeLessThan(0.04);
    }, 240000);

  it("also reads it as one loft through radial sections, built from its own B-spline patches", () => {
    const part = screw(false);
    const truth = k.info(part).volume!;
    const plan = planPart(stlOf(k, part, 0.03, 8));
    expect(plan.fallback?.steps[0].feature.type).toBe("radialLoft");
    const f = plan.fallback!.steps[0].feature;
    if (f.type !== "radialLoft") throw new Error("no loft");
    const body = buildRadial(k, f.radial);
    expect(k.info(body).valid).toBe(true);
    expect(k.info(body).solids).toBe(1);
    const t = k.tessellate(body, { linearDeflection: 0.05, angularDeflectionDeg: 8 });
    // the kernel's own volume of a sewn B-spline solid is not reliable: from the mesh
    expect(Math.abs(meshVolume(t.positions, t.indices) - truth) / truth).toBeLessThan(0.04);
  }, 240000);

  it("leaves a plain shaft alone", () => {
    const shaft = k.revolve({
      frame: { origin: [0, 0, 0], xAxis: [1, 0, 0], yAxis: [0, 0, 1], zAxis: [0, -1, 0] },
      profile: { loops: [poly([[0, 0], [10, 0], [10, 100], [0, 100]])] },
      axisOrigin: [0, 0, 0],
      axisDir: [0, 0, 1],
      angleDeg: 360,
    });
    expect(planPart(stlOf(k, shaft, 0.03, 8)).type).toBe("revolve");
  }, 120000);
});
