/** CAD test parts for the converter tests (built with the OCCT kernel, tessellated like an STL export). */
import type { Loop2D, MeshData, Vec2, Vec3 } from "../core/types";
import { WORLD_FRAME } from "../core/vec";
import type { OcctKernel } from "../cad/OcctKernel";
import type { ShapeId } from "../cad/kernelTypes";
import { computeVertexNormals } from "../mesh/topology";
import { seededRandom } from "../mesh/util/generate";
import { weldExactPositions } from "../mesh/util/weld-hash";

export const rect = (x0: number, y0: number, x1: number, y1: number): Loop2D => {
  const p: Vec2[] = [[x0, y0], [x1, y0], [x1, y1], [x0, y1]];
  return p.map((a, i) => ({ type: "line" as const, a, b: p[(i + 1) % 4] }));
};
export const circle = (cx: number, cy: number, r: number): Loop2D => [{ type: "circle", center: [cx, cy], radius: r }];
const XZ = { origin: [0, 0, 0] as Vec3, xAxis: [1, 0, 0] as Vec3, yAxis: [0, 0, 1] as Vec3, zAxis: [0, -1, 0] as Vec3 };

function edgeIds(k: OcctKernel, id: ShapeId, pred: (pts: Vec3[]) => boolean): number[] {
  const t = k.tessellate(id, { linearDeflection: 0.1, angularDeflectionDeg: 20 });
  return t.edges
    .filter((e) => {
      const pts: Vec3[] = [];
      for (let i = 0; i < e.points.length; i += 3) pts.push([e.points[i], e.points[i + 1], e.points[i + 2]]);
      return pts.length > 1 && pred(pts);
    })
    .map((e) => e.id);
}

export const TEST_SHAPES: Record<string, (k: OcctKernel) => ShapeId> = {
  /** toothed ring with holes and filleted teeth (a larger, busier part) */
  gear: (k) => {
    const teeth = 24, ro = 30, ri = 26;
    const pts: Vec2[] = [];
    for (let i = 0; i < teeth; i++) {
      const a0 = (i / teeth) * 2 * Math.PI, w = (2 * Math.PI) / teeth;
      for (const [f, r] of [[0, ri], [0.15, ro], [0.5, ro], [0.65, ri]] as const) pts.push([r * Math.cos(a0 + f * w), r * Math.sin(a0 + f * w)]);
    }
    const outer: Loop2D = pts.map((a, i) => ({ type: "line" as const, a, b: pts[(i + 1) % pts.length] }));
    const loops: Loop2D[] = [outer, circle(0, 0, 10)];
    for (let i = 0; i < 6; i++) loops.push(circle(18 * Math.cos((i * Math.PI) / 3), 18 * Math.sin((i * Math.PI) / 3), 3));
    const g = k.extrude({ frame: WORLD_FRAME, profile: { loops }, distance: 8, solid: true });
    const vertical = edgeIds(k, g, (p) => Math.abs(p[0][0] - p[p.length - 1][0]) < 1e-6 && Math.abs(p[0][1] - p[p.length - 1][1]) < 1e-6 && Math.hypot(p[0][0], p[0][1]) > 27);
    return k.fillet(g, vertical, 0.8);
  },
  plate: (k) => k.extrude({ frame: WORLD_FRAME, profile: { loops: [circle(20, 15, 5), rect(0, 0, 40, 30)] }, distance: 10, solid: true }),
  filletBox: (k) => {
    const box = k.extrude({ frame: WORLD_FRAME, profile: { loops: [rect(0, 0, 40, 30)] }, distance: 15, solid: true });
    return k.fillet(box, edgeIds(k, box, (p) => Math.abs(p[0][0] - p[p.length - 1][0]) < 1e-6 && Math.abs(p[0][1] - p[p.length - 1][1]) < 1e-6), 4);
  },
  boss: (k) => {
    const plate = k.extrude({ frame: WORLD_FRAME, profile: { loops: [rect(-30, -30, 30, 30)] }, distance: 8, solid: true });
    const boss = k.extrude({ frame: { ...WORLD_FRAME, origin: [0, 0, 8] }, profile: { loops: [circle(0, 0, 10)] }, distance: 12, solid: true });
    const u = k.boolean("union", plate, boss, { simplify: true });
    return k.fillet(u, edgeIds(k, u, (p) => p.every((q) => Math.abs(q[2] - 8) < 1e-6 && Math.abs(Math.hypot(q[0], q[1]) - 10) < 1e-4)), 3);
  },
  roundBox: (k) => {
    const box = k.extrude({ frame: WORLD_FRAME, profile: { loops: [rect(0, 0, 40, 30)] }, distance: 20, solid: true });
    return k.fillet(box, edgeIds(k, box, () => true), 3);
  },
  turned: (k) => {
    const pts: Vec2[] = [[0, 0], [12, 0], [12, 10], [8, 14], [8, 24]];
    const loop: Loop2D = [];
    for (let i = 0; i + 1 < pts.length; i++) loop.push({ type: "line", a: pts[i], b: pts[i + 1] });
    loop.push({ type: "arc", start: [8, 24], mid: [6, 28], end: [8, 32] });
    loop.push({ type: "line", a: [8, 32], b: [8, 40] });
    loop.push({ type: "arc", start: [8, 40], mid: [8 * Math.SQRT1_2, 40 + 8 * Math.SQRT1_2], end: [0, 48] });
    loop.push({ type: "line", a: [0, 48], b: [0, 0] });
    return k.revolve({ frame: XZ, profile: { loops: [loop] }, axisOrigin: [0, 0, 0], axisDir: [0, 0, 1], angleDeg: 360, solid: true });
  },
  countersink: (k) => {
    const plate = k.extrude({ frame: WORLD_FRAME, profile: { loops: [rect(-20, -20, 20, 20)] }, distance: 10, solid: true });
    const tool: Loop2D = [
      { type: "line", a: [0, -1], b: [4, -1] },
      { type: "line", a: [4, -1], b: [4, 6] },
      { type: "line", a: [4, 6], b: [9, 11] },
      { type: "line", a: [9, 11], b: [0, 11] },
      { type: "line", a: [0, 11], b: [0, -1] },
    ];
    const cutter = k.revolve({ frame: XZ, profile: { loops: [tool] }, axisOrigin: [0, 0, 0], axisDir: [0, 0, 1], angleDeg: 360, solid: true });
    return k.boolean("cut", plate, cutter);
  },
};

