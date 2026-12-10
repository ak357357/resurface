/**
 * Turns body feature definitions into kernel calls. Each body owns at most one live kernel
 * shape; re-evaluation releases the previous one. Bodies can depend on sketches and on other
 * bodies (booleans, fillets, mirror).
 */
import { buildRadial } from "../cad/radialBuild";
import type { BodyEntity, FeatureDef, Sketch3DEntity, SketchEntity } from "../core/entities";
import type { Frame, Profile2D } from "../core/types";
import { cross, normalize, sub } from "../core/vec";
import type { KernelClient } from "../cad/KernelClient";
import type { BodyTessellation } from "../viewer/views";
import type { App } from "./App";
import { lazy } from "./lazy";

export function featureDependencies(f: FeatureDef): string[] {
  switch (f.type) {
    case "extrude":
    case "revolve":
      return [f.sketchId, f.cutFrom, f.joinTo].filter((id): id is string => !!id);
    case "sweep":
      return [f.pathId, f.sketchId, f.cutFrom].filter((id): id is string => !!id);
    case "pattern":
    case "split":
    case "thicken":
      return [f.baseId];
    case "loft":
      return f.sketchIds;
    case "boolean":
      return [f.targetId, f.toolId];
    case "fillet":
    case "chamfer":
    case "mirror":
      return [f.baseId];
    default:
      return [];
  }
}

/** Subtract a freshly built tool shape from the target body (cut extrude / revolve / sweep). */
export async function applyCut(app: App, k: KernelClient, cutFrom: string | undefined, tool: number): Promise<number> {
  if (!cutFrom) return tool;
  try {
    return await k.boolean("cut", await app.features.ensureShape(cutFrom), tool, { simplify: true });
  } finally {
    void k.release(tool);
  }
}

/** Merge a freshly built boss into the target body. */
export async function applyJoin(app: App, k: KernelClient, joinTo: string | undefined, tool: number): Promise<number> {
  if (!joinTo) return tool;
  try {
    return await k.boolean("union", await app.features.ensureShape(joinTo), tool, { simplify: true });
  } finally {
    void k.release(tool);
  }
}

export async function buildSweep(app: App, k: KernelClient, f: Extract<FeatureDef, { type: "sweep" }>): Promise<number> {
  const path = app.doc.get<Sketch3DEntity>(f.pathId);
  const curve = path?.curves[f.curve];
  if (!curve) throw new Error("The path curve used by this sweep was deleted");
  let frame: Frame;
  let profile: Profile2D;
  if (f.sketchId) {
    const sk = app.doc.get<SketchEntity>(f.sketchId);
    if (!sk) throw new Error("The profile sketch was deleted");
    const { extractProfiles } = await lazy<typeof import("../sketch/profiles")>("../sketch/profiles.ts");
    frame = sk.frame;
    profile = extractProfiles(sk.sketch).profile;
    if (!profile.loops.length) throw new Error("The profile sketch needs a closed loop");
  } else {
    if (!(f.diameter > 0)) throw new Error("Diameter must be positive");
    const [p0, p1] = curve.points;
    const z = normalize(sub(p1, p0));
    const x = normalize(cross(Math.abs(z[2]) < 0.9 ? [0, 0, 1] : [1, 0, 0], z));
    frame = { origin: p0, xAxis: x, yAxis: cross(z, x), zAxis: z };
    profile = { loops: [[{ type: "circle", center: [0, 0], radius: f.diameter / 2 }]] };
  }
  const points = curve.closed ? [...curve.points, curve.points[0]] : curve.points;
  const tool = await k.sweep({ frame, profile, path: { points }, frenet: path!.helix });
  return applyCut(app, k, f.cutFrom, tool);
}

export async function buildPattern(app: App, k: KernelClient, f: Extract<FeatureDef, { type: "pattern" }>): Promise<number> {
  const base = await app.features.ensureShape(f.baseId);
  return f.kind === "linear"
    ? k.linearPattern(base, f.axisDir, f.count, f.value, { fuse: true })
    : k.circularPattern(base, f.axisOrigin, f.axisDir, f.count, f.value, { fuse: true });
}

