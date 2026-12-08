import { beforeAll, describe, expect, it } from "vitest";
import { OcctKernel } from "../cad/OcctKernel";
import { loadOcct } from "../cad/occt/loadOcct";
import type { Frame, Loop2D } from "../core/types";
import { planFeatures } from "./featurePlan";
import { stlOf } from "./testShapes";

const XY = (z: number): Frame => ({ origin: [0, 0, z], xAxis: [1, 0, 0], yAxis: [0, 1, 0], zAxis: [0, 0, 1] });
const circle = (x: number, y: number, r: number): Loop2D => [{ type: "circle", center: [x, y], radius: r }];

describe("planFeatures", () => {
  let k: OcctKernel;
  beforeAll(async () => {
    k = new OcctKernel(await loadOcct());
  }, 60000);

  it("splits a flange with a boss into two levels and its holes", () => {
    const bolts = [0, 1, 2, 3].map((i) => circle(30 * Math.cos((i * Math.PI) / 2), 30 * Math.sin((i * Math.PI) / 2), 4.5));
    const disc = k.extrude({ frame: XY(0), profile: { loops: [circle(0, 0, 45), circle(0, 0, 10), ...bolts] }, distance: 10 });
    const boss = k.extrude({ frame: XY(10), profile: { loops: [circle(0, 0, 20), circle(0, 0, 10)] }, distance: 15 });
    const plan = planFeatures(stlOf(k, k.boolean("union", disc, boss, { simplify: true })));
    expect(plan.levels.map((l) => Math.round(l.to - l.from))).toEqual([10, 15]);
    expect(plan.holes).toHaveLength(5);
    const bore = plan.holes.find((h) => h.radius > 8)!;
    expect(bore.to - bore.from).toBeCloseTo(25, 1);
  });

  it("keeps a drafted hub inside a rim instead of cutting it away", () => {
    const rim = k.extrude({ frame: XY(0), profile: { loops: [circle(0, 0, 45), circle(0, 0, 38)] }, distance: 12 });
    const hub = k.extrude({ frame: XY(0), profile: { loops: [circle(0, 0, 20)] }, distance: 12, draftDeg: 8 });
    const web = k.extrude({ frame: XY(0), profile: { loops: [circle(0, 0, 40)] }, distance: 3 });
    const bore = k.extrude({ frame: XY(0), profile: { loops: [circle(0, 0, 8)] }, distance: 12 });
    const part = k.boolean("cut", k.boolean("union", k.boolean("union", rim, web), hub), bore);
    const plan = planFeatures(stlOf(k, part, 0.02, 6));
    const top = plan.levels[plan.levels.length - 1];
    expect(plan.holes.every((h) => h.radius < 10)).toBe(true);
    expect(top.tapers).toHaveLength(1);
    expect(top.tapers[0].r0 - top.tapers[0].r1).toBeCloseTo((top.to - top.from) * Math.tan((8 * Math.PI) / 180), 1);
  });
});
