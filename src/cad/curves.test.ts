import { beforeAll, describe, expect, it } from "vitest";
import { OcctKernel } from "./OcctKernel";
import { loadOcct } from "./occt/loadOcct";

describe("reference geometry export", () => {
  let k: OcctKernel;
  beforeAll(async () => {
    k = new OcctKernel(await loadOcct());
  }, 60000);

  it("writes axes, sections, sketch circles and primitive surfaces to STEP", () => {
    const curves = k.curves({
      polylines: [{ points: [[0, 0, 0], [0, 0, 77]] }, { points: [[0, 0, 5], [9, 0, 5], [9, 9, 5]], closed: true }],
      chains: [{ frame: { origin: [0, 0, 0], xAxis: [1, 0, 0], yAxis: [0, 1, 0], zAxis: [0, 0, 1] }, segments: [{ type: "circle", center: [0, 0], radius: 13 }] }],
    });
    const cyl = k.primitiveFace({ kind: "cylinder", origin: [0, 0, 0], axis: [0, 0, 1], radius: 12.5, hMin: 0, hMax: 40 }, { size: 100 });
    const step = k.exportSTEP([{ id: curves, name: "RefCurves" }, { id: cyl, name: "Cylinder" }]);
    expect(step).toContain("RefCurves");
    expect(step).toMatch(/CYLINDRICAL_SURFACE\('',#\d+,12\.5\)/);
    expect(step).toMatch(/CIRCLE\('',#\d+,13\.\)/);
    expect(step).toMatch(/CARTESIAN_POINT\('',\(0\.,0\.,77\.\)\)|VECTOR\('',#\d+,77\.\)/);
  });
});
