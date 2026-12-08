import { describe, expect, it } from "vitest";
import { addCircle, addConstraint, addRectangle, createSketch, measure } from "./model";
import { roundDimensions, roundTo } from "./roundDims";
import { solveSketch } from "./solver";

describe("roundDimensions", () => {
  it("rounds to the step", () => {
    expect(roundTo(24.97, 0.5)).toBe(25);
    expect(roundTo(7.04, 0.1)).toBe(7);
    expect(roundTo(0.02, 0.5)).toBe(0.5);
  });

  it("rounds dimensions and circle sizes, and the geometry follows", () => {
    const s = createSketch();
    const r = addRectangle(s, [0, 0], [24.97, 10.04]);
    addConstraint(s, { type: "distance", refs: [r.lines[0]] });
    const c = addCircle(s, [10, 5], 2.98);
    expect(roundDimensions(s, 0.5).changed).toBe(2);
    const out = solveSketch(s, {});
    expect(out.status).toBe("ok");
    expect(measure(out.sketch, { type: "distance", refs: [r.lines[0]] })).toBeCloseTo(25, 5);
    expect(measure(out.sketch, { type: "diameter", refs: [c] })).toBeCloseTo(6, 5);
  });
});
