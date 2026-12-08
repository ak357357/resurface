import { beforeAll, describe, expect, it } from "vitest";
import { OcctKernel } from "../cad/OcctKernel";
import { loadOcct } from "../cad/occt/loadOcct";
import type { Frame, Loop2D, Vec2 } from "../core/types";
import { extractProfiles } from "../sketch/profiles";
import { planPart, type PartPlan } from "./partPlan";
import { stlOf } from "./testShapes";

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
    let body: number | undefined;
    for (const s of plan.steps) {
      const { profile } = extractProfiles(s.sketch);
      let tool =
        s.feature.type === "extrude"
          ? k.extrude({ frame: s.frame, profile, distance: s.feature.distance, draftDeg: s.feature.draftDeg })
          : k.revolve({ frame: s.frame, profile, axisOrigin: s.feature.axisOrigin, axisDir: s.feature.axisDir, angleDeg: 360 });
      if (s.pattern)
        tool =
          s.pattern.spacing === undefined
            ? k.circularPattern(tool, s.pattern.axisOrigin, s.pattern.axisDir, s.pattern.count, 360, { fuse: true })
            : k.linearPattern(tool, s.pattern.axisDir, s.pattern.count, s.pattern.spacing, { fuse: true });
      if (s.mirror) body = k.boolean("cut", body!, k.mirror(tool, s.mirror), { simplify: true });
      body = body === undefined ? tool : k.boolean(s.op === "add" ? "union" : "cut", body, tool, { simplify: true });
    }
    lastFaces = k.info(body!).faces;
    return k.info(body!).volume!;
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
