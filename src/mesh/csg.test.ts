import { beforeAll, describe, expect, it } from "vitest";
import { OcctKernel } from "../cad/OcctKernel";
import { helixPoints } from "../cad/helix";
import { loadOcct } from "../cad/occt/loadOcct";
import type { Loop2D, Vec2 } from "../core/types";
import { unionMeshes } from "./csg";

const poly = (pts: Vec2[]): Loop2D => pts.map((a, i) => ({ type: "line", a, b: pts[(i + 1) % pts.length] }));

describe("mesh union", () => {
  let k: OcctKernel;
  beforeAll(async () => {
    k = new OcctKernel(await loadOcct());
  }, 60000);
  const tess = (id: number) => {
    const t = k.tessellate(id, { linearDeflection: 0.02, angularDeflectionDeg: 5 });
    return { positions: t.positions, indices: t.indices };
  };

  it("fuses a swept flight with a shaft to the volume the kernel gives", async () => {
    const shaft = k.revolve({ frame: { origin: [0, 0, 0], xAxis: [1, 0, 0], yAxis: [0, 0, 1], zAxis: [0, -1, 0] }, profile: { loops: [poly([[0, 0], [10, 0], [10, 100], [0, 100]])] }, axisOrigin: [0, 0, 0], axisDir: [0, 0, 1], angleDeg: 360 });
    const flight = k.sweep({ frame: { origin: [0, 0, 20], xAxis: [1, 0, 0], yAxis: [0, 0, 1], zAxis: [0, -1, 0] }, profile: { loops: [poly([[8, -2], [20, -2], [20, 2], [8, 2]])] }, path: { points: helixPoints({ origin: [0, 0, 20], axis: [0, 0, 1], radius: 10, pitch: 30, turns: 2.5, xDir: [1, 0, 0] }) }, frenet: true });
    const truth = k.info(k.boolean("union", shaft, flight)).volume!;
    const u = await unionMeshes([tess(shaft), tess(flight)]);
    expect(Math.abs(u.volume - truth) / truth).toBeLessThan(0.01);
    expect(u.mesh.indices.length).toBeGreaterThan(0);
  }, 120000);

  it("fuses a flight over a tapered core, where the kernel's own union is invalid", async () => {
    const shaft = k.revolve({ frame: { origin: [0, 0, 0], xAxis: [1, 0, 0], yAxis: [0, 0, 1], zAxis: [0, -1, 0] }, profile: { loops: [poly([[0, 0], [8, 0], [8, 40], [12, 90], [12, 120], [0, 130]])] }, axisOrigin: [0, 0, 0], axisDir: [0, 0, 1], angleDeg: 360 });
    const flight = k.sweep({ frame: { origin: [0, 0, 10], xAxis: [1, 0, 0], yAxis: [0, 0, 1], zAxis: [0, -1, 0] }, profile: { loops: [poly([[7, -2], [20, -2], [20, 2], [7, 2]])] }, path: { points: helixPoints({ origin: [0, 0, 10], axis: [0, 0, 1], radius: 10, pitch: 30, turns: 3.5, xDir: [1, 0, 0] }) }, frenet: true });
    const a = k.info(shaft).volume!, b = k.info(flight).volume!;
    const u = await unionMeshes([tess(shaft), tess(flight)]);
    // the union holds both and loses the overlap: between the larger part and the sum
    expect(u.volume).toBeGreaterThan(Math.max(a, b));
    expect(u.volume).toBeLessThan(a + b);
  }, 120000);
});
