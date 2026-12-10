import { build } from "./testBuild";
import { beforeAll, describe, expect, it } from "vitest";
import { OcctKernel } from "../cad/OcctKernel";
import { loadOcct } from "../cad/occt/loadOcct";
import type { Frame, Loop2D, Vec2 } from "../core/types";
import { planPart, type PartPlan } from "./partPlan";
import { stlOf, TEST_SHAPES } from "./testShapes";
import { planFeatures } from "./featurePlan";
import { findSideHoles, plugSideHoles, sideHoleSteps } from "./sideHoles";

const XY = (z: number): Frame => ({ origin: [0, 0, z], xAxis: [1, 0, 0], yAxis: [0, 1, 0], zAxis: [0, 0, 1] });
const circle = (x: number, y: number, r: number): Loop2D => [{ type: "circle", center: [x, y], radius: r }];
const poly = (pts: Vec2[]): Loop2D => pts.map((a, i) => ({ type: "line", a, b: pts[(i + 1) % pts.length] }));

describe("planPart", () => {
  let k: OcctKernel;
  let lastFaces = 0;
  beforeAll(async () => {
    k = new OcctKernel(await loadOcct());
  }, 60000);

  function rebuild(plan: PartPlan): number {
    const body = build(k, plan);
    lastFaces = k.info(body).faces;
    return k.info(body).volume!;
  }
  const check = (part: number, type: PartPlan["type"]) => {
    const plan = planPart(stlOf(k, part, 0.02, 6));
    expect(plan.type).toBe(type);
    const truth = k.info(part).volume!;
    expect(Math.abs(rebuild(plan) - truth) / truth).toBeLessThan(0.01);
    return plan;
  };

  it("rebuilds a stepped shaft as one revolve", () => {
    const a = k.extrude({ frame: XY(0), profile: { loops: [circle(5, 7, 20), circle(5, 7, 6)] }, distance: 15 });
    const b = k.extrude({ frame: XY(15), profile: { loops: [circle(5, 7, 12), circle(5, 7, 6)] }, distance: 40 });
    const plan = check(k.boolean("union", a, b, { simplify: true }), "revolve");
    expect(plan.steps).toHaveLength(1);
  }, 60000);

  it("treats a bracket as an extrusion", () => {
    check(k.extrude({ frame: XY(0), profile: { loops: [poly([[0, 0], [60, 0], [60, 10], [10, 10], [10, 40], [0, 40]])] }, distance: 25 }), "extrude");
  }, 60000);

  it("cuts a hole through a wall as one side hole, not a staircase of slabs", () => {
    const block = k.extrude({ frame: XY(0), profile: { loops: [poly([[0, 0], [60, 0], [60, 15], [25, 15], [25, 40], [0, 40]])] }, distance: 30 });
    const across: Frame = { origin: [43, -5, 15], xAxis: [1, 0, 0], yAxis: [0, 0, 1], zAxis: [0, 1, 0] };
    const hole = k.extrude({ frame: across, profile: { loops: [circle(0, 0, 5)] }, distance: 30 });
    const part = k.boolean("cut", block, hole);
    check(part, "extrude"); // whichever axis the planner picks, the rebuild stays within 1 %
    // with Z as the extrude axis the Y hole is a side hole: found once, plugged, then cut back as one step
    const mesh = stlOf(k, part, 0.02, 6);
    const side = findSideHoles(mesh, [0, 0, 1]);
    expect(side).toHaveLength(1);
    const steps = sideHoleSteps(mesh, side);
    expect(steps).toHaveLength(1);
    expect(steps[0].name).toMatch(/side hole/);
    expect(Math.abs(Math.abs(steps[0].frame.zAxis[1]) - 1)).toBeLessThan(0.01);
    const Z: [number, number, number] = [0, 0, 1];
    expect(planFeatures(plugSideHoles(mesh, side), Z).levels.length).toBeLessThan(planFeatures(mesh, Z).levels.length);
  }, 120000);

  it("cuts the countersink of a hole as a cone", () => {
    const part = TEST_SHAPES.countersink(k);
    const plan = check(part, "extrude");
    expect(plan.steps.filter((st) => /countersink/.test(st.name))).toHaveLength(1);
    expect(plan.countersinks).toBe(0);
  }, 120000);

  it("finds the chamfer round the top edge of a plate and rebuilds it", () => {
    const plate = k.extrude({ frame: XY(0), profile: { loops: [poly([[0, 0], [60, 0], [60, 40], [0, 40]])] }, distance: 12 });
    const edges = k.tessellate(plate, { linearDeflection: 0.05, angularDeflectionDeg: 10 }).edges
      .filter((e) => e.points.length >= 6 && Array.from({ length: e.points.length / 3 }, (_, i) => e.points[3 * i + 2]).every((z) => Math.abs(z - 12) < 1e-3))
      .map((e) => e.id);
    expect(edges).toHaveLength(4);
    const part = k.chamfer(plate, edges, 1.5);
    const plan = check(part, "extrude");
    // the plate is planned along X, so the chamfer shows on both end faces
    expect(plan.chamfers!.length).toBeGreaterThan(0);
    for (const c of plan.chamfers!) expect(Math.abs(c.distance - 1.5)).toBeLessThan(0.25);
    // the two end chamfers are 0.3 % of the volume: rebuilt with them the error is far smaller
    expect(Math.abs(rebuild(plan) - k.info(part).volume!) / k.info(part).volume!).toBeLessThan(0.0012);
  }, 120000);

  it("sees no chamfer on a plain plate", () => {
    const plan = planPart(stlOf(k, k.extrude({ frame: XY(0), profile: { loops: [poly([[0, 0], [60, 0], [60, 40], [0, 40]])] }, distance: 12 }), 0.02, 6));
    expect(plan.chamfers ?? []).toHaveLength(0);
  }, 120000);

  it("patterns a row of holes", () => {
    const holes = [0, 1, 2, 3].map((i) => circle(15 + 20 * i, 20, 4));
    const plan = check(k.extrude({ frame: XY(0), profile: { loops: [poly([[0, 0], [90, 0], [90, 40], [0, 40]]), ...holes] }, distance: 10 }), "extrude");
    const row = plan.steps.find((s) => s.pattern);
    expect(row?.pattern).toMatchObject({ count: 4, spacing: 20 });
  }, 60000);

  it("mirrors pairs of holes about the middle of the part", () => {
    const holes = [[20, 40], [80, 40], [30, 12], [70, 12]].map(([x, y]) => circle(x, y, 4));
    const plan = check(k.extrude({ frame: XY(0), profile: { loops: [poly([[0, 0], [100, 0], [100, 55], [0, 55]]), ...holes] }, distance: 10 }), "extrude");
    expect(plan.steps.filter((s) => s.mirror)).toHaveLength(1);
  }, 60000);

  it("builds a crankshaft level by level along its axis", () => {
    let z = 0;
    let part: number | undefined;
    const level = (loop: Loop2D, length: number) => {
      const s = k.extrude({ frame: XY(z), profile: { loops: [loop] }, distance: length });
      part = part === undefined ? s : k.boolean("union", part, s, { simplify: true });
      z += length;
    };
    for (const side of [1, -1, -1, 1]) {
      const web = poly([[-20, -20 * side], [20, -20 * side], [20, 40 * side], [-20, 40 * side]]);
      level(circle(0, 0, 18), 20);
      level(web, 10);
      level(circle(0, 22 * side, 14), 20);
      level(web, 10);
    }
    level(circle(0, 0, 18), 20);
    const plan = check(part!, "extrude");
    expect(plan.steps.length).toBeGreaterThanOrEqual(17);
  }, 120000);

  it("makes a bolt flange from a revolve and one patterned hole", () => {
    const bolts = [0, 1, 2, 3, 4, 5].map((i) => circle(30 * Math.cos((i * Math.PI) / 3), 30 * Math.sin((i * Math.PI) / 3), 4));
    const disc = k.extrude({ frame: XY(0), profile: { loops: [circle(0, 0, 45), circle(0, 0, 10), ...bolts] }, distance: 10 });
    const boss = k.extrude({ frame: XY(10), profile: { loops: [circle(0, 0, 20), circle(0, 0, 10)] }, distance: 15 });
    const plan = check(k.boolean("union", disc, boss, { simplify: true }), "mixed");
    expect(plan.steps.map((s) => s.pattern?.count)).toEqual([undefined, 6]);
    // through holes: the cut runs past both faces of the flange, leaving no skin
    expect((plan.steps[1].feature as { distance: number }).distance).toBeGreaterThan(10.5);
  }, 60000);

  it("cuts one tooth gap of a toothed wheel and patterns it", () => {
    const N = 24;
    const outline: Vec2[] = [];
    for (let i = 0; i < N; i++)
      for (const [f, r] of [[0, 40], [0.35, 40], [0.5, 36], [0.85, 36]]) {
        const a = ((i + f) / N) * 2 * Math.PI;
        outline.push([r * Math.cos(a), r * Math.sin(a)]);
      }
    const plan = check(k.extrude({ frame: XY(0), profile: { loops: [poly(outline), circle(0, 0, 8)] }, distance: 12 }), "mixed");
    expect(plan.teeth).toBe(N);
    expect(plan.steps).toHaveLength(2);
  }, 60000);
});
