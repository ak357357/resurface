import { describe, expect, it } from "vitest";
import type { Segment2D, Vec2 } from "../core/types";
import { drawSketch } from "./drawing";
import { writeDxf } from "./dxf";

const rect = (w: number, h: number): Segment2D[] => {
  const p: Vec2[] = [[0, 0], [w, 0], [w, h], [0, h]];
  return p.map((a, i) => ({ type: "line", a, b: p[(i + 1) % 4] }));
};
const hole = (x: number, y: number, radius: number): Segment2D => ({ type: "circle", center: [x, y], radius });

describe("dimensioned drawing", () => {
  const view = drawSketch([...rect(100, 60), hole(20, 30, 5), hole(80, 30, 5)])!;
  const linear = view.dimensions.flatMap((d) => (d.kind === "linear" ? [{ axis: d.axis, value: Math.abs(d.p2[d.axis] - d.p1[d.axis]), line: d.line }] : []));

  it("gives overall size, hole sizes and hole positions", () => {
    expect(linear.filter((d) => d.axis === 0).map((d) => d.value)).toEqual([20, 80, 100]);
    expect(linear.filter((d) => d.axis === 1).map((d) => d.value)).toEqual([30, 60]);
    expect(view.dimensions.filter((d) => d.kind === "diameter")).toHaveLength(2);
    expect(view.centreLines).toHaveLength(4);
  });

  it("dimensions a bore with a keyway and measures from it when it is central", () => {
    const a = (deg: number): Vec2 => [50 + 10 * Math.cos((deg * Math.PI) / 180), 30 + 10 * Math.sin((deg * Math.PI) / 180)];
    const bore: Segment2D = { type: "arc", start: a(105), mid: a(270), end: a(75) };
    const keyed = drawSketch([...rect(100, 60), bore, hole(20, 30, 5)])!;
    const diameters = keyed.dimensions.flatMap((d) => (d.kind === "diameter" ? [Math.round(2 * d.radius)] : []));
    expect(diameters.sort((x, y) => x - y)).toEqual([10, 20]);
    const across = keyed.dimensions.flatMap((d) => (d.kind === "linear" && d.axis === 0 ? [Math.round(Math.abs(d.p2[0] - d.p1[0]))] : []));
    expect(across).toEqual([30, 100]); // hole to bore centre, then overall
  });

  it("stacks dimension lines outwards without overlap", () => {
    const lines = linear.filter((d) => d.axis === 0).map((d) => d.line);
    expect(lines[0]).toBeLessThan(0);
    expect(lines[1]).toBeLessThan(lines[0]);
    expect(lines[2]).toBeLessThan(lines[1]);
  });

  it("writes real DXF dimensions with their blocks", () => {
    const dxf = writeDxf([{ name: "View", segments: rect(100, 60), drawing: view }]).split("\r\n");
    const count = (name: string) => dxf.filter((l) => l === name).length;
    expect(count("DIMENSION")).toBe(view.dimensions.length);
    expect(count("BLOCK")).toBe(view.dimensions.length);
    expect(count("ENDBLK")).toBe(view.dimensions.length);
    expect(dxf).toContain("%%c10");
    expect(dxf).toContain("100");
  });
});
