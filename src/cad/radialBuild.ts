import type { ShapeId } from "./kernelTypes";
import type { RadialLoft } from "./radialLoft";
import { radialSurfaces } from "./radialSurface";

export interface PatchKernel<T = ShapeId> {
  bsplinePatchesToShape(a: { surfaces: ReturnType<typeof radialSurfaces>["surfaces"]; caps: ReturnType<typeof radialSurfaces>["caps"]; sewTolerance: number; makeSolid: boolean }): T;
}

/** The solid of a radial loft: B-spline patches through the sections, sewn with the two end caps. */
export const buildRadial = <T>(k: PatchKernel<T>, rl: RadialLoft): T => {
  const s = radialSurfaces(rl);
  return k.bsplinePatchesToShape({ surfaces: s.surfaces, caps: s.caps, sewTolerance: 1e-3, makeSolid: true });
};
