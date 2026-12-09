import { describe, expect, it } from "vitest";
import { deviationStats, greyBeyond, percent } from "./stats";

describe("deviation statistics", () => {
  it("counts the points beyond the max distance too", () => {
    const values = Float32Array.from([0, 0.05, -0.05, 9.99]);
    const s = deviationStats(values, 0.1, 2)!;
    expect(s.within).toBe(0.75);
    expect(s.beyond).toBe(0.25);
    expect(s.max).toBeCloseTo(9.99, 5);
    expect(s.rms).toBeCloseTo(4.995, 3);
    expect(s.count).toBe(4);
    // only the colouring drops them
    expect(Array.from(greyBeyond(values, 2), Number.isNaN)).toEqual([false, false, false, true]);
    expect(values[3]).toBeCloseTo(9.99, 5);
  });

  it("does not round a few bad points away", () => {
    expect(percent(0.0004)).toBe("< 0.1 %");
    expect(percent(0.9996)).toBe("99.9 %");
    expect(percent(0.75)).toBe("75.0 %");
    expect(percent(0)).toBe("0.0 %");
  });
});
