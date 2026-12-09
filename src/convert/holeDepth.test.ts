import { beforeAll, describe, expect, it } from "vitest";
import { OcctKernel } from "../cad/OcctKernel";
import { loadOcct } from "../cad/occt/loadOcct";
import type { ShapeId } from "../cad/kernelTypes";
import type { MeshData } from "../core/types";
import { WORLD_FRAME } from "../core/vec";
import { holeCsv } from "../tools/holeTable";
import { detectHoles, findBoltCircles, holeNote, type Hole } from "./holes";
import { planPart } from "./partPlan";
import { build } from "./testBuild";
import { circle, rect, stlOf, TEST_SHAPES } from "./testShapes";

/** 120 x 80 x 15 plate: four counterbored holes (6.6 through, 11 x 6.5 deep) and one 8 mm blind hole, 9 deep */
function plate(k: OcctKernel): ShapeId {
  let body = k.extrude({ frame: WORLD_FRAME, profile: { loops: [rect(-60, -40, 60, 40)] }, distance: 15, solid: true });
  const drill = (x: number, y: number, r: number, from: number) =>
    (body = k.boolean("cut", body, k.extrude({ frame: { ...WORLD_FRAME, origin: [0, 0, from] }, profile: { loops: [circle(x, y, r)] }, distance: 16 - from, solid: true })));
  for (const x of [-45, 45])
    for (const y of [-25, 25]) {
      drill(x, y, 3.3, -1);
      drill(x, y, 5.5, 8.5);
    }
  drill(0, 0, 4, 6);
  return body;
}

describe("holes of a plate", () => {
  let k: OcctKernel, mesh: MeshData, holes: Hole[];
  beforeAll(async () => {
    k = new OcctKernel(await loadOcct());
    mesh = stlOf(k, plate(k), 0.02, 6);
    holes = detectHoles(mesh);
  }, 120000);

  it("measures a blind hole to its floor", () => {
    const blind = holes.filter((h) => Math.abs(h.diameter - 8) < 0.1);
    expect(blind).toHaveLength(1);
    expect(Math.abs(blind[0].depth - 9)).toBeLessThan(0.1);
  });

  it("notes the counterbore on each small hole and keeps both rows", () => {
    const small = holes.filter((h) => Math.abs(h.diameter - 6.6) < 0.1);
    expect(small).toHaveLength(4);
    for (const h of small) expect(holeNote(h)).toBe("C'bore Ø11 × 6.5 deep");
    const wide = holes.filter((h) => Math.abs(h.diameter - 11) < 0.1);
    expect(wide).toHaveLength(4);
    for (const h of [...wide, ...holes.filter((o) => Math.abs(o.diameter - 8) < 0.1)]) expect(holeNote(h)).toBe("");
  });

  it("does not call the corners of a rectangle a bolt circle", () => {
    expect(findBoltCircles(holes)).toEqual([]);
  });

  it("cuts the blind hole to its floor in the tree", () => {
    const body = build(k, planPart(mesh));
    // the cut face at the bottom of the blind hole
    const t = k.tessellate(body, { linearDeflection: 0.02, angularDeflectionDeg: 6 });
    let floor = Infinity;
    for (let i = 0; i < t.positions.length; i += 3)
      if (Math.abs(Math.hypot(t.positions[i], t.positions[i + 1]) - 4) < 0.05) floor = Math.min(floor, t.positions[i + 2]);
    expect(Math.abs(floor - 6)).toBeLessThan(0.1);
  }, 120000);
});

describe("countersinks", () => {
  it("notes the countersink of a hole instead of losing it", async () => {
    const k = await OcctKernel.create();
    const mesh = stlOf(k, TEST_SHAPES.countersink(k), 0.02, 6);
    const holes = detectHoles(mesh);
    expect(holes).toHaveLength(1);
    const [h] = holes;
    expect(Math.abs(h.diameter - 8)).toBeLessThan(0.1);
    expect(Math.abs(h.countersink!.diameter - 16)).toBeLessThan(0.3);
    expect(Math.abs(h.countersink!.angleDeg - 90)).toBeLessThan(3);
    expect(holeNote(h)).toMatch(/^C'sink Ø1[56](\.\d)? × (8[789]|9[0123])°$/);
    expect(holeCsv(holes, [])).toContain("Note");
    expect(holeCsv(holes, [])).toContain(holeNote(h));
    expect(planPart(mesh).countersinks).toBe(1);
  }, 120000);

  it("finds none on plain and counterbored holes or a rounded edge", async () => {
    const k = await OcctKernel.create();
    const body = plate(k);
    expect(detectHoles(stlOf(k, body, 0.02, 6)).filter((h) => h.countersink)).toEqual([]);
    expect(planPart(stlOf(k, body, 0.02, 6)).countersinks).toBe(0);
    expect(detectHoles(stlOf(k, TEST_SHAPES.boss(k), 0.02, 6)).filter((h) => h.countersink)).toEqual([]);
  }, 120000);
});
