import { describe, expect, it } from "vitest";
import { autoRepair } from "./autoRepair";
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
});
