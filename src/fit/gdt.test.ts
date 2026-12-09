import { describe, expect, it } from "vitest";
import { gdtChecks } from "./gdt";
import type { LineDef, PlaneDef } from "../core/types";

const plane = (n: [number, number, number]): PlaneDef => ({ kind: "plane", origin: [0, 0, 0], normal: n });
const axis = (o: [number, number, number], d: [number, number, number]): LineDef => ({ kind: "line", origin: o, direction: d });
const get = (r: ReturnType<typeof gdtChecks>, label: string) => r.find((x) => x.label === label);

describe("gdtChecks", () => {
  it("measures perpendicularity of two planes 0.5° off a right angle", () => {
    const t = (0.5 * Math.PI) / 180;
    const p = gdtChecks({ plane: plane([0, 0, 1]) }, { plane: plane([Math.sin(t), 0, Math.cos(t)]) });
    expect(get(p, "Parallelism")!.value).toBeCloseTo(100 * Math.tan(t), 6);
    const q = gdtChecks({ plane: plane([0, 0, 1]) }, { plane: plane([Math.cos(t), 0, -Math.sin(t)]) });
    expect(get(q, "Perpendicularity")!.value).toBeCloseTo(100 * Math.tan(t), 6);
  });

  it("an axis standing on a plane is a perpendicularity", () => {
    const t = (1 * Math.PI) / 180;
    const r = gdtChecks({ plane: plane([0, 0, 1]) }, { line: axis([0, 0, 0], [Math.sin(t), 0, Math.cos(t)]) });
    expect(get(r, "Perpendicularity")!.value).toBeCloseTo(100 * Math.tan(t), 6);
    const flat = gdtChecks({ plane: plane([0, 0, 1]) }, { line: axis([0, 0, 0], [1, 0, 0]) });
    expect(get(flat, "Parallelism")!.value).toBeCloseTo(0, 9);
  });

  it("coaxiality is twice the largest axis offset at the ends of the fits", () => {
    const a = { line: axis([0, 0, 0], [0, 0, 1]), extent: { hMin: 0, hMax: 20 } };
    const b = { line: axis([0.1, 0, 0], [0, 0, 1]), extent: { hMin: 0, hMax: 20 } };
    expect(get(gdtChecks(a, b), "Coaxiality")!.value).toBeCloseTo(0.2, 9);
    const n = Math.hypot(0.01, 1);
    const tilted = { line: axis([0, 0, 0], [0.01 / n, 0, 1 / n]), extent: { hMin: 0, hMax: 20 } };
    expect(get(gdtChecks(a, tilted), "Coaxiality")!.value).toBeCloseTo(2 * 20 * 0.01 / n, 6);
  });

  it("reports flatness and cylindricity as an upper bound from the fit residual", () => {
    const r = gdtChecks({ plane: plane([0, 0, 1]), maxAbs: 0.02 }, { line: axis([0, 0, 0], [0, 0, 1]), maxAbs: 0.03 });
    expect(get(r, "Flatness A")!.value).toBeCloseTo(0.04, 9);
    expect(get(r, "Cylindricity B")!.value).toBeCloseTo(0.06, 9);
  });
});