/** Tessellate like a CAD STL export and weld coincident vertices (as STL import does). */
export function stlOf(k: OcctKernel, id: ShapeId, lin = 0.05, ang = 15): MeshData {
  const t = k.tessellate(id, { linearDeflection: lin, angularDeflectionDeg: ang });
  const { positions, remap } = weldExactPositions(t.positions);
  const indices = new Uint32Array(t.indices.length);
  for (let i = 0; i < indices.length; i++) indices[i] = remap[t.indices[i]];
  return { positions, indices };
}

/** Split long edges until every edge is shorter than `edge` (a CAD mesh made as dense as a scan). */
export function refine(mesh: MeshData, edge: number): MeshData {
  const pos = Array.from(mesh.positions);
  let tris = Array.from(mesh.indices);
  for (let pass = 0; pass < 16; pass++) {
    const mid = new Map<string, number>();
    const length = (a: number, b: number) => Math.hypot(pos[3 * a] - pos[3 * b], pos[3 * a + 1] - pos[3 * b + 1], pos[3 * a + 2] - pos[3 * b + 2]);
    const split = (a: number, b: number): number | null => {
      if (length(a, b) <= edge) return null;
      const key = a < b ? `${a},${b}` : `${b},${a}`;
      let m = mid.get(key);
      if (m === undefined) {
        m = pos.length / 3;
        pos.push((pos[3 * a] + pos[3 * b]) / 2, (pos[3 * a + 1] + pos[3 * b + 1]) / 2, (pos[3 * a + 2] + pos[3 * b + 2]) / 2);
        mid.set(key, m);
      }
      return m;
    };
    const next: number[] = [];
    for (let t = 0; t < tris.length; t += 3) {
      const v = [tris[t], tris[t + 1], tris[t + 2]];
      const m = [0, 1, 2].map((i) => split(v[i], v[(i + 1) % 3]));
      const n = m.filter((x) => x !== null).length;
      if (n === 0) next.push(...v);
      else if (n === 3) next.push(v[0], m[0]!, m[2]!, m[0]!, v[1], m[1]!, m[2]!, m[1]!, v[2], m[0]!, m[1]!, m[2]!);
      else {
        // rotate so the first edge is split and, with two, the second as well
        const r = [0, 1, 2].find((i) => m[i] !== null && (n === 1 || m[(i + 1) % 3] !== null))!;
        const [a, b, c] = [v[r], v[(r + 1) % 3], v[(r + 2) % 3]], ab = m[r]!, bc = m[(r + 1) % 3];
        if (bc === null) next.push(a, ab, c, ab, b, c);
        else next.push(a, ab, c, ab, bc, c, ab, b, bc);
      }
    }
    tris = next;
    if (!mid.size) break;
  }
  return { positions: Float32Array.from(pos), indices: Uint32Array.from(tris) };
}

/** Move every vertex along its normal by seeded Gaussian noise. */
export function noisy(mesh: MeshData, sigma: number, seed = 11): MeshData {
  const normals = computeVertexNormals(mesh);
  const random = seededRandom(seed);
  const positions = mesh.positions.slice();
  for (let v = 0; v < positions.length / 3; v++) {
    const d = sigma * Math.sqrt(-2 * Math.log(1 - random())) * Math.cos(2 * Math.PI * random());
    for (let c = 0; c < 3; c++) positions[3 * v + c] += d * normals[3 * v + c];
  }
  return { positions, indices: mesh.indices };
}
