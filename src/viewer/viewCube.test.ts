import { describe, expect, it } from "vitest";
import { cubeFaces, viewName, viewUp } from "./viewCube";
import type { Vec3 } from "../core/types";

const unit = (v: Vec3): Vec3 => v.map((c) => c / Math.hypot(...v)) as Vec3;

describe("view cube", () => {
  it("shows only the front face when looking from the front", () => {
    const faces = cubeFaces([1, 0, 0], [0, 0, 1], [0, -1, 0]);
    expect(faces.map((f) => f.name)).toEqual(["Front"]);
    expect(faces[0].cells).toHaveLength(9);
    expect(faces[0].center).toEqual([0, -0]);
  });

  it("shows three faces from an isometric eye, sharing the corner direction", () => {
    const right = unit([1, 1, 0]), up = unit([-1, 1, 2]), eye = unit([1, -1, 1]);
    const faces = cubeFaces(right, up, eye);
    expect(faces.map((f) => f.name).sort()).toEqual(["Front", "Right", "Top"]);
    const corner = faces.flatMap((f) => f.cells).filter((c) => c.dir.join() === "1,-1,1");
    expect(corner).toHaveLength(3);
  });

  it("names a direction", () => {
    expect(viewName([0, 0, 1])).toBe("Top");
    expect(viewName([-1, 1, -1])).toBe("Back Left Bottom");
  });

  it("keeps Z up except for top and bottom", () => {
    expect(viewUp([1, -1, 1])).toEqual([0, 0, 1]);
    expect(viewUp([0, 0, 1])).toEqual([0, 1, 0]);
    expect(viewUp([0, 0, -1])).toEqual([0, -1, 0]);
  });
});
