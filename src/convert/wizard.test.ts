import { beforeAll, describe, expect, it } from "vitest";
import { OcctKernel } from "../cad/OcctKernel";
import { loadOcct } from "../cad/occt/loadOcct";
import type { Frame, MeshData, Vec3 } from "../core/types";
import { extractProfiles } from "../sketch/profiles";
import { circle, rect, stlOf } from "./testShapes";
import { centresOf, extrudeFromFace, filletEdges, fitFilletRegion, regionOf, revolveFromRegion, type WizardResult } from "./wizard";

const XY = (z: number): Frame => ({ origin: [0, 0, z], xAxis: [1, 0, 0], yAxis: [0, 1, 0], zAxis: [0, 0, 1] });

describe("feature wizards", () => {
  let k: OcctKernel;
  beforeAll(async () => {
    k = new OcctKernel(await loadOcct());
  }, 60000);

  /** triangles picked by centre and normal, as a brush selection would */
  function select(mesh: MeshData, pick: (c: Vec3, n: Vec3) => boolean) {
    const P = mesh.positions, I = mesh.indices;
    const mask = new Uint8Array(I.length / 3);
    for (let t = 0; t < mask.length; t++) {
      const [a, b, c] = [0, 1, 2].map((j) => [0, 1, 2].map((d) => P[3 * I[3 * t + j] + d]));
      const u = b.map((v, d) => v - a[d]), w = c.map((v, d) => v - a[d]);
      const n = [u[1] * w[2] - u[2] * w[1], u[2] * w[0] - u[0] * w[2], u[0] * w[1] - u[1] * w[0]];
      const l = Math.hypot(...n) || 1;
      mask[t] = pick(a.map((v, d) => (v + b[d] + c[d]) / 3) as Vec3, n.map((v) => v / l) as Vec3) ? 1 : 0;
    }
    return regionOf(mesh, mask);
  }

  function shapeOf(r: WizardResult): number {
    const { profile } = extractProfiles(r.sketch);
    return r.feature.type === "extrude"
      ? k.extrude({ frame: r.frame, profile, distance: r.feature.distance, draftDeg: r.feature.draftDeg })
      : k.revolve({ frame: r.frame, profile, axisOrigin: r.feature.axisOrigin, axisDir: r.feature.axisDir, angleDeg: 360 });
  }
  const volume = (r: WizardResult) => k.info(shapeOf(r)).volume!;

  const plate = () => k.extrude({ frame: XY(0), profile: { loops: [rect(0, 0, 80, 50)] }, distance: 10 });

  it("measures a straight fillet", () => {
    const box = plate();
    const edges = k.tessellate(box, { linearDeflection: 0.1, angularDeflectionDeg: 10 }).edges;
    const top = edges.find((e) => Math.abs(e.points[1]) < 1e-3 && Math.abs(e.points[2] - 10) < 1e-3 && Math.abs(e.points[e.points.length - 2]) < 1e-3 && Math.abs(e.points[e.points.length - 1] - 10) < 1e-3)!;
    const mesh = stlOf(k, k.fillet(box, [top.id], 4), 0.01, 3);
    const fit = fitFilletRegion(select(mesh, (_, n) => n[1] < -0.05 && n[2] > 0.05));
    expect(fit.radius).toBeCloseTo(4, 1);
    expect(fit.kind).toBe("straight");
    // the radius goes back onto the matching sharp edge of a rebuilt body
    const region = select(mesh, (_, n) => n[1] < -0.05 && n[2] > 0.05);
    expect(filletEdges(edges, centresOf(region), 4)).toEqual([top.id]);
  }, 60000);

  it("measures a fillet around a boss", () => {
    const boss = k.extrude({ frame: XY(10), profile: { loops: [circle(40, 25, 12)] }, distance: 15 });
    const part = k.boolean("union", plate(), boss, { simplify: true });
    const edges = k.tessellate(part, { linearDeflection: 0.05, angularDeflectionDeg: 6 }).edges;
    const base = edges.find((e) => {
      for (let i = 0; i < e.points.length; i += 3) if (Math.abs(e.points[i + 2] - 10) > 1e-3 || Math.abs(Math.hypot(e.points[i] - 40, e.points[i + 1] - 25) - 12) > 0.05) return false;
      return true;
    })!;
    const mesh = stlOf(k, k.fillet(part, [base.id], 3), 0.01, 3);
    const fit = fitFilletRegion(select(mesh, (c, n) => n[2] > 0.05 && n[2] < 0.999 && Math.hypot(c[0] - 40, c[1] - 25) < 16));
    expect(fit.radius).toBeCloseTo(3, 1);
    expect(fit.kind).toBe("circular");
  }, 60000);

  it("extrudes a boss from its top face", () => {
    const boss = k.extrude({ frame: XY(10), profile: { loops: [circle(40, 25, 12), circle(40, 25, 5)] }, distance: 15 });
    const mesh = stlOf(k, k.boolean("union", plate(), boss, { simplify: true }), 0.02, 6);
    const r = extrudeFromFace(mesh, select(mesh, (c, n) => n[2] > 0.99 && c[2] > 20), { round: 0.1 });
    expect(r.op).toBe("add");
    expect(r.feature).toMatchObject({ type: "extrude", distance: 15 });
    expect(volume(r)).toBeGreaterThan(Math.PI * (144 - 25) * 15 * 0.98);
    expect(volume(r)).toBeLessThan(Math.PI * (144 - 25) * 15 * 1.02);
  }, 60000);

  it("cuts a pocket from its floor", () => {
    const pocket = k.extrude({ frame: XY(4), profile: { loops: [rect(20, 10, 60, 40)] }, distance: 6 });
    const mesh = stlOf(k, k.boolean("cut", plate(), pocket, { simplify: true }), 0.02, 6);
    const r = extrudeFromFace(mesh, select(mesh, (c, n) => n[2] > 0.99 && Math.abs(c[2] - 4) < 0.1), { round: 0.1 });
    expect(r.op).toBe("cut");
    expect((r.feature as { distance: number }).distance).toBeCloseTo(6.5, 1);
    expect(volume(r)).toBeGreaterThan(40 * 30 * 6.5 * 0.98);
    expect(volume(r)).toBeLessThan(40 * 30 * 6.5 * 1.02);
  }, 60000);

  it("revolves one diameter of a shaft and cuts a bore", () => {
    const a = k.extrude({ frame: XY(0), profile: { loops: [circle(5, 7, 20), circle(5, 7, 6)] }, distance: 15 });
    const b = k.extrude({ frame: XY(15), profile: { loops: [circle(5, 7, 12), circle(5, 7, 6)] }, distance: 40 });
    const mesh = stlOf(k, k.boolean("union", a, b, { simplify: true }), 0.01, 4);
    const radial = (c: Vec3) => Math.hypot(c[0] - 5, c[1] - 7);
    const journal = revolveFromRegion(mesh, select(mesh, (c, n) => Math.abs(n[2]) < 0.1 && Math.abs(radial(c) - 12) < 0.5), { round: 0.1 });
    expect(journal.op).toBe("add");
    expect(journal.name).toBe("Revolve D24.00");
    expect(volume(journal)).toBeCloseTo(Math.PI * 144 * 40, -2);
    const bore = revolveFromRegion(mesh, select(mesh, (c, n) => Math.abs(n[2]) < 0.1 && Math.abs(radial(c) - 6) < 0.5), { round: 0.1 });
    expect(bore.op).toBe("cut");
    expect(bore.name).toBe("Cut-Revolve D12.00");
    expect(volume(bore)).toBeCloseTo(Math.PI * 36 * 56, -2);
  }, 60000);
});