/** Cut a body with a plane, keeping one side (by subtracting a large block) or both pieces. */
export async function buildSplit(app: App, k: KernelClient, f: Extract<FeatureDef, { type: "split" }>): Promise<number> {
  const base = await app.features.ensureShape(f.baseId);
  const { bbox } = await k.info(base);
  const n = normalize(f.planeNormal);
  const mid = bbox.min.map((v, i) => (v + bbox.max[i]) / 2) as typeof n;
  const diag = Math.hypot(...sub(bbox.max, bbox.min));
  // centre of the cutting plane next to the body, so the block surely covers it
  const off = sub(mid, f.planeOrigin);
  const d = off[0] * n[0] + off[1] * n[1] + off[2] * n[2];
  const origin = mid.map((v, i) => v - d * n[i]) as typeof n;
  const x = normalize(cross(Math.abs(n[2]) < 0.9 ? [0, 0, 1] : [1, 0, 0], n));
  const frame: Frame = { origin, xAxis: x, yAxis: cross(n, x), zAxis: n };
  const h = diag + Math.abs(d);
  const square: Profile2D = { loops: [[
    { type: "line", a: [-h, -h], b: [h, -h] }, { type: "line", a: [h, -h], b: [h, h] },
    { type: "line", a: [h, h], b: [-h, h] }, { type: "line", a: [-h, h], b: [-h, -h] },
  ]] };
  const tool = f.keep === "both"
    ? await k.primitiveFace({ kind: "plane", origin, normal: n }, { size: 2 * h })
    : await k.extrude({ frame, profile: square, distance: f.keep === "front" ? -h : h });
  try {
    return f.keep === "both" ? await k.split(base, tool) : await k.boolean("cut", base, tool);
  } finally {
    void k.release(tool);
  }
}

export class FeatureEvaluator {
  /** body id -> kernel shape id */
  private shapes = new Map<string, number>();
  private pending = new Map<string, Promise<number>>();

  constructor(private app: App) {}

  shapeOf(bodyId: string): number | undefined {
    return this.shapes.get(bodyId);
  }

  /** Kernel shape for a body, evaluating if needed (used by dependants and export). */
  async ensureShape(bodyId: string): Promise<number> {
    const existing = this.shapes.get(bodyId);
    if (existing !== undefined) return existing;
    const p = this.pending.get(bodyId);
    if (p) return p;
    const body = this.app.doc.get<BodyEntity>(bodyId);
    if (!body || body.kind !== "body") throw new Error("Missing body dependency");
    return this.build(body);
  }

  private async kernel(): Promise<KernelClient> {
    return this.app.getKernel();
  }

  private sketch(id: string): SketchEntity {
    const s = this.app.doc.get<SketchEntity>(id);
    if (!s || s.kind !== "sketch") throw new Error("The sketch used by this feature was deleted");
    return s;
  }

