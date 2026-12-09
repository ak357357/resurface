/**
 * 3MF import: a zip with 3D/3dmodel.model (XML). Meshes, components and build transforms are
 * flattened into one triangle mesh in millimetres. Parsed with regular expressions because
 * web workers have no DOMParser.
 */
import { unzipSync, strFromU8 } from "fflate";
import type { MeshData } from "../../core/types";

type Mat = number[]; // row-vector 4x3 as 3MF writes it: m00 m01 m02 m10 .. m22 m30 m31 m32

const IDENT: Mat = [1, 0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0];
const UNIT_MM: Record<string, number> = { micron: 0.001, millimeter: 1, centimeter: 10, inch: 25.4, foot: 304.8, meter: 1000 };

function attrs(tag: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const m of tag.matchAll(/([\w:.-]+)\s*=\s*"([^"]*)"/g)) out[m[1].replace(/^.*:/, "")] = m[2];
  return out;
}

function parseMat(s: string | undefined): Mat {
  if (!s) return IDENT;
  const v = s.trim().split(/\s+/).map(Number);
  return v.length === 12 && v.every(Number.isFinite) ? v : IDENT;
}

/** a then b (a applied first), as 3MF row vectors */
function mul(a: Mat, b: Mat): Mat {
  const out: Mat = new Array(12);
  for (let r = 0; r < 4; r++) {
    for (let c = 0; c < 3; c++) {
      const ar = r < 3 ? [a[r * 3], a[r * 3 + 1], a[r * 3 + 2]] : [a[9], a[10], a[11]];
      out[r * 3 + c] = ar[0] * b[c] + ar[1] * b[3 + c] + ar[2] * b[6 + c] + (r === 3 ? b[9 + c] : 0);
    }
  }
  return out;
}

interface Obj {
  verts: number[];
  tris: number[];
  comps: { id: string; m: Mat }[];
}

export function parse3MF(data: ArrayBuffer): MeshData {
  let files: Record<string, Uint8Array>;
  try {
    files = unzipSync(new Uint8Array(data), { filter: (f) => /\.model$/i.test(f.name) });
  } catch {
    throw new Error("This is not a valid 3MF file (it may be damaged or renamed)");
  }
  const names = Object.keys(files);
  const main = names.find((n) => /^3D\/3dmodel\.model$/i.test(n)) ?? names[0];
  if (!main) throw new Error("This 3MF file has no 3D model in it");
  const xml = strFromU8(files[main]);

  const unit = UNIT_MM[attrs(xml.match(/<model\b[^>]*>/)?.[0] ?? "").unit ?? "millimeter"] ?? 1;
  const objects = new Map<string, Obj>();
  for (const m of xml.matchAll(/<object\b([^>]*?)(?:\/>|>([\s\S]*?)<\/object>)/g)) {
    const id = attrs(m[1]).id;
    if (id === undefined || !m[2]) continue;
    const o: Obj = { verts: [], tris: [], comps: [] };
    for (const v of m[2].matchAll(/<vertex\b([^>]*)\/?>/g)) {
      const a = attrs(v[1]);
      o.verts.push(Number(a.x), Number(a.y), Number(a.z));
    }
    for (const t of m[2].matchAll(/<triangle\b([^>]*)\/?>/g)) {
      const a = attrs(t[1]);
      o.tris.push(Number(a.v1), Number(a.v2), Number(a.v3));
    }
    for (const c of m[2].matchAll(/<component\b([^>]*)\/?>/g)) {
      const a = attrs(c[1]);
      if (a.objectid !== undefined) o.comps.push({ id: a.objectid, m: parseMat(a.transform) });
    }
    objects.set(id, o);
  }

  const pos: number[] = [];
  const idx: number[] = [];
  const place = (id: string, m: Mat, depth: number) => {
    const o = objects.get(id);
    if (!o || depth > 16) return;
    if (o.tris.length) {
      const base = pos.length / 3;
      for (let i = 0; i < o.verts.length; i += 3) {
        const [x, y, z] = [o.verts[i], o.verts[i + 1], o.verts[i + 2]];
        pos.push(
          (x * m[0] + y * m[3] + z * m[6] + m[9]) * unit,
          (x * m[1] + y * m[4] + z * m[7] + m[10]) * unit,
          (x * m[2] + y * m[5] + z * m[8] + m[11]) * unit,
        );
      }
      const n = o.verts.length / 3;
      for (let i = 0; i < o.tris.length; i += 3) {
        const [a, b, c] = [o.tris[i], o.tris[i + 1], o.tris[i + 2]];
        if (a < n && b < n && c < n) idx.push(base + a, base + b, base + c);
      }
    }
    for (const c of o.comps) place(c.id, mul(c.m, m), depth + 1);
  };
  const items = [...xml.matchAll(/<item\b([^>]*)\/?>/g)].map((m) => attrs(m[1]));
  if (items.length) for (const it of items) place(it.objectid, parseMat(it.transform), 0);
  else for (const id of objects.keys()) place(id, IDENT, 0);

  if (!idx.length) throw new Error("This 3MF file has no triangles in it");
  if (pos.some((v) => !Number.isFinite(v))) throw new Error("This 3MF file has invalid numbers in it");
  return { positions: new Float32Array(pos), indices: new Uint32Array(idx) };
}
