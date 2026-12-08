import { describe, expect, it } from "vitest";
import { ORIGIN_ID, addCircle, addLine, createSketch, deleteEntities, deletePoint, ensureOrigin, getPoint, mergePoints, addPoint } from "./model";

describe("sketch origin", () => {
  it("is added once, fixed at (0, 0)", () => {
    const s = createSketch();
    ensureOrigin(s);
    ensureOrigin(s);
    expect(s.points).toEqual([{ id: ORIGIN_ID, x: 0, y: 0, fixed: true }]);
  });

  it("survives deletes and merges", () => {
    const s = createSketch();
    ensureOrigin(s);
    const c = addCircle(s, ORIGIN_ID, 5);
    const l = addLine(s, ORIGIN_ID, [10, 0]);
    deleteEntities(s, [c, l]);
    deletePoint(s, ORIGIN_ID);
    mergePoints(s, addPoint(s, [0, 0]), ORIGIN_ID);
    expect(getPoint(s, ORIGIN_ID)).toBeDefined();
  });
});
