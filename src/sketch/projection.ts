/** Orthographic line drawing of a triangulated solid: sharp edges and outlines, hidden ones apart. */
import type { MeshData, Vec2, Vec3 } from "../core/types";
import { cross, dot, normalize, sub } from "../core/vec";
import { MeshSpatialIndex } from "../mesh/spatial";

export interface ViewDirection {
  /** paper X and Y axes, and the direction towards the viewer */
  u: Vec3;
  v: Vec3;
  w: Vec3;
}

export interface Chain2 {
  points: Vec2[];
  closed: boolean;
}

interface Edge {
  a: number;
  b: number;
  faces: Vec3[];
}

/** Vertices welded by position, and every edge with the normals of its triangles. */
function edgesOf(mesh: MeshData, tol: number): { at: Vec3[]; edges: Edge[] } {
  const ids = new Map<string, number>();
  const at: Vec3[] = [];
  const weld = new Uint32Array(mesh.positions.length / 3);
  for (let i = 0; i < weld.length; i++) {
    const p: Vec3 = [mesh.positions[3 * i], mesh.positions[3 * i + 1], mesh.positions[3 * i + 2]];
    const key = p.map((c) => Math.round(c / tol)).join(",");
    let id = ids.get(key);
    if (id === undefined) {
      id = at.push(p) - 1;
      ids.set(key, id);
    }
    weld[i] = id;
  }
  const edges = new Map<string, Edge>();
  const I = mesh.indices;
  for (let t = 0; t < I.length; t += 3) {
    const [a, b, c] = [weld[I[t]], weld[I[t + 1]], weld[I[t + 2]]];
    if (a === b || b === c || c === a) continue;
    const n = normalize(cross(sub(at[b], at[a]), sub(at[c], at[a])));
    for (const [i, j] of [[a, b], [b, c], [c, a]]) {
      const key = i < j ? `${i},${j}` : `${j},${i}`;
      const e = edges.get(key);
      if (e) e.faces.push(n);
      else edges.set(key, { a: i, b: j, faces: [n] });
    }
  }
  return { at, edges: [...edges.values()] };
}

/**
 * Edges at different depths often lie on one line of the paper: overlapping straight pieces are
 * united into one. Short pieces of curves are left alone.
 */
function mergeCollinear(pairs: [Vec2, Vec2][], tol: number): [Vec2, Vec2][] {
  const lines: { d: Vec2; offset: number; spans: [number, number][] }[] = [];
  const out: [Vec2, Vec2][] = [];
  // long pieces first, so each line takes its direction from the best one
  const length = ([a, b]: [Vec2, Vec2]) => Math.hypot(b[0] - a[0], b[1] - a[1]);
  for (const [a, b] of [...pairs].sort((p, q) => length(q) - length(p))) {
    const len = length([a, b]);
    if (len < tol) continue;
    const near = (l: { d: Vec2; offset: number }) => [a, b].every((p) => Math.abs(p[1] * l.d[0] - p[0] * l.d[1] - l.offset) < tol);
    let line = lines.find((l) => near(l) && Math.abs(((b[0] - a[0]) * l.d[1] - (b[1] - a[1]) * l.d[0]) / len) < 0.02);
    if (!line) {
      if (len < tol * 40) {
        out.push([a, b]);
        continue;
      }
      const d: Vec2 = [(b[0] - a[0]) / len, (b[1] - a[1]) / len];
      lines.push((line = { d, offset: a[1] * d[0] - a[0] * d[1], spans: [] }));
    }
    const t = [a, b].map((p) => p[0] * line.d[0] + p[1] * line.d[1]).sort((x, y) => x - y);
    line.spans.push([t[0], t[1]]);
  }
  for (const { d, offset, spans } of lines) {
    spans.sort((x, y) => x[0] - y[0]);
    const at = (t: number): Vec2 => [t * d[0] - offset * d[1], t * d[1] + offset * d[0]];
    let [from, to] = spans[0];
    for (const [x, y] of spans.slice(1)) {
      if (x <= to + tol) to = Math.max(to, y);
      else {
        out.push([at(from), at(to)]);
        [from, to] = [x, y];
      }
    }
    out.push([at(from), at(to)]);
  }
  return out;
}

