import { describe, expect, it } from "vitest";
import { findVolumeErrors } from "./volumeErrors";

/** n x n grid of unit squares in the XY plane */
function grid(n: number) {
  const positions: number[] = [];
  for (let j = 0; j <= n; j++) for (let i = 0; i <= n; i++) positions.push(i, j, 0);
  const indices: number[] = [];
  const v = (i: number, j: number) => j * (n + 1) + i;
  for (let j = 0; j < n; j++)
    for (let i = 0; i < n; i++) indices.push(v(i, j), v(i + 1, j), v(i + 1, j + 1), v(i, j), v(i + 1, j + 1), v(i, j + 1));
  return { positions, indices, n };
}

describe("findVolumeErrors", () => {
  it("separates an extra patch from a missing one and sizes them", () => {
    const { positions, indices, n } = grid(10);
    const values = new Float32Array((n + 1) ** 2);
    const at = (i: number, j: number) => j * (n + 1) + i;
    for (let j = 0; j <= 3; j++) for (let i = 0; i <= 3; i++) values[at(i, j)] = 0.5; // 3 x 3 mm patch, 0.5 mm high
    for (let j = 7; j <= 10; j++) for (let i = 7; i <= 10; i++) values[at(i, j)] = -0.2;
    values[at(5, 5)] = 0.05; // within tolerance
    const r = findVolumeErrors(positions, indices, values, 0.1);
    expect(r.map((x) => x.kind)).toEqual(["extra", "missing"]);
    expect(r[0].area).toBeCloseTo(9, 6);
    expect(r[0].volume).toBeCloseTo(4.5, 6);
    expect(r[1].volume).toBeCloseTo(1.8, 6);
    expect(r[0].center[0]).toBeCloseTo(1.5, 6);
  });

  it("ignores small patches and points without a value", () => {
    const { positions, indices, n } = grid(4);
    const values = new Float32Array((n + 1) ** 2).fill(NaN);
    values[0] = values[1] = values[n + 1] = values[n + 2] = 1;
    expect(findVolumeErrors(positions, indices, values, 0.1)).toHaveLength(1);
    expect(findVolumeErrors(positions, indices, values, 0.1, 5)).toHaveLength(0);
  });
});
