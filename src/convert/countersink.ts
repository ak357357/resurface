/** Countersinks and chamfered hole mouths: a hole that opens out in a cone at one end. */
import type { MeshData, Vec2, Vec3 } from "../core/types";
import { add, cross, dot, normalize, scale, sub } from "../core/vec";
import { sectionMesh } from "../mesh/section";
import type { Chain } from "../sketch/halfProfile";
import { inside, roundLoop } from "./featurePlan";

export interface Countersink {
  /** diameter at the face */
  diameter: number;
  /** included angle of the cone */
  angleDeg: number;
}

export interface HoleAxis {
  origin: Vec3;
  axis: Vec3;
  radius: number;
  hMin: number;
  hMax: number;
}

export interface Mouth extends Countersink {
  /** radius of the straight part of the hole */
  radius: number;
  /** position of the face along the axis */
  at: number;
  /** how far the cone reaches in from the face */
  depth: number;
}

const STEP = 0.25;

/** Returns a function that looks for a countersink at the two ends of a hole. */
export function countersinkFinder(mesh: MeshData): (hole: HoleAxis) => Mouth[] {
  const cache = new Map<string, Vec3[][]>();
  const section = (axis: Vec3, offset: number): Vec3[][] => {
    const key = [...axis.map((v) => v.toFixed(4)), offset.toFixed(3)].join();
    return (
      cache.get(key) ??
      cache
        .set(key, sectionMesh(mesh, { kind: "plane", origin: scale(axis, offset), normal: axis }).filter((l) => l.closed).map((l) => l.points))
        .get(key)!
    );
  };

  return (hole) => {
    const axis = normalize(hole.axis);
    const x = normalize(cross(Math.abs(axis[2]) < 0.9 ? [0, 0, 1] : [1, 0, 0], axis)), y = cross(axis, x);
    const R = hole.radius;
    /** radius of the round hole loop about this axis at height h, nearest to `near` */
    const radiusAt = (h: number, near: number): number | null => {
      const middle = add(hole.origin, scale(axis, h));
      const loops: Chain[] = section(axis, dot(middle, axis)).map((pts) => ({ points: pts.map((p): Vec2 => [dot(sub(p, middle), x), dot(sub(p, middle), y)]), closed: true }));
      let best: number | null = null;
      for (const loop of loops) {
        // the loop must go round the axis and lie in material
        if (!inside([0, 0], loop.points) || loops.filter((o) => o !== loop && inside(loop.points[0], o.points)).length % 2 !== 1) continue;
        const c = roundLoop(loop, Math.max(0.05, R / 40));
        if (!c || Math.hypot(...c.center) > Math.max(0.2, 0.05 * R)) continue;
        if (best === null || Math.abs(c.radius - near) < Math.abs(best - near)) best = c.radius;
      }
      return best;
    };

    const out: Mouth[] = [];
    for (const [end, s] of [[hole.hMin, -1], [hole.hMax, 1]] as const) {
      // a hole measured by its cylinder alone stops where the cone starts: climb out to the face
      let face = end, wide = R;
      const opens = (h: number) => {
        const r = radiusAt(h, wide);
        return r !== null && r - wide > -0.05 && r - wide < 0.7 ? r : null;
      };
      for (let k = 0; k < 120; k++) {
        const r = opens(face + s * STEP);
        if (r === null || r - wide < 0.05) break;
        face += s * STEP;
        wide = r;
      }
      if (face !== end) {
        let beyond = face + s * STEP;
        while (Math.abs(beyond - face) > 0.01) {
          const mid = (face + beyond) / 2, r = opens(mid);
          if (r === null) beyond = mid;
          else [face, wide] = [mid, r];
        }
      }

      const a = 0.15;
      const depthAt = (d: number, near: number) => radiusAt(face - s * d, near);
      const first = depthAt(a, wide), second = first === null ? null : depthAt(a + STEP, first);
      if (first === null || second === null) continue;
      let slope = (first - second) / STEP;
      // included angles from about 45 to 135 degrees
      if (slope < 0.4 || slope > 2.4) continue;
      let last = a + STEP, num = (first - second) * STEP, den = STEP * STEP;
      for (let d = last + STEP; d < 30; d += STEP) {
        const expected = first - slope * (d - a), r = depthAt(d, expected);
        if (r === null || Math.abs(r - expected) > 0.08) break;
        num += (first - r) * (d - a);
        den += (d - a) ** 2;
        slope = num / den;
        last = d;
      }
      // below the cone the hole must go on straight
      const cylinder = depthAt(last + 0.35, first - slope * (last - a));
      if (cylinder === null) continue;
      const further = depthAt(last + 0.85, cylinder);
      if (further !== null && Math.abs(further - cylinder) > 0.1) continue;
      const depth = a + (first - cylinder) / slope;
      const radius = first + slope * a;
      // a rounded edge curves away early; a countersink stays straight most of the way
      if (radius - cylinder < 0.35 || last - a < 0.6 * (depth - a) - STEP) continue;
      // a cone that leads on into a bore of that size joins two diameters; it is not a mouth
      const outside = radiusAt(face + s * 0.4, radius);
      if (outside !== null && Math.abs(outside - radius) < 0.3) continue;
      out.push({ diameter: 2 * radius, angleDeg: (2 * Math.atan(slope) * 180) / Math.PI, radius: cylinder, at: face, depth });
    }
    return out;
  };
}
