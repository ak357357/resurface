/** Visible reference geometry (primitives, axes, points, sections, sketches) as CAD shapes. */
import type { App } from "../app/App";
import type { KernelClient } from "../cad/KernelClient";
import type { CurvesArgs } from "../cad/kernelTypes";
import type { Entity } from "../core/entities";
import { frameToWorld } from "../core/vec";
import { extractProfiles } from "../sketch/profiles";
import { simplifyPolyline } from "../sketch/simplify";

function curvesOf(e: Entity): CurvesArgs | null {
  switch (e.kind) {
    case "refline": {
      const at = (t: number) => e.def.origin.map((v, i) => v + t * e.def.direction[i]) as [number, number, number];
      return { polylines: [{ points: [at(e.tMin), at(e.tMax)] }] };
    }
    case "refpoint":
      return { polylines: [{ points: [e.def.position] }] };
    case "sketch3d":
      return { polylines: e.curves.map((c) => ({ points: e.helix ? c.points : simplifyPolyline(c.points), closed: c.closed, smooth: e.helix })) };
    case "sketch": {
      const { profile, openWires } = extractProfiles(e.sketch);
      // once the section has been sketched, export the clean geometry only
      const raw = profile.loops.length || openWires.length ? [] : e.sections;
      return {
        polylines: raw.map((sec) => ({ points: simplifyPolyline(sec.points).map((p) => frameToWorld(e.frame, p)), closed: sec.closed })),
        chains: [...profile.loops, ...openWires.map((w) => w.segments)].map((segments) => ({ frame: e.frame, segments })),
      };
    }
    default:
      return null;
  }
}

export async function referenceShapes(app: App, k: KernelClient): Promise<{ id: number; name: string }[]> {
  const out: { id: number; name: string }[] = [];
  for (const e of app.doc.all()) {
    if (!e.visible) continue;
    try {
      if (e.kind === "primitive") {
        out.push({ id: await k.primitiveFace(e.def, { size: 2 * (e.displaySize ?? 50) }), name: e.name });
        continue;
      }
      const c = curvesOf(e);
      if (c && (c.polylines?.length || c.chains?.length)) out.push({ id: await k.curves(c), name: e.name });
    } catch (err) {
      throw new Error(`${e.name} could not be exported (hide it to skip): ${err instanceof Error ? err.message : err}`);
    }
  }
  return out;
}
