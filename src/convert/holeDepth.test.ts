import { beforeAll, describe, expect, it } from "vitest";
import { OcctKernel } from "../cad/OcctKernel";
import { loadOcct } from "../cad/occt/loadOcct";
import type { ShapeId } from "../cad/kernelTypes";
import type { MeshData } from "../core/types";
import { WORLD_FRAME } from "../core/vec";
import { holeCsv } from "../tools/holeTable";
import { checkModel } from "./checkModel";
import { planFeatures } from "./featurePlan";
import { detectHoles, findBoltCircles, holeNote, planHoles, type Hole } from "./holes";
import { planPart } from "./partPlan";
import { build } from "./testBuild";
import { circle, noisy, rect, refine, stlOf, TEST_SHAPES } from "./testShapes";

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
    // the tree cuts the cone itself now, so nothing is left unmodelled
    const plan = planPart(mesh);
    expect(plan.countersinks).toBe(0);
    expect(plan.steps.filter((st) => /countersink/.test(st.name))).toHaveLength(1);
  }, 120000);

  it("reads the drill size when the countersink reaches past the middle of a thin plate", async () => {
    const k = await OcctKernel.create();
    // 6 mm plate, 8 mm hole, 90 degree countersink 16 mm across: the cone is 4 mm deep
    const plate = k.extrude({ frame: WORLD_FRAME, profile: { loops: [rect(-20, -20, 20, 20)] }, distance: 6, solid: true });
    // drill and cone turned as one cutter, in the X-Z plane
    const profile: [number, number][] = [[0, -1], [4, -1], [4, 2], [9, 7], [0, 7]];
    const cutter = k.revolve({
      frame: { origin: [0, 0, 0], xAxis: [1, 0, 0], yAxis: [0, 0, 1], zAxis: [0, -1, 0] },
      profile: { loops: [profile.map((a, i) => ({ type: "line" as const, a, b: profile[(i + 1) % profile.length] }))] },
      axisOrigin: [0, 0, 0],
      axisDir: [0, 0, 1],
      angleDeg: 360,
      solid: true,
    });
    const holes = detectHoles(stlOf(k, k.boolean("cut", plate, cutter), 0.02, 6));
    expect(holes).toHaveLength(1);
    expect(Math.abs(holes[0].diameter - 8)).toBeLessThan(0.15);
    expect(Math.abs(holes[0].countersink!.diameter - 16)).toBeLessThan(0.3);
  }, 120000);

  it("finds none on plain and counterbored holes or a rounded edge", async () => {
    const k = await OcctKernel.create();
    const body = plate(k);
    expect(detectHoles(stlOf(k, body, 0.02, 6)).filter((h) => h.countersink)).toEqual([]);
    expect(planPart(stlOf(k, body, 0.02, 6)).countersinks).toBe(0);
    expect(detectHoles(stlOf(k, TEST_SHAPES.boss(k), 0.02, 6)).filter((h) => h.countersink)).toEqual([]);
  }, 120000);
});

describe("heights of a noisy scan", () => {
  const check = (plan: ReturnType<typeof planFeatures>) => {
    expect(Math.abs(plan.levels[0].from)).toBeLessThan(0.05);
    expect(Math.abs(plan.levels[plan.levels.length - 1].to - 15)).toBeLessThan(0.05);
    const depth = (d: number) => planHoles(plan).filter((h) => Math.abs(h.diameter - d) < 0.2).map((h) => h.depth);
    expect(depth(11)).toHaveLength(4);
    expect(depth(6.6)).toHaveLength(4);
    for (const v of depth(11)) expect(Math.abs(v - 6.5)).toBeLessThan(0.1);
    for (const v of depth(6.6)) expect(Math.abs(v - 8.5)).toBeLessThan(0.1);
  };

  it("come from the flat faces, not from the noise peaks", async () => {
    const k = await OcctKernel.create();
    const scan = noisy(refine(stlOf(k, plate(k), 0.02, 6), 4), 0.03);
    // the axis is given: noise on the thin triangles of this mesh makes the automatic choice unfair
    check(planFeatures(scan, [0, 0, 1]));
  }, 120000);

  it("ignore single peaks, and the cuts still break through", async () => {
    const k = await OcctKernel.create();
    const scan = refine(stlOf(k, plate(k), 0.02, 6), 4);
    const P = scan.positions;
    for (let v = 0, n = 0; v < P.length / 3; v++) {
      const top = Math.abs(P[3 * v + 2] - 15) < 1e-3, bottom = Math.abs(P[3 * v + 2]) < 1e-3;
      // points well inside the flat faces
      if ((top || bottom) && Math.abs(P[3 * v]) < 30 && Math.abs(P[3 * v]) > 10 && Math.abs(P[3 * v + 1]) < 15 && n++ % 7 === 0) P[3 * v + 2] += top ? 0.22 : -0.12;
    }
    const plan = planFeatures(scan);
    check(plan);
    const body = build(k, planPart(scan));
    expect(k.info(body).solids).toBe(1);
    const { min, max } = k.info(body).bbox;
    expect(max[2] - min[2]).toBeCloseTo(15, 1);
    expect(checkModel(scan, k.tessellate(body, { linearDeflection: 0.05, angularDeflectionDeg: 10 })).bad).toBe(false);
  }, 120000);

  it("keeps the tip of a domed end", async () => {
    const k = await OcctKernel.create();
    const plan = planFeatures(stlOf(k, TEST_SHAPES.turned(k), 0.01, 4), [0, 0, 1]);
    expect(plan.levels[plan.levels.length - 1].to).toBeCloseTo(48, 2);
  }, 120000);
});
