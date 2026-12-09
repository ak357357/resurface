import { describe, expect, it } from "vitest";
import { transformMesh } from "../app/transform";
import type { Mat4, MeshData, Vec3 } from "../core/types";
import { makeSample } from "../samples/samples";
import { autoAlign } from "./autoAlign";

/** Rigid transform: rotate about a skew axis, then shift. */
function tumble(angle: number, axis: Vec3, shift: Vec3): Mat4 {
  const len = Math.hypot(...axis), [x, y, z] = axis.map((v) => v / len);
  const c = Math.cos(angle), s = Math.sin(angle), t = 1 - c;
  return [t * x * x + c, t * x * y + s * z, t * x * z - s * y, 0, t * x * y - s * z, t * y * y + c, t * y * z + s * x, 0, t * x * z + s * y, t * y * z - s * x, t * z * z + c, 0, ...shift, 1];
}

/** A closed box w × d × h. */
function box(w: number, d: number, h: number): MeshData {
  const p = [[0, 0, 0], [w, 0, 0], [w, d, 0], [0, d, 0], [0, 0, h], [w, 0, h], [w, d, h], [0, d, h]];
  const q = [[0, 3, 2, 1], [4, 5, 6, 7], [0, 1, 5, 4], [1, 2, 6, 5], [2, 3, 7, 6], [3, 0, 4, 7]];
  return { positions: new Float32Array(p.flat()), indices: new Uint32Array(q.flatMap(([a, b, c, e]) => [a, b, c, a, c, e])) };
}

function size(mesh: MeshData) {
  const lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity];
  mesh.positions.forEach((v, i) => {
    lo[i % 3] = Math.min(lo[i % 3], v);
    hi[i % 3] = Math.max(hi[i % 3], v);
  });
  return { lo, span: hi.map((v, i) => v - lo[i]), mid: hi.map((v, i) => (v + lo[i]) / 2) };
}

describe("auto align", () => {
  it("lays a tumbled box flat with the long side along X", () => {
    const tilted = transformMesh(tumble(1.1, [1, 2, 3], [40, -25, 90]), box(80, 50, 12));
    const r = autoAlign(tilted);
    const out = size(transformMesh(r.matrix, tilted));
    expect(r.z).toBe("flat face");
    expect(r.x).toBe("side walls");
    expect(out.span[0]).toBeCloseTo(80, 2);
    expect(out.span[1]).toBeCloseTo(50, 2);
    expect(out.span[2]).toBeCloseTo(12, 2);
    expect(out.lo[2]).toBeCloseTo(0, 3);
    expect(out.mid[0]).toBeCloseTo(0, 3);
    expect(out.mid[1]).toBeCloseTo(0, 3);
  });

  it("gives the same size for a sample part however it was scanned", () => {
    const part = makeSample("bracket", 0.5);
    const spans = [[0.3, 1.9], [2.4, 0.4]].map(([angle, k]) => {
      const m = transformMesh(tumble(angle, [k, 1, 0.5], [10, 20, 30]), part);
      return size(transformMesh(autoAlign(m).matrix, m)).span;
    });
    spans[0].forEach((v, i) => expect(v).toBeCloseTo(spans[1][i], 0));
  });
});
