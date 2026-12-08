import type { Vec2 } from "../core/types";
import { addArc, addCircle, addConstraint, addLine, addPoint, addSpline, type Sketch } from "./model";

/** Copy another sketch's points/entities/constraints into `s`, merging coincident endpoints. */
export function mergeSketch(s: Sketch, sub: Sketch, pointAt: (p: Vec2) => string): number {
  const map = new Map<string, string>();
  const endpointIds = new Set<string>();
  for (const e of sub.entities) {
    if (e.type === "line") [e.p1, e.p2].forEach((id) => endpointIds.add(id));
    if (e.type === "arc") [e.start, e.end].forEach((id) => endpointIds.add(id));
  }
  for (const p of sub.points) {
    map.set(p.id, endpointIds.has(p.id) ? pointAt([p.x, p.y]) : addPoint(s, [p.x, p.y]));
  }
  const entMap = new Map<string, string>();
  for (const e of sub.entities) {
    let id: string;
    if (e.type === "line") id = addLine(s, map.get(e.p1)!, map.get(e.p2)!, { construction: e.construction });
    else if (e.type === "arc") id = addArc(s, map.get(e.center)!, map.get(e.start)!, map.get(e.end)!, { construction: e.construction });
    else if (e.type === "circle") id = addCircle(s, map.get(e.center)!, e.radius, { construction: e.construction });
    else id = addSpline(s, e.points.map((p) => map.get(p)!), { closed: e.closed, construction: e.construction });
    entMap.set(e.id, id);
  }
  for (const c of sub.constraints) {
    const refs = c.refs.map((r) => map.get(r) ?? entMap.get(r) ?? r);
    try {
      addConstraint(s, { ...c, id: undefined, refs } as never);
    } catch {
      /* skip constraints that do not apply after merging */
    }
  }
  return sub.entities.length;
}