  private async build(body: BodyEntity): Promise<number> {
    const run = (async () => {
      const k = await this.kernel();
      const { extractProfiles } = await lazy<typeof import("../sketch/profiles")>("../sketch/profiles.ts");
      const f = body.feature;
      let id: number;
      switch (f.type) {
        case "extrude": {
          const sk = this.sketch(f.sketchId);
          const { profile, openWires } = extractProfiles(sk.sketch);
          if (profile.loops.length && f.solid) {
            id = await k.extrude({ frame: sk.frame, profile, distance: f.distance, distance2: f.distance2, solid: true, draftDeg: f.draftDeg });
          } else if (profile.loops.length) {
            id = await k.extrude({ frame: sk.frame, profile, distance: f.distance, distance2: f.distance2, solid: false });
          } else if (openWires.length) {
            id = await k.extrudeWire({ frame: sk.frame, wire: openWires[0], distance: f.distance, distance2: f.distance2 });
          } else throw new Error("Sketch has no geometry to extrude");
          id = await applyCut(this.app, k, f.cutFrom, id);
          id = await applyJoin(this.app, k, f.joinTo, id);
          break;
        }
        case "revolve": {
          const sk = this.sketch(f.sketchId);
          const { profile, openWires } = extractProfiles(sk.sketch);
          if (profile.loops.length) {
            id = await k.revolve({ frame: sk.frame, profile, axisOrigin: f.axisOrigin, axisDir: f.axisDir, angleDeg: f.angleDeg, solid: f.solid });
          } else if (openWires.length) {
            id = await k.revolve({ frame: sk.frame, wire: openWires[0], axisOrigin: f.axisOrigin, axisDir: f.axisDir, angleDeg: f.angleDeg, solid: false });
          } else throw new Error("Sketch has no geometry to revolve");
          id = await applyCut(this.app, k, f.cutFrom, id);
          id = await applyJoin(this.app, k, f.joinTo, id);
          break;
        }
        case "sweep":
          id = await buildSweep(this.app, k, f);
          break;
        case "pattern":
          id = await buildPattern(this.app, k, f);
          break;
        case "split":
          id = await buildSplit(this.app, k, f);
          break;
        case "thicken":
          id = await k.thicken(await this.ensureShape(f.baseId), f.thickness);
          break;
        case "fitSurface":
          id = await k.bsplineSurfaceFace({ surface: f.surface });
          break;
        case "freeform": {
          const { mergeRegularRegions, toBicubicPatches } = await lazy<typeof import("../freeform/patches")>("../freeform/patches.ts");
          // fewer, larger NURBS faces (regular grid regions merged) are friendlier to downstream CAD
          let patches;
          try {
            patches = mergeRegularRegions(f.cage).surfaces;
          } catch {
            patches = toBicubicPatches(f.cage);
          }
          id = await k.bsplinePatchesToShape({ surfaces: patches, sewTolerance: 1e-3, makeSolid: f.solid });
          break;
        }
        case "primitive":
          id = await k.primitiveFace(f.def, { size: f.size });
          break;
        case "converted": {
          const raw = await k.deserialize(f.brep);
          if (f.matrix) {
            id = await k.transform(raw, f.matrix);
            void k.release(raw);
          } else id = raw;
          break;
        }
        case "loft": {
          if (f.radial) {
            id = await buildRadial(k, f.radial);
            break;
          }
          const sections = f.sketchIds.map((sid) => {
            const sk = this.sketch(sid);
            return { frame: sk.frame, profile: extractProfiles(sk.sketch).profile };
          });
          id = await k.loft({ sections, solid: f.solid });
          break;
        }
        case "boolean": {
          const a = await this.ensureShape(f.targetId);
          const b = await this.ensureShape(f.toolId);
          id = await k.boolean(f.op, a, b);
          break;
        }
        case "fillet":
          id = await k.fillet(await this.ensureShape(f.baseId), f.edges, f.radius);
          break;
        case "chamfer":
          id = await k.chamfer(await this.ensureShape(f.baseId), f.edges, f.distance);
          break;
        case "mirror":
          id = await k.mirror(await this.ensureShape(f.baseId), { origin: f.planeOrigin, normal: f.planeNormal });
          break;
      }
      return id;
    })();
    this.pending.set(body.id, run);
    try {
      const id = await run;
      const prev = this.shapes.get(body.id);
      this.shapes.set(body.id, id);
      if (prev !== undefined && prev !== id) void (await this.kernel()).release(prev);
      return id;
    } finally {
      this.pending.delete(body.id);
    }
  }

  /** Evaluate (rebuild) a body and return its tessellation for display. */
  async evaluate(body: BodyEntity): Promise<BodyTessellation> {
    // drop the cached shape so the body is rebuilt from its (possibly changed) inputs
    const prev = this.shapes.get(body.id);
    this.shapes.delete(body.id);
    try {
      const id = await this.build(body);
      const k = await this.kernel();
      if (prev !== undefined && prev !== id) void k.release(prev);
      return await k.tessellate(id, { linearDeflection: 0.05, angularDeflectionDeg: 12 });
    } catch (e) {
      if (prev !== undefined) void (await this.kernel()).release(prev);
      throw e;
    }
  }

  release(bodyId: string): void {
    const id = this.shapes.get(bodyId);
    this.shapes.delete(bodyId);
    if (id !== undefined) void this.kernel().then((k) => k.release(id));
  }
}
