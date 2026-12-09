/** A3 sheet with front, top and left views (first angle), dimensions and a title block. */
import type { MeshData, Segment2D, Vec2 } from "../core/types";
import { drawSketch, type Drawing } from "./drawing";
import type { DxfLayer, DxfText } from "./dxf";
import { autoSketch, circleThrough, fitCircle2D } from "./fit2d";
import { sampleSegment } from "./geom2d";
import { densify } from "./halfProfile";
import { entityToSegments } from "./model";
import { projectView, type Chain2, type ViewDirection } from "./projection";

const VIEWS: Record<"front" | "top" | "left", ViewDirection> = {
  front: { u: [1, 0, 0], v: [0, 0, 1], w: [0, -1, 0] },
  top: { u: [1, 0, 0], v: [0, 1, 0], w: [0, 0, 1] },
  left: { u: [0, -1, 0], v: [0, 0, 1], w: [-1, 0, 0] },
};

const boundsOf = (pts: Vec2[]): { min: Vec2; max: Vec2 } => {
  const min: Vec2 = [Infinity, Infinity], max: Vec2 = [-Infinity, -Infinity];
  for (const p of pts)
    for (const i of [0, 1] as const) {
      min[i] = Math.min(min[i], p[i]);
      max[i] = Math.max(max[i], p[i]);
    }
  return { min, max };
};

/** A closed chain is a full circle only when it really goes round one that is no bigger than itself. */
function fullCircle(points: Vec2[], tol: number): { center: Vec2; radius: number } | null {
  const fit = fitCircle2D(points);
  if (!fit || fit.stats.maxAbs > tol * 3) return null;
  // a flat sliver (out and back along one edge) fits a huge circle within tolerance
  const { min, max } = boundsOf(points);
  if (fit.radius > 0.55 * Math.max(max[0] - min[0], max[1] - min[1])) return null;
  const angles = points.map((p) => Math.atan2(p[1] - fit.center[1], p[0] - fit.center[0])).sort((a, b) => a - b);
  const gap = angles.reduce((m, a, i) => Math.max(m, (angles[(i + 1) % angles.length] - a + 2 * Math.PI) % (2 * Math.PI)), 0);
  return gap < Math.PI / 2 ? { center: fit.center, radius: fit.radius } : null;
}

/** An arc that bulges no more than the noise is a straight edge: as an arc its centre is far outside the part. */
function flatten(g: Segment2D, tol: number, size: number): Segment2D {
  if (g.type !== "arc") return g;
  const dx = g.end[0] - g.start[0], dy = g.end[1] - g.start[1], chord = Math.hypot(dx, dy);
  const bulge = chord ? Math.abs((g.mid[0] - g.start[0]) * dy - (g.mid[1] - g.start[1]) * dx) / chord : Infinity;
  const c = circleThrough(g.start, g.mid, g.end);
  const radius = c ? Math.hypot(c[0] - g.start[0], c[1] - g.start[1]) : Infinity;
  return bulge <= tol || (radius > size && bulge <= 3 * tol) ? { type: "line", a: g.start, b: g.end } : g;
}

/** Polylines of a view as lines, arcs and circles. `size` is the diagonal of the view. */
export function toSegments(chains: Chain2[], tol: number, size?: number): Segment2D[] {
  const out: Segment2D[] = [];
  const circles: { center: Vec2; radius: number }[] = [];
  if (size === undefined) {
    const all = boundsOf(chains.flatMap((c) => c.points));
    size = Math.hypot(all.max[0] - all.min[0], all.max[1] - all.min[1]);
  }
  for (const c of chains) {
    if (c.points.length < 2) continue;
    if (c.points.length === 2) {
      out.push({ type: "line", a: c.points[0], b: c.points[1] });
      continue;
    }
    const round = c.closed && c.points.length >= 12 ? fullCircle(c.points, tol) : null;
    if (round) {
      // top and bottom edge of a hole fall on the same circle
      if (circles.some((k) => Math.hypot(k.center[0] - round.center[0], k.center[1] - round.center[1]) < tol * 5 && Math.abs(k.radius - round.radius) < tol * 5)) continue;
      circles.push(round);
      out.push({ type: "circle", center: round.center, radius: round.radius });
      continue;
    }
    let fitted: Segment2D[] | null = null;
    try {
      const sk = autoSketch(densify(c, tol * 20), { tolerance: tol, closed: c.closed, tangentConstraints: false, solve: false });
      fitted = sk.entities.flatMap((e) => entityToSegments(sk, e)).map((g) => flatten(g, tol, size));
    } catch {
      /* drawn as it is, below */
    }
    // safety net: a fitted curve may never leave the chain it was fitted to
    const { min, max } = boundsOf(c.points);
    const inside = (p: Vec2) => p[0] >= min[0] - 3 * tol && p[0] <= max[0] + 3 * tol && p[1] >= min[1] - 3 * tol && p[1] <= max[1] + 3 * tol;
    if (fitted?.length && fitted.every((g) => sampleSegment(g, { chordTol: tol, maxSegments: 360 }).every(inside))) out.push(...fitted);
    else for (let i = 1; i < c.points.length + (c.closed ? 1 : 0); i++) out.push({ type: "line", a: c.points[i - 1], b: c.points[i % c.points.length] });
  }
  return out;
}

