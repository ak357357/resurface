import { describe, expect, it } from "vitest";
import { estimateNoise } from "./noise";
import { makeGrid, seededRandom } from "./util/generate";

/** 100 x 100 plate face with 45 000 triangles and Gaussian noise of the given size */
function plate(sigma: number) {
  const mesh = makeGrid(150, 150, 100, 100);
  const random = seededRandom(7);
  for (let i = 2; i < mesh.positions.length; i += 3) mesh.positions[i] += sigma * Math.sqrt(-2 * Math.log(1 - random())) * Math.cos(2 * Math.PI * random());
  return mesh;
}

describe("estimateNoise", () => {
  it("reads the noise of a scan and finds none on a clean one", () => {
    expect(estimateNoise(plate(0))).toBeLessThan(0.002);
    const noisy = estimateNoise(plate(0.03));
    expect(noisy).toBeGreaterThan(0.015);
    expect(noisy).toBeLessThan(0.04);
  });

  it("says nothing about coarse meshes", () => {
    expect(estimateNoise(makeGrid(20, 20, 100, 100, (x, y) => Math.sin(x) + Math.cos(y)))).toBe(0);
  });
});
