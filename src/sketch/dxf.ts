/** Minimal DXF (R12) writer for 2D sketches, in millimetres. One layer per sketch. */
import type { Segment2D, Vec2 } from "../core/types";
import { sampleSegment } from "./geom2d";
import { circleThrough } from "./fit2d";
import type { Dimension, Drawing } from "./drawing";

export interface DxfText {
  at: Vec2;
  text: string;
  height: number;
}

export interface DxfLayer {
  name: string;
  segments: Segment2D[];
  /** raw curves, written as polylines */
  polylines?: { points: Vec2[]; closed: boolean }[];
  /** dimensions and centre lines, written to the DIM and CENTER layers */
  drawing?: Drawing;
  /** hidden edges, written dashed to the HIDDEN layer */
  hidden?: Segment2D[];
  texts?: DxfText[];
  /** shift of everything in this layer on the sheet */
  offset?: Vec2;
}

const num = (v: number) => (Math.abs(v) < 5e-7 ? 0 : v).toFixed(6);
const degrees = (c: Vec2, p: Vec2) => ((Math.atan2(p[1] - c[1], p[0] - c[0]) * 180) / Math.PI + 360) % 360;

export function writeDxf(layers: DxfLayer[]): string {
  const out: string[] = [];
  const put = (...pairs: (string | number)[]) => out.push(...pairs.map(String));
  let offset: Vec2 = [0, 0];
  const at = (code: number, p: Vec2) => put(code, num(p[0] + offset[0]), code + 10, num(p[1] + offset[1]), code + 20, "0.0");
  const line = (layer: string, a: Vec2, b: Vec2) => {
    put(0, "LINE", 8, layer);
    at(10, a);
    at(11, b);
  };
  // layer names: R12 allows letters, digits, $ - _
  const names = layers.map((l, i) => l.name.replace(/[^A-Za-z0-9$_-]+/g, "_").slice(0, 31) || `SKETCH_${i + 1}`);

  put(0, "SECTION", 2, "HEADER", 9, "$ACADVER", 1, "AC1009", 9, "$INSUNITS", 70, 4, 0, "ENDSEC");
  const dimensioned = layers.some((l) => l.drawing);
  const dashed = layers.some((l) => l.hidden?.length);
  const all = [...names, ...(dimensioned ? ["DIM", "CENTER"] : []), ...(dashed ? ["HIDDEN"] : [])];
  put(0, "SECTION", 2, "TABLES");
  put(0, "TABLE", 2, "LTYPE", 70, 2, 0, "LTYPE", 2, "CONTINUOUS", 70, 0, 3, "Solid line", 72, 65, 73, 0, 40, "0.0");
  put(0, "LTYPE", 2, "DASHED", 70, 0, 3, "Hidden line", 72, 65, 73, 2, 40, "4.5", 49, "3.0", 49, "-1.5", 0, "ENDTAB");
  put(0, "TABLE", 2, "LAYER", 70, all.length);
  all.forEach((n, i) => put(0, "LAYER", 2, n, 70, 0, 62, (i % 6) + 1, 6, n === "HIDDEN" ? "DASHED" : "CONTINUOUS"));
  put(0, "ENDTAB", 0, "ENDSEC");

  // each dimension draws itself from its own anonymous block
  const dims = layers.flatMap((l) => (l.drawing?.dimensions ?? []).map((d) => ({ d, h: l.drawing!.textHeight, offset: l.offset ?? ([0, 0] as Vec2) })));
  const shapes = dims.map((x) => dimensionShape(x.d, x.h));
  if (dims.length) {
    put(0, "SECTION", 2, "BLOCKS");
    shapes.forEach((shape, i) => {
      offset = dims[i].offset;
      put(0, "BLOCK", 8, "0", 2, `*D${i}`, 70, 1);
      put(10, "0.0", 20, "0.0", 30, "0.0", 3, `*D${i}`);
      for (const [a, b] of shape.lines) line("DIM", a, b);
      put(0, "TEXT", 8, "DIM");
      at(10, shape.textAt);
      put(40, num(dims[i].h), 1, shape.text, 50, num(shape.rotation), 72, 1, 73, 2);
      at(11, shape.textAt);
      put(0, "ENDBLK", 8, "0");
    });
    put(0, "ENDSEC");
  }
  offset = [0, 0];
  put(0, "SECTION", 2, "ENTITIES");
  shapes.forEach((shape, i) => {
    offset = dims[i].offset;
    put(0, "DIMENSION", 8, "DIM", 2, `*D${i}`);
    at(10, shape.def);
    at(11, shape.textAt);
    put(70, 32 + shape.type, 1, shape.text);
    if (shape.type === 0) {
      at(13, shape.points[0]);
      at(14, shape.points[1]);
      put(50, num(shape.rotation));
    } else {
      at(15, shape.points[0]);
      put(40, num(0));
    }
  });

  layers.forEach((layer, i) => {
    const name = names[i];
    offset = layer.offset ?? [0, 0];
    for (const [a, b] of layer.drawing?.centreLines ?? []) line("CENTER", a, b);
    const polyline = (points: Vec2[], closed: boolean, on = name) => {
      const name = on;
      put(0, "POLYLINE", 8, name, 66, 1, 70, closed ? 1 : 0);
      for (const p of points) {
        put(0, "VERTEX", 8, name);
        at(10, p);
      }
      put(0, "SEQEND", 8, name);
    };
    for (const c of layer.drawing?.centreCircles ?? []) {
      put(0, "CIRCLE", 8, "CENTER");
      at(10, c.center);
      put(40, num(c.radius));
    }
    for (const t of layer.texts ?? []) {
      put(0, "TEXT", 8, name);
      at(10, t.at);
      put(40, num(t.height), 1, t.text);
    }
    for (const [list, on] of [[layer.segments, name], [layer.hidden ?? [], "HIDDEN"]] as const)
    for (const s of list) {
      if (s.type === "line") {
        put(0, "LINE", 8, on);
        at(10, s.a);
        at(11, s.b);
      } else if (s.type === "circle") {
        put(0, "CIRCLE", 8, on);
        at(10, s.center);
        put(40, num(s.radius));
      } else if (s.type === "arc") {
        const c = circleThrough(s.start, s.mid, s.end);
        if (!c) {
          polyline([s.start, s.end], false, on);
          continue;
        }
        // DXF arcs run counter-clockwise from the first angle to the second
        const ccw = (s.mid[0] - s.start[0]) * (s.end[1] - s.start[1]) - (s.mid[1] - s.start[1]) * (s.end[0] - s.start[0]) > 0;
        const [from, to] = ccw ? [s.start, s.end] : [s.end, s.start];
        put(0, "ARC", 8, on);
        at(10, c);
        put(40, num(Math.hypot(s.start[0] - c[0], s.start[1] - c[1])), 50, num(degrees(c, from)), 51, num(degrees(c, to)));
      } else polyline(sampleSegment(s, { chordTol: 0.01, maxSegments: 2000 }), false, on);
    }
    for (const p of layer.polylines ?? []) polyline(p.points, p.closed);
  });

  put(0, "ENDSEC", 0, "EOF");
  return out.join("\r\n") + "\r\n";
}