function viewBounds(mesh: MeshData, view: ViewDirection): { min: Vec2; max: Vec2 } {
  const min: Vec2 = [Infinity, Infinity], max: Vec2 = [-Infinity, -Infinity];
  const P = mesh.positions;
  for (const v of mesh.indices)
    [view.u, view.v].forEach((d, k) => {
      const h = P[3 * v] * d[0] + P[3 * v + 1] * d[1] + P[3 * v + 2] * d[2];
      min[k] = Math.min(min[k], h);
      max[k] = Math.max(max[k], h);
    });
  return { min, max };
}

export interface SheetInfo {
  title: string;
  date: string;
}

const SCALES = [10, 5, 2, 1, 0.5, 0.2, 0.1, 0.05];
const A3: Vec2 = [420, 297];
const TITLE: Vec2 = [180, 36];

export function buildSheet(mesh: MeshData, info: SheetInfo): DxfLayer[] {
  const lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i < mesh.positions.length; i++) {
    lo[i % 3] = Math.min(lo[i % 3], mesh.positions[i]);
    hi[i % 3] = Math.max(hi[i % 3], mesh.positions[i]);
  }
  const [w, d, h] = [hi[0] - lo[0], hi[1] - lo[1], hi[2] - lo[2]];
  if (!(w > 0)) throw new Error("There is nothing to draw");
  // largest standard scale at which the three views and their dimensions fit
  const fits = (s: number) => (w + d) * s + 130 <= A3[0] - 30 && (h + d) * s + 100 <= A3[1] - 20 - TITLE[1] / 2;
  const scale = SCALES.find(fits) ?? SCALES[SCALES.length - 1];
  const tol = Math.max(0.02, Math.hypot(w, d, h) / 5000);
  const textHeight = 3 / scale;

  const views = (["front", "top", "left"] as const).map((name) => {
    const lines = projectView(mesh, VIEWS[name]);
    // the true extents of the model in this view: overall sizes never come from fitted curves
    const bounds = viewBounds(mesh, VIEWS[name]);
    const size = Math.hypot(bounds.max[0] - bounds.min[0], bounds.max[1] - bounds.min[1]);
    const segments = toSegments(lines.visible, tol, size);
    const drawing = drawSketch(segments, [], {
      bounds,
      textHeight,
      holes: name === "top",
      // each overall size once: width and height on the front view, depth on the others
      width: name !== "top",
      height: name !== "left",
    });
    if (!drawing) throw new Error("A view of the model came out empty");
    return { name, segments, hidden: toSegments(lines.hidden, tol, size), drawing };
  });
  const [front, top, left] = views;
  const gap = 14 / scale;
  // first angle: top view below the front view, view from the left on its right
  const offsets: Vec2[] = [
    [0, 0],
    [0, front.drawing.min[1] - top.drawing.max[1] - gap],
    [front.drawing.max[0] - left.drawing.min[0] + gap, 0],
  ];
  const min: Vec2 = [Infinity, Infinity], max: Vec2 = [-Infinity, -Infinity];
  views.forEach((view, i) => {
    for (const k of [0, 1] as const) {
      min[k] = Math.min(min[k], view.drawing.min[k] + offsets[i][k]);
      max[k] = Math.max(max[k], view.drawing.max[k] + offsets[i][k]);
    }
  });

  // the frame is drawn in model millimetres, so the geometry stays 1:1
  const sheet: Vec2 = [A3[0] / scale, A3[1] / scale];
  const origin: Vec2 = [(min[0] + max[0] - sheet[0]) / 2, (min[1] + max[1] - sheet[1]) / 2 - (TITLE[1] / 4) / scale];
  const p = (x: number, y: number): Vec2 => [origin[0] + x / scale, origin[1] + y / scale];
  const rect = (x0: number, y0: number, x1: number, y1: number): Segment2D[] => {
    const c = [p(x0, y0), p(x1, y0), p(x1, y1), p(x0, y1)];
    return c.map((a, i) => ({ type: "line", a, b: c[(i + 1) % 4] }));
  };
  const line = (x0: number, y0: number, x1: number, y1: number): Segment2D => ({ type: "line", a: p(x0, y0), b: p(x1, y1) });
  const left0 = A3[0] - 10 - TITLE[0], col = left0 + TITLE[0] / 2;
  const frame: Segment2D[] = [
    ...rect(0, 0, A3[0], A3[1]),
    ...rect(10, 10, A3[0] - 10, A3[1] - 10),
    ...rect(left0, 10, A3[0] - 10, 10 + TITLE[1]),
    line(left0, 22, A3[0] - 10, 22),
    line(left0, 34, A3[0] - 10, 34),
    line(col, 10, col, 34),
  ];
  const label = (x: number, y: number, text: string, height = 3): DxfText => ({ at: p(x, y), text, height: height / scale });
  const ratio = scale >= 1 ? `${scale}:1` : `1:${Math.round(1 / scale)}`;
  const texts = [
    label(left0 + 3, 38, `TITLE: ${info.title}`, 4),
    label(left0 + 3, 26.5, `SCALE ${ratio}   UNITS mm   A3`),
    label(col + 3, 26.5, "FIRST ANGLE PROJECTION"),
    label(left0 + 3, 14.5, "DRAWN:              CHECKED:"),
    label(col + 3, 14.5, `DATE ${info.date}   MATERIAL:`),
    label(15, 15, "Sizes measured from a 3D scan: verify before manufacture."),
  ];

  return [
    ...views.map((view, i): DxfLayer => ({ name: view.name.toUpperCase(), segments: view.segments, hidden: view.hidden, drawing: view.drawing as Drawing, offset: offsets[i] })),
    { name: "BORDER", segments: frame, texts },
  ];
}
