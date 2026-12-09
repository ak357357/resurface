import { describe, expect, it } from "vitest";
import type { Vec2 } from "../core/types";
import { writeDxf } from "./dxf";
import { sectionTolerance, fitSections } from "./fitSections";
import { createSketch, type DimensionConstraint } from "./model";
import { extractProfiles } from "./profiles";

const circle = (r: number, n: number, cx = 0, cy = 0): Vec2[] =>
  Array.from({ length: n }, (_, i) => [cx + r * Math.cos((2 * Math.PI * i) / n), cy + r * Math.sin((2 * Math.PI * i) / n)]);

/** Value of the group `code` that follows the entity `type`. */
const groups = (dxf: string, type: string, code: number) => {
  const l = dxf.split("\r\n");
  const out: number[] = [];
  for (let i = l.indexOf("ENTITIES"); i < l.length; i += 1) {
    if (l[i] !== type) continue;
    let j = i + 1;
    while (j < l.length - 1 && l[j] !== String(code) && l[j] !== "0") j += 2;
    if (l[j] === String(code)) out.push(Number(l[j + 1]));
  }
  return out;
};

describe("section to sketch", () => {
  it("fits a plate with a hole and dimensions the circle", () => {
    const plate: Vec2[] = [[0, 0], [60, 0], [60, 40], [0, 40]];
    const s = createSketch();
    const n = fitSections(s, [{ points: plate, closed: true }, { points: circle(8, 90, 30, 20), closed: true }], { tolerance: 0.1, diameters: true });
    expect(n).toBe(5);
    expect(s.entities.filter((e) => e.type === "line")).toHaveLength(4);
    const dims = s.constraints.filter((c): c is DimensionConstraint => c.type === "diameter");
    expect(dims).toHaveLength(1);
    expect(dims[0].value).toBeCloseTo(16, 1);
  });

  it("keeps a noisy bore as one circle, but not a bore with a keyway", () => {
    const noisy = circle(20, 400).map(([x, y], i): Vec2 => {
      const k = 1 + (0.12 * Math.sin((i / 400) * 2 * Math.PI * 5)) / 20;
      return [x * k, y * k];
    });
    const a = createSketch();
    expect(fitSections(a, [{ points: noisy, closed: true }], { tolerance: 0.1 })).toBe(1);
    expect(a.entities[0].type).toBe("circle");
    const keyed = circle(20, 400).map(([x, y]): Vec2 => (y > 0 && Math.abs(x) < 3 ? [x, 23] : [x, y]));
    const b = createSketch();
    expect(fitSections(b, [{ points: keyed, closed: true }], { tolerance: 0.1 })).toBeGreaterThan(1);
  });

  it("ignores specks of noise", () => {
    const s = createSketch();
    expect(fitSections(s, [{ points: circle(0.05, 8), closed: true }], { tolerance: 0.1 })).toBe(0);
  });

  it("writes lines, circles and arcs to DXF", () => {
    // a slot: two lines and two half circles
    const slot: Vec2[] = [];
    for (let i = 0; i <= 40; i++) slot.push([20 + 5 * Math.cos(-Math.PI / 2 + (Math.PI * i) / 40), 5 * Math.sin(-Math.PI / 2 + (Math.PI * i) / 40)]);
    for (let i = 0; i <= 40; i++) slot.push([-20 + 5 * Math.cos(Math.PI / 2 + (Math.PI * i) / 40), 5 * Math.sin(Math.PI / 2 + (Math.PI * i) / 40)]);
    const s = createSketch();
    fitSections(s, [{ points: slot, closed: true }, { points: circle(3, 60), closed: true }], { tolerance: 0.05 });
    const { profile, openWires } = extractProfiles(s);
    expect(openWires).toHaveLength(0);
    const dxf = writeDxf([{ name: "Section 1", segments: profile.loops.flat() }]);
    expect(dxf).toContain("Section_1");
    expect(groups(dxf, "LINE", 10)).toHaveLength(2);
    expect(groups(dxf, "CIRCLE", 40)).toEqual([expect.closeTo(3, 1)]);
    const radii = groups(dxf, "ARC", 40);
    expect(radii).toHaveLength(2);
    for (const r of radii) expect(r).toBeCloseTo(5, 1);
    // each half circle sweeps 180° counter-clockwise
    const a0 = groups(dxf, "ARC", 50), a1 = groups(dxf, "ARC", 51);
    a0.forEach((a, i) => expect((a1[i] - a + 360) % 360).toBeCloseTo(180, 0));
    expect(dxf.endsWith("0\r\nEOF\r\n")).toBe(true);
  });
});

describe("sectionTolerance", () => {
  it("is 0.1 on a clean scan, five times the noise on a rough one, never above 0.5", () => {
    expect(sectionTolerance(0)).toBe(0.1);
    expect(sectionTolerance(0.012)).toBe(0.1);
    expect(sectionTolerance(0.033)).toBe(0.15);
    expect(sectionTolerance(0.043)).toBe(0.2);
    expect(sectionTolerance(0.3)).toBe(0.5);
  });
});
