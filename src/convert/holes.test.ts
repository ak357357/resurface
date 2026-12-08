import { beforeAll, describe, expect, it } from "vitest";
import { OcctKernel } from "../cad/OcctKernel";
import { loadOcct } from "../cad/occt/loadOcct";
import type { Frame } from "../core/types";
import { detectHoles, findBoltCircles, metricMatch } from "./holes";
import { stlOf } from "./testShapes";

describe("hole detection", () => {
  let k: OcctKernel;
  beforeAll(async () => {
    k = new OcctKernel(await loadOcct());
  }, 60000);

  it("matches metric sizes", () => {
    expect(metricMatch(6.79)).toBe("M8 tap drill");
    expect(metricMatch(9.05)).toBe("M8 clearance");
    expect(metricMatch(40)).toBeNull();
  });

  it("finds the holes and bolt circle of a flange, and ignores the outer rim", () => {
    const frame: Frame = { origin: [0, 0, 0], xAxis: [1, 0, 0], yAxis: [0, 1, 0], zAxis: [0, 0, 1] };
    const circle = (x: number, y: number, r: number) => [{ type: "circle" as const, center: [x, y] as [number, number], radius: r }];
    const bolts = Array.from({ length: 6 }, (_, i) => circle(30 * Math.cos((i * Math.PI) / 3), 30 * Math.sin((i * Math.PI) / 3), 4.5));
    const flange = k.extrude({ frame, profile: { loops: [circle(0, 0, 45), circle(0, 0, 12), ...bolts] }, distance: 10 });
    const holes = detectHoles(stlOf(k, flange));
    expect(holes.map((h) => Math.round(h.diameter))).toEqual([24, 9, 9, 9, 9, 9, 9]);
    expect(holes[1].depth).toBeCloseTo(10, 1);
    const [pcd] = findBoltCircles(holes);
    expect(pcd.diameter).toBeCloseTo(60, 1);
    expect(pcd.count).toBe(6);
    expect(pcd.equallySpaced).toBe(true);
  });
});
