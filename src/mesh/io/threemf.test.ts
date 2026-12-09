import { describe, expect, it } from "vitest";
import { zipSync, strToU8 } from "fflate";
import { parse3MF } from "./threemf";
import { importMeshFile } from "./import";

const tri = `<mesh><vertices><vertex x="0" y="0" z="0"/><vertex x="10" y="0" z="0"/><vertex x="0" y="10" z="0"/><vertex x="0" y="0" z="10"/></vertices>
<triangles><triangle v1="0" v2="2" v3="1"/><triangle v1="0" v2="1" v3="3"/><triangle v1="1" v2="2" v3="3"/><triangle v1="2" v2="0" v3="3"/></triangles></mesh>`;

const make = (model: string): ArrayBuffer => {
  const z = zipSync({ "3D/3dmodel.model": strToU8(model), "[Content_Types].xml": strToU8("<Types/>") });
  return z.buffer.slice(z.byteOffset, z.byteOffset + z.byteLength) as ArrayBuffer;
};
const wrap = (body: string, unit = "millimeter") =>
  `<?xml version="1.0"?><model unit="${unit}" xmlns="http://schemas.microsoft.com/3dmanufacturing/core/2015/02"><resources>${body}</resources></model>`;

describe("parse3MF", () => {
  it("reads a mesh and applies the build transform", () => {
    const m = parse3MF(make(wrap(`<object id="1" type="model">${tri}</object>`).replace("</resources>", `</resources><build><item objectid="1" transform="1 0 0 0 1 0 0 0 1 5 6 7"/></build>`)));
    expect(m.indices.length).toBe(12);
    expect(Array.from(m.positions.slice(0, 3))).toEqual([5, 6, 7]);
    expect(Array.from(m.positions.slice(3, 6))).toEqual([15, 6, 7]);
  });

  it("converts units and flattens components", () => {
    const body = `<object id="1">${tri}</object><object id="2"><components><component objectid="1" transform="1 0 0 0 1 0 0 0 1 0 0 100"/></components></object>`;
    const m = parse3MF(make(wrap(body, "centimeter")));
    expect(Math.max(...Array.from(m.positions).filter((_, i) => i % 3 === 2))).toBe(1100);
  });

  it("is chosen by the .3mf extension and rejects other files", () => {
    const r = importMeshFile("part.3mf", make(wrap(`<object id="1">${tri}</object>`)));
    expect(r.kind).toBe("mesh");
    expect(() => parse3MF(new TextEncoder().encode("not a zip").buffer as ArrayBuffer)).toThrow(/3MF/);
  });
});