interface DimensionShape {
  /** DXF dimension type: 0 linear, 3 diameter, 4 radius */
  type: 0 | 3 | 4;
  def: Vec2;
  points: Vec2[];
  lines: [Vec2, Vec2][];
  text: string;
  textAt: Vec2;
  rotation: number;
}

/** Two decimals; 119.99 from a faceted circle reads as 120. */
const size = (v: number) => {
  const tenth = Math.round(v * 10) / 10;
  return String(Math.abs(v - tenth) < 0.015 ? tenth : Math.round(v * 100) / 100);
};

/** Open arrow head with its tip at `tip`, pointing along `dir` (unit vector). */
function arrow(tip: Vec2, dir: Vec2, length: number): [Vec2, Vec2][] {
  return [1, -1].map((side): [Vec2, Vec2] => [
    tip,
    [tip[0] - length * dir[0] - side * 0.25 * length * dir[1], tip[1] - length * dir[1] + side * 0.25 * length * dir[0]],
  ]);
}

function dimensionShape(d: Dimension, h: number): DimensionShape {
  if (d.kind === "linear") {
    const k = d.axis, o = 1 - k;
    const on = (p: Vec2): Vec2 => (k === 0 ? [p[0], d.line] : [d.line, p[1]]);
    const a = on(d.p1), b = on(d.p2);
    const dir: Vec2 = k === 0 ? [1, 0] : [0, 1];
    const past = (p: Vec2, q: Vec2): [Vec2, Vec2] => {
      const end: Vec2 = [q[0], q[1]];
      end[o] += Math.sign(q[o] - p[o]) * h * 0.5;
      return [p, end];
    };
    const mid: Vec2 = [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
    mid[o] += k === 0 ? h * 0.8 : -h * 0.8;
    return {
      type: 0,
      def: b,
      points: [d.p1, d.p2],
      lines: [past(d.p1, a), past(d.p2, b), [a, b], ...arrow(a, [-dir[0], -dir[1]], h), ...arrow(b, dir, h)],
      text: size(Math.abs(d.p2[k] - d.p1[k])),
      textAt: mid,
      rotation: k * 90,
    };
  }
  const u: Vec2 = [Math.cos(d.angle), Math.sin(d.angle)];
  const at = (r: number): Vec2 => [d.center[0] + r * u[0], d.center[1] + r * u[1]];
  const rim = at(d.radius), end = at(d.radius + h * 2);
  const diameter = d.kind === "diameter";
  return {
    type: diameter ? 3 : 4,
    def: diameter ? at(-d.radius) : d.center,
    points: [rim],
    lines: [[rim, end], ...arrow(rim, [-u[0], -u[1]], h)],
    text: d.text ?? (diameter ? `%%c${size(2 * d.radius)}` : `R${size(d.radius)}`),
    textAt: at(d.radius + h * 3.2),
    rotation: 0,
  };
}
