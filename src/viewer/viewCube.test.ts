import { describe, expect, it } from "vitest";
import { cubeFaces, insideCell, viewName, viewUp } from "./viewCube";
import type { Vec3 } from "../core/types";

const unit = (v: Vec3): Vec3 => v.map((c) => c / Math.hypot(...v)) as Vec3;
const dot = (a: Vec3, b: Vec3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
/** a far-away camera with the given screen axes */
const far = (right: Vec3, up: Vec3, toEye: Vec3) =>
  cubeFaces(toEye.map((c) => c * 100) as Vec3, (p) => [dot(p, right), -dot(p, up)]);

describe("view cube", () => {
  it("shows only the front face when looking from the front", () => {
    const faces = far([1, 0, 0], [0, 0, 1], [0, -1, 0]);
    expect(faces.map((f) => f.name)).toEqual(["Front"]);
    expect(faces[0].cells).toHaveLength(9);
    expect(faces[0].center).toEqual([0, -0]);
  });

  it("shows three faces from an isometric eye, sharing the corner direction", () => {
    const right = unit([1, 1, 0]), up = unit([-1, 1, 2]), eye = unit([1, -1, 1]);
    const faces = far(right, up, eye);
    expect(faces.map((f) => f.name).sort()).toEqual(["Front", "Right", "Top"]);
    const corner = faces.flatMap((f) => f.cells).filter((c) => c.dir.join() === "1,-1,1");
    expect(corner).toHaveLength(3);
  });

  it("finds the cell under the mouse", () => {
    const cells = far([1, 0, 0], [0, 0, 1], [0, -1, 0])[0].cells;
    const hit = (x: number, y: number) => cells.filter((c) => insideCell(c.points, x, y)).map((c) => c.dir.join());
    expect(hit(0, 0)).toEqual(["0,-1,0"]);
    expect(hit(0.8, -0.8)).toEqual(["1,-1,1"]);
    expect(hit(1.5, 0)).toEqual([]);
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
