/**
 * Mesh booleans with Manifold: robust where the B-rep kernel fails (a helical flight fused with a
 * tapered core). The result is a triangle mesh, good for checking and showing a model, not a
 * parametric one.
 */
import Module, { type ManifoldToplevel } from "manifold-3d";
import type { MeshData } from "../core/types";
import { removeDegenerateTriangles, weldVertices } from "./repair";

let cached: Promise<ManifoldToplevel> | null = null;

/** Loads Manifold once. In a bundled browser build pass the URL of `manifold.wasm`. */
export function loadManifold(wasmUrl?: string): Promise<ManifoldToplevel> {
  if (!cached) {
    cached = Module(wasmUrl ? { locateFile: () => wasmUrl } : undefined)
      .then((m) => {
        m.setup();
        return m;
      })
      .catch((e: unknown) => {
        cached = null;
        throw e instanceof Error ? e : new Error(`Failed to load Manifold: ${String(e)}`);
      });
  }
  return cached;
}

export interface Union {
  mesh: MeshData;
  /** volume of the union, mm³ */
  volume: number;
}

/** Union of closed meshes (shells whose faces share vertex positions, as a tessellated solid does). */
export async function unionMeshes(parts: readonly MeshData[], wasmUrl?: string): Promise<Union> {
  const m = await loadManifold(wasmUrl);
  const made: { delete(): void }[] = [];
  try {
    const solids = parts.map((p) => {
      // faces tessellated one by one repeat the vertices along their borders: join them by position
      const joined = removeDegenerateTriangles(weldVertices({ positions: p.positions, indices: p.indices }, 1e-4));
      const mesh = new m.Mesh({ numProp: 3, vertProperties: new Float32Array(joined.positions), triVerts: new Uint32Array(joined.indices) });
      mesh.merge();
      const solid = new m.Manifold(mesh);
      made.push(solid);
      if (solid.status() !== "NoError") throw new Error(`A part is not a closed solid (${solid.status()})`);
      return solid;
    });
    const union = m.Manifold.union(solids);
    made.push(union);
    const out = union.getMesh();
    const positions = out.numProp === 3 ? new Float32Array(out.vertProperties) : strip(out.vertProperties, out.numProp);
    return { mesh: { positions, indices: new Uint32Array(out.triVerts) }, volume: union.volume() };
  } finally {
    for (const x of made) x.delete();
  }
}

function strip(v: Float32Array, numProp: number): Float32Array {
  const n = v.length / numProp, out = new Float32Array(3 * n);
  for (let i = 0; i < n; i++) for (let c = 0; c < 3; c++) out[3 * i + c] = v[numProp * i + c];
  return out;
}
