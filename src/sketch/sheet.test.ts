import { describe, expect, it } from "vitest";
import { OcctKernel } from "../cad/OcctKernel";
import { circle, rect } from "../convert/testShapes";
import { writeDxf } from "./dxf";
import { projectView } from "./projection";
import { buildSheet } from "./sheet";

const WORLD = { origin: [0, 0, 0], xAxis: [1, 0, 0], yAxis: [0, 1, 0], zAxis: [0, 0, 1] } as const;
const frame = { origin: [...WORLD.origin] as [number, number, number], xAxis: [...WORLD.xAxis] as [number, number, number], yAxis: [...WORLD.yAxis] as [number, number, number], zAxis: [...WORLD.zAxis] as [number, number, number] };

describe("A3 drawing sheet", () => {
  it("draws three views with hidden lines and the bolt circle of a flange", async () => {
    const k = await OcctKernel.create();
    const holes = Array.from({ length: 6 }, (_, i) => circle(45 * Math.cos((i * Math.PI) / 3), 45 * Math.sin((i * Math.PI) / 3), 5));
    const disc = k.extrude({ frame, profile: { loops: [circle(0, 0, 60), circle(0, 0, 15), ...holes] }, distance: 12, solid: true });
    const mesh = k.tessellate(disc, { linearDeflection: 0.02, angularDeflectionDeg: 6 });

    const front = projectView(mesh, { u: [1, 0, 0], v: [0, 0, 1], w: [0, -1, 0] });
    expect(front.visible.length).toBeGreaterThan(0);
    expect(front.hidden.length).toBeGreaterThan(0);
    const xs = front.visible.flatMap((c) => c.points.map((p) => p[0]));
    expect(Math.max(...xs) - Math.min(...xs)).toBeCloseTo(120, 0);

    const dxf = writeDxf(buildSheet(mesh, { title: "flange", date: "01/01/2026" }));
    expect(dxf).toContain("6 x %%c10");
    expect(dxf).toContain("PCD %%c90");
    expect(dxf).toContain("FIRST ANGLE PROJECTION");
    expect(dxf).toContain("HIDDEN");
  }, 120000);

  it("closes the outline of a stepped block seen from above", async () => {
    const k = await OcctKernel.create();
    const base = k.extrude({ frame, profile: { loops: [rect(0, 0, 90, 50)] }, distance: 10, solid: true });
    const leg = k.extrude({ frame, profile: { loops: [rect(0, 0, 12, 50)] }, distance: 45, solid: true });
    const mesh = k.tessellate(k.boolean("union", base, leg, { simplify: true }), { linearDeflection: 0.02, angularDeflectionDeg: 6 });
    const top = projectView(mesh, { u: [1, 0, 0], v: [0, 1, 0], w: [0, 0, 1] });
    const length = top.visible.reduce(
      (sum, c) => sum + c.points.reduce((s, p, i) => (i || c.closed ? s + Math.hypot(p[0] - c.points.at(i - 1)![0], p[1] - c.points.at(i - 1)![1]) : s), 0),
      0,
    );
    // outline of 90 x 50 and the edge of the leg across it
    expect(length).toBeCloseTo(2 * (90 + 50) + 50, 0);
  }, 120000);
});
