/**
 * Add-on to the kernel's loft for turned parts with a helical flight (screws, worms): the part is
 * given as its outer radius at a set of angles for each of a set of axial sections, and one loft
 * through those sections is one valid solid. No boolean is involved, which the kernel cannot do
 * reliably on helical surfaces.
 */
import type { Frame, Loop2D, Vec2, Vec3 } from "../core/types";
import { cross, normalize } from "../core/vec";
import type { LoftArgs } from "./kernelTypes";

export interface RadialLoft {
  origin: Vec3;
  axis: Vec3;
  /** angle 0 of every section */
  xDir: Vec3;
  /** the angles (0 to 2π, ascending) the radii r of each section are taken at */
  angles: number[];
  sections: { z: number; r: number[] }[];
  /** the angles turn with z, in rad per mm (the lead of the flight), so a point stays on the flight */
  twist?: number;
}

const polygon = (pts: Vec2[]): Loop2D => pts.map((a, i) => ({ type: "line", a, b: pts[(i + 1) % pts.length] }));

export function radialFrame(rl: RadialLoft, z: number): Frame {
  const axis = normalize(rl.axis), x = normalize(rl.xDir);
  return { origin: [rl.origin[0] + axis[0] * z, rl.origin[1] + axis[1] * z, rl.origin[2] + axis[2] * z], xAxis: x, yAxis: cross(axis, x), zAxis: axis };
}

export function radialPoints(r: number[], angles: number[], phase = 0): Vec2[] {
  return r.map((v, i): Vec2 => [v * Math.cos(angles[i] + phase), v * Math.sin(angles[i] + phase)]);
}

/** The loft sections for the kernel. */
export function radialSections(rl: RadialLoft): Extract<LoftArgs["sections"], unknown[]> {
  return rl.sections.map((s) => ({ frame: radialFrame(rl, s.z), profile: { loops: [polygon(radialPoints(s.r, rl.angles, (rl.twist ?? 0) * s.z))] } }));
}