/** Join segments that share end points into polylines. */
function chain(pairs: [Vec2, Vec2][], tol: number): Chain2[] {
  const key = (p: Vec2) => `${Math.round(p[0] / tol)},${Math.round(p[1] / tol)}`;
  const nodes = new Map<string, number[]>();
  const used = new Uint8Array(pairs.length);
  const unique = new Set<string>();
  pairs.forEach(([a, b], i) => {
    const ka = key(a), kb = key(b);
    const id = ka < kb ? `${ka}|${kb}` : `${kb}|${ka}`;
    // seen end-on, or the same line from another face
    if (ka === kb || unique.has(id)) return void (used[i] = 1);
    unique.add(id);
    for (const k of [ka, kb]) nodes.set(k, [...(nodes.get(k) ?? []), i]);
  });
  const walk = (from: Vec2): Vec2[] => {
    const out: Vec2[] = [];
    let here = from;
    for (;;) {
      const at = nodes.get(key(here))!;
      const next = at.find((i) => !used[i]);
      // stop at junctions so that separate edges stay separate
      if (next === undefined || (out.length && at.length > 2)) return out;
      used[next] = 1;
      const [a, b] = pairs[next];
      here = key(a) === key(here) ? b : a;
      out.push(here);
    }
  };
  const chains: Chain2[] = [];
  pairs.forEach(([a, b], i) => {
    if (used[i]) return;
    used[i] = 1;
    const ahead = walk(b), behind = walk(a);
    const points = [...behind.reverse(), a, b, ...ahead];
    const closed = points.length > 3 && key(points[0]) === key(points[points.length - 1]);
    if (closed) points.pop();
    chains.push({ points, closed });
  });
  return chains;
}

export function projectView(mesh: MeshData, view: ViewDirection, sharpDeg = 25): { visible: Chain2[]; hidden: Chain2[] } {
  const index = new MeshSpatialIndex(mesh);
  const box = index.bounds();
  const size = Math.hypot(...sub(box.max, box.min));
  const { at, edges } = edgesOf(mesh, size * 1e-6);
  const flat = (p: Vec3): Vec2 => [dot(p, view.u), dot(p, view.v)];
  const sharp = Math.cos((sharpDeg * Math.PI) / 180);
  const eps = size * 2e-4;
  const seen: [Vec2, Vec2][] = [], unseen: [Vec2, Vec2][] = [];

  for (const e of edges) {
    const [n, m] = e.faces;
    const drawn = !m || dot(n, m) < sharp || dot(n, view.w) > 1e-6 !== dot(m, view.w) > 1e-6;
    if (!drawn) continue;
    const a = at[e.a], b = at[e.b];
    // visible when a ray towards the viewer is free; a point just beside the edge, on either side, counts
    const mid: Vec3 = [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2, (a[2] + b[2]) / 2];
    const across = normalize(cross(sub(b, a), view.w));
    const free = [eps, -eps].some((s) => {
      const o: Vec3 = [mid[0] + s * across[0] + eps * view.w[0], mid[1] + s * across[1] + eps * view.w[1], mid[2] + s * across[2] + eps * view.w[2]];
      return !index.raycast(o, view.w);
    });
    (free ? seen : unseen).push([flat(a), flat(b)]);
  }
  index.dispose();

  const tol = size * 1e-4;
  // a hidden line behind a visible one is not drawn
  const cell = (p: Vec2) => `${Math.round(p[0] / (tol * 5))},${Math.round(p[1] / (tol * 5))}`;
  const covered = new Set<string>();
  const along = ([a, b]: [Vec2, Vec2]) => {
    const n = Math.max(1, Math.ceil(Math.hypot(b[0] - a[0], b[1] - a[1]) / (tol * 4)));
    return Array.from({ length: n + 1 }, (_, i): Vec2 => [a[0] + ((b[0] - a[0]) * i) / n, a[1] + ((b[1] - a[1]) * i) / n]);
  };
  for (const s of seen) for (const p of along(s)) covered.add(cell(p));
  const hidden = unseen.filter((s) => !along(s).every((p) => covered.has(cell(p))));
  return { visible: chain(mergeCollinear(seen, tol), tol), hidden: chain(mergeCollinear(hidden, tol), tol) };
}
