/** Points along a helix. The kernel interpolates them into one smooth spline. */
import type { Vec3 } from "../core/types";
import { cross, normalize } from "../core/vec";

export interface HelixParams {
  origin: Vec3;
  axis: Vec3;
  radius: number;
  pitch: number;
  turns: number;
  leftHand?: boolean;
  /** direction from the axis to the first point (default: any perpendicular) */
  xDir?: Vec3;
}

export function helixPoints(h: HelixParams): Vec3[] {
  if (!(h.radius > 0 && h.pitch > 0 && h.turns > 0)) throw new Error("Radius, pitch and turns must be positive");
  const z = normalize(h.axis);
  const x = h.xDir ? normalize(h.xDir) : normalize(cross(Math.abs(z[2]) < 0.9 ? [0, 0, 1] : [1, 0, 0], z));
  const y = cross(z, x);
  const n = Math.max(8, Math.ceil(h.turns * 36));
  return Array.from({ length: n + 1 }, (_, i) => {
    const t = (h.turns * i) / n;
    const a = 2 * Math.PI * t * (h.leftHand ? -1 : 1);
    const c = h.radius * Math.cos(a), s = h.radius * Math.sin(a), up = h.pitch * t;
    return [0, 1, 2].map((k) => h.origin[k] + c * x[k] + s * y[k] + up * z[k]) as Vec3;
  });
}
