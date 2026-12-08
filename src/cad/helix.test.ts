import { describe, expect, it } from "vitest";
import { helixPoints } from "./helix";

describe("helixPoints", () => {
  it("stays on the radius and climbs pitch × turns", () => {
    const p = helixPoints({ origin: [1, 2, 3], axis: [0, 0, 1], radius: 10, pitch: 5, turns: 4 });
    for (const q of p) expect(Math.hypot(q[0] - 1, q[1] - 2)).toBeCloseTo(10, 9);
    expect(p.at(-1)![2] - p[0][2]).toBeCloseTo(20, 9);
  });

  it("rejects non-positive input", () => {
    expect(() => helixPoints({ origin: [0, 0, 0], axis: [0, 0, 1], radius: 0, pitch: 1, turns: 1 })).toThrow();
  });
});
