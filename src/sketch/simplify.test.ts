import { describe, expect, it } from "vitest";
import { simplifyPolyline } from "./simplify";

describe("simplifyPolyline", () => {
  it("drops collinear points and keeps corners", () => {
    const pts = [[0, 0], [1, 0.001], [2, 0], [2, 1], [2, 2]];
    expect(simplifyPolyline(pts)).toEqual([[0, 0], [2, 0], [2, 2]]);
  });
});
