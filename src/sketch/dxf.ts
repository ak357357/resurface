/** Minimal DXF (R12) writer for 2D sketches, in millimetres. One layer per sketch. */
import type { Segment2D, Vec2 } from "../core/types";
import { sampleSegment } from "./geom2d";
import { circleThrough } from "./fit2d";

export interface DxfLayer {
  name: string;
  segments: Segment2D[];
  /** raw curves, written as polylines */
  polylines?: { points: Vec2[]; closed: boolean }[];
}

const num = (v: number) => (Math.abs(v) < 5e-7 ? 0 : v).toFixed(6);
const degrees = (c: Vec2, p: Vec2) => ((Math.atan2(p[1] - c[1], p[0] - c[0]) * 180) / Math.PI + 360) % 360;

export function writeDxf(layers: DxfLayer[]): string {
  const out: string[] = [];
  const put = (...pairs: (string | number)[]) => out.push(...pairs.map(String));
  const at = (code: number, p: Vec2) => put(code, num(p[0]), code + 10, num(p[1]), code + 20, "0.0");
  // layer names: R12 allows letters, digits, $ - _
  const names = layers.map((l, i) => l.name.replace(/[^A-Za-z0-9$_-]+/g, "_").slice(0, 31) || `SKETCH_${i + 1}`);

  put(0, "SECTION", 2, "HEADER", 9, "$ACADVER", 1, "AC1009", 9, "$INSUNITS", 70, 4, 0, "ENDSEC");
  put(0, "SECTION", 2, "TABLES", 0, "TABLE", 2, "LAYER", 70, names.length);
  names.forEach((n, i) => put(0, "LAYER", 2, n, 70, 0, 62, (i % 6) + 1, 6, "CONTINUOUS"));
  put(0, "ENDTAB", 0, "ENDSEC", 0, "SECTION", 2, "ENTITIES");

  layers.forEach((layer, i) => {
    const name = names[i];
    const polyline = (points: Vec2[], closed: boolean) => {
      put(0, "POLYLINE", 8, name, 66, 1, 70, closed ? 1 : 0);
      for (const p of points) {
        put(0, "VERTEX", 8, name);
        at(10, p);
      }
      put(0, "SEQEND", 8, name);
    };
    for (const s of layer.segments) {
      if (s.type === "line") {
        put(0, "LINE", 8, name);
        at(10, s.a);
        at(11, s.b);
      } else if (s.type === "circle") {
        put(0, "CIRCLE", 8, name);
        at(10, s.center);
        put(40, num(s.radius));
      } else if (s.type === "arc") {
        const c = circleThrough(s.start, s.mid, s.end);
        if (!c) {
          polyline([s.start, s.end], false);
          continue;
        }
        // DXF arcs run counter-clockwise from the first angle to the second
        const ccw = (s.mid[0] - s.start[0]) * (s.end[1] - s.start[1]) - (s.mid[1] - s.start[1]) * (s.end[0] - s.start[0]) > 0;
        const [from, to] = ccw ? [s.start, s.end] : [s.end, s.start];
        put(0, "ARC", 8, name);
        at(10, c);
        put(40, num(Math.hypot(s.start[0] - c[0], s.start[1] - c[1])), 50, num(degrees(c, from)), 51, num(degrees(c, to)));
      } else polyline(sampleSegment(s, { chordTol: 0.01, maxSegments: 2000 }), false);
    }
    for (const p of layer.polylines ?? []) polyline(p.points, p.closed);
  });

  put(0, "ENDSEC", 0, "EOF");
  return out.join("\r\n") + "\r\n";
}
