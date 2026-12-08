import { beforeAll, describe, expect, it } from "vitest";
import { OcctKernel } from "../cad/OcctKernel";
import { helixPoints, type HelixParams } from "../cad/helix";
import { loadOcct } from "../cad/occt/loadOcct";
import { stlOf } from "../convert/testShapes";
import type { Vec3 } from "../core/types";
import { cross, normalize, sub } from "../core/vec";
import { detectHelix } from "./helix";

describe("detectHelix", () => {
  let k: OcctKernel;
  beforeAll(async () => {
    k = new OcctKernel(await loadOcct());
  }, 60000);

  const spring = (h: HelixParams, wire: number) => {
    const points = helixPoints(h);
    const z = normalize(sub(points[1], points[0]));
    const x = normalize(cross([0, 0, 1], z));
    const frame = { origin: points[0], xAxis: x, yAxis: cross(z, x), zAxis: z };
    return stlOf(k, k.sweep({ frame, profile: { loops: [[{ type: "circle", center: [0, 0], radius: wire / 2 }]] }, path: { points }, frenet: true }), 0.02, 8);
  };

  for (const leftHand of [false, true]) {
    it(`recovers a ${leftHand ? "left" : "right"}-hand spring on a tilted axis`, () => {
      const h = { origin: [5, -3, 2] as Vec3, axis: normalize([1, 1, 2]), radius: 10, pitch: 6, turns: 4, leftHand };
      const r = detectHelix(spring(h, 2));
      expect(r.radius).toBeCloseTo(10, 0);
      expect(r.pitch).toBeCloseTo(6, 1);
      expect(r.turns).toBeCloseTo(4, 0);
      expect(r.leftHand).toBe(leftHand);
      // every point of the recovered curve lies on the true wire centre line
      const truth = helixPoints({ ...h, turns: 4 });
      const dense = truth.slice(1).flatMap((b, i) => Array.from({ length: 20 }, (_, j) => truth[i].map((v, c) => v + ((b[c] - v) * j) / 20) as Vec3));
      const found = helixPoints(r);
      for (const p of found.slice(10, -10)) expect(Math.min(...dense.map((q) => Math.hypot(...sub(p, q))))).toBeLessThan(0.3);
    });
  }

  it("copes with scan noise", () => {
    const mesh = spring({ origin: [0, 0, 0], axis: [0, 0, 1], radius: 10, pitch: 6, turns: 4 }, 2);
    let seed = 1;
    const noisy = mesh.positions.map((v) => {
      seed = (seed * 48271) % 2147483647;
      return v + (seed / 2147483647 - 0.5) * 0.04;
    });
    const r = detectHelix({ positions: noisy, indices: mesh.indices });
    expect(r.pitch).toBeCloseTo(6, 0);
    expect(r.radius).toBeCloseTo(10, 0);
  });

  it("rejects a plain cylinder", () => {
    const cyl = k.extrude({ frame: { origin: [0, 0, 0], xAxis: [1, 0, 0], yAxis: [0, 1, 0], zAxis: [0, 0, 1] }, profile: { loops: [[{ type: "circle", center: [0, 0], radius: 8 }]] }, distance: 30 });
    expect(() => detectHelix(stlOf(k, cyl))).toThrow();
  });
});
