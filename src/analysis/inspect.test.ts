import { beforeAll, describe, expect, it } from "vitest";
import { OcctKernel } from "../cad/OcctKernel";
import { loadOcct } from "../cad/occt/loadOcct";
import type { Loop2D, Vec2 } from "../core/types";
import { stlOf } from "../convert/testShapes";
import { fitCircle, inspectDiameters } from "./inspect";

const poly = (pts: Vec2[]): Loop2D => pts.map((a, i) => ({ type: "line", a, b: pts[(i + 1) % pts.length] }));

describe("inspectDiameters", () => {
  let k: OcctKernel;
  beforeAll(async () => {
    k = new OcctKernel(await loadOcct());
  }, 60000);

  it("fits a circle to an arc of points", () => {
    const pts: [number, number][] = [];
    for (let i = 0; i < 80; i++) pts.push([5 + 12.345 * Math.cos(0.2 + i * 0.02), -3 + 12.345 * Math.sin(0.2 + i * 0.02)]);
    const c = fitCircle(pts)!;
    expect(c.r).toBeCloseTo(12.345, 4);
    expect(c.cx).toBeCloseTo(5, 3);
  });

  it("reads the diameters and lengths of a stepped shaft", () => {
    // Ø20 for 40 mm, Ø30 for 60 mm, Ø24.6 for 50 mm, along Z
    const shaft = k.revolve({
      frame: { origin: [0, 0, 0], xAxis: [1, 0, 0], yAxis: [0, 0, 1], zAxis: [0, -1, 0] },
      profile: { loops: [poly([[0, 0], [10, 0], [10, 40], [15, 40], [15, 100], [12.3, 100], [12.3, 150], [0, 150]])] },
      axisOrigin: [0, 0, 0],
      axisDir: [0, 0, 1],
      angleDeg: 360,
    });
    const res = inspectDiameters(stlOf(k, shaft, 0.01, 4))!;
    expect(res).toBeTruthy();
    const od = res.zones.filter((z) => z.kind === "od");
    expect(od.length).toBe(3);
    const [a, b, c] = od;
    expect(Math.abs(a.diameter - 20)).toBeLessThan(0.03);
    expect(Math.abs(b.diameter - 30)).toBeLessThan(0.03);
    expect(Math.abs(c.diameter - 24.6)).toBeLessThan(0.03);
    expect(Math.abs(a.z1 - 40)).toBeLessThan(0.3);
    expect(Math.abs(b.z1 - 100)).toBeLessThan(0.3);
    expect(Math.abs(res.length - 150)).toBeLessThan(0.1);
    expect(a.roundness!).toBeLessThan(0.05);
    expect(a.straightness!).toBeLessThan(0.05);
  }, 120000);
});
