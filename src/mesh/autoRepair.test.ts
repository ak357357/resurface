import { describe, expect, it } from "vitest";
import { autoRepair, largeQuestion, repairSummary } from "./autoRepair";
import { deleteTriangles, flipNormals } from "./repair";
import { makeIcosphere } from "./util/generate";

describe("autoRepair", () => {
  it("closes holes and turns normals outward", () => {
    const sphere = makeIcosphere(20, 3);
    const mask = new Uint8Array(sphere.indices.length / 3);
    for (const t of [0, 1, 2, 3, 500, 900]) mask[t] = 1;
    const r = autoRepair(flipNormals(deleteTriangles(sphere, mask)));
    expect(r.holesFound).toBeGreaterThan(0);
    expect(r.holesLeft).toBe(0);
    const { positions: P, indices: I } = r.mesh;
    let vol = 0;
    for (let t = 0; t < I.length; t += 3) {
      const [a, b, c] = [3 * I[t], 3 * I[t + 1], 3 * I[t + 2]];
      vol += P[a] * (P[b + 1] * P[c + 2] - P[b + 2] * P[c + 1]) - P[a + 1] * (P[b] * P[c + 2] - P[b + 2] * P[c]) + P[a + 2] * (P[b] * P[c + 1] - P[b + 1] * P[c]);
    }
    expect(vol / 6).toBeGreaterThan(0);
  });

  it("welds a triangle soup into a closed mesh", () => {
    const sphere = makeIcosphere(20, 2);
    const positions = new Float32Array(sphere.indices.length * 3);
    sphere.indices.forEach((v, i) => positions.set(sphere.positions.subarray(3 * v, 3 * v + 3), 3 * i));
    const r = autoRepair({ positions, indices: Uint32Array.from(sphere.indices, (_, i) => i) });
    expect(r.holesLeft).toBe(0);
  });

  it("asks before closing large openings such as the two ends of a bore", () => {
    // open tube, 35 mm across and 30 long, with a few triangles missing from its wall
    const around = 64, up = 24, positions: number[] = [], indices: number[] = [];
    for (let j = 0; j <= up; j++)
      for (let i = 0; i < around; i++) {
        const a = (2 * Math.PI * i) / around;
        positions.push(17.5 * Math.cos(a), 17.5 * Math.sin(a), (30 * j) / up);
      }
    for (let j = 0; j < up; j++)
      for (let i = 0; i < around; i++) {
        const a = j * around + i, b = j * around + ((i + 1) % around);
        indices.push(a, b, b + around, a, b + around, a + around);
      }
    const mask = new Uint8Array(indices.length / 3);
    for (const t of [500, 1200, 2000]) mask[t] = 1;
    const tube = deleteTriangles({ positions: Float32Array.from(positions), indices: Uint32Array.from(indices) }, mask);

    const careful = autoRepair(tube);
    expect(careful.holesFound).toBe(5);
    expect(careful.holesFilled).toBe(3);
    expect(careful.large).toHaveLength(2);
    expect(careful.large[0]).toBeCloseTo(35, 0);
    expect(careful.holesLeft).toBe(2);
    expect(careful.largestClosed).toBeLessThan(4);
    expect(repairSummary(careful)).toContain("2 left open");
    expect(repairSummary(careful)).not.toContain("no open edges");
    expect(largeQuestion(careful.large)).toContain("2 large openings found (about Ø35, Ø35)");

    const all = autoRepair(tube, { closeLarge: true });
    expect(all.holesLeft).toBe(0);
    expect(all.largestClosed).toBeCloseTo(35, 0);
    expect(repairSummary(all)).toContain("largest about Ø35");
  });
});
