/** Reverse-engineering commands: hole / PCD detection and turned-part profile. */
import type { App } from "../app/App";
import { newId } from "../core/document";
import type { PrimitiveEntity, RefLineEntity, Sketch3DEntity, SketchEntity } from "../core/entities";
import type { Frame, Vec3 } from "../core/types";
import { add, cross, dot, normalize, scale, sub } from "../core/vec";
import type { BoltCircle, Hole } from "../convert/holes";
import { metricMatch } from "../convert/holes";
import { helixPoints } from "../cad/helix";
import type { DetectedHelix } from "../fit/helix";
import { autoSketch } from "../sketch/fit2d";
import { bounds2, densify, halfProfile } from "../sketch/halfProfile";
import { addCircle, addLine, addPoint, createSketch, ensureOrigin, findNearest } from "../sketch/model";
import { compute } from "../app/compute";
import { computeSection } from "./sketchTool";
import { mergeSketch } from "../sketch/merge";
import type { AutoAlignResult } from "../fit/autoAlign";

const perpendicular = (z: Vec3): Vec3 => normalize(cross(Math.abs(z[2]) < 0.9 ? [0, 0, 1] : [1, 0, 0], z));

export async function detectHolesCommand(app: App): Promise<void> {
  const mesh = app.activeMesh();
  if (!mesh) throw new Error("Import a scan first");
  await app.busy("Finding holes", async () => {
    const { holes, circles } = await compute.run<{ holes: Hole[]; circles: BoltCircle[] }>("detectHoles", { mesh: mesh.mesh });
    if (!holes.length) return void app.toast("info", "No round holes found");
    app.doc.transact("Detect holes", () => {
      for (const h of holes) {
        const size = metricMatch(h.diameter);
        const name = app.doc.uniqueName(`Hole Ø${h.diameter.toFixed(2)} x ${h.depth.toFixed(2)}${size ? ` (${size})` : ""}`);
        app.doc.add<PrimitiveEntity>({ id: newId("r"), kind: "primitive", name, visible: true, def: h.def, meshId: mesh.id, displaySize: h.diameter });
        const ext = h.depth * 0.2 + 1;
        app.doc.add<RefLineEntity>({ id: newId("l"), kind: "refline", name: app.doc.uniqueName(`${name} axis`), visible: true, def: { kind: "line", origin: h.center, direction: h.def.axis }, tMin: -h.depth / 2 - ext, tMax: h.depth / 2 + ext });
      }
      for (const c of circles) {
        const x = perpendicular(c.axis);
        const frame: Frame = { origin: c.center, xAxis: x, yAxis: cross(c.axis, x), zAxis: c.axis };
        const sketch = createSketch();
        ensureOrigin(sketch);
        addCircle(sketch, "origin", c.diameter / 2);
        const name = app.doc.uniqueName(`PCD ${c.diameter.toFixed(2)} x${c.count}${c.equallySpaced ? " equal" : ""}`);
        app.doc.add<SketchEntity>({ id: newId("s"), kind: "sketch", name, visible: true, frame, sketch, sections: [] });
      }
    });
    (await import("./holeTable")).showHoleTable(app, holes, circles);
    app.toast("success", `${holes.length} holes and ${circles.length} bolt circles found`);
  });
}

/** Axis from the selected line / cylinder / cone, else the only one in the model. */
function turningAxis(app: App): { origin: Vec3; dir: Vec3 } {
  const axisOf = (id: string | null | undefined) => {
    const e = app.doc.get(id ?? "");
    if (e?.kind === "refline") return { origin: e.def.origin, dir: e.def.direction };
    if (e?.kind === "primitive" && e.def.kind === "cylinder") return { origin: e.def.origin, dir: e.def.axis };
    if (e?.kind === "primitive" && e.def.kind === "cone") return { origin: e.def.apex, dir: e.def.axis };
    return null;
  };
  const picked = axisOf(app.ui.get().activeEntityId);
  if (picked) return picked;
  const lines = app.doc.ofKind("refline");
  if (lines.length === 1) return { origin: lines[0].def.origin, dir: lines[0].def.direction };
  throw new Error("Select the turning axis in the model tree first (fit a cylinder to the main diameter)");
}

export async function turnedProfileCommand(app: App): Promise<void> {
  const mesh = app.activeMesh();
  if (!mesh) throw new Error("Import a scan first");
  const ax = turningAxis(app);
  const dir = normalize(ax.dir);
  const P = mesh.mesh.positions;
  // put the sketch origin on the axis at the lower end of the part
  let low = Infinity;
  for (let i = 0; i < P.length; i += 3) low = Math.min(low, dot(sub([P[i], P[i + 1], P[i + 2]], ax.origin), dir));
  const x = perpendicular(dir);
  const frame: Frame = { origin: add(ax.origin, scale(dir, low)), xAxis: x, yAxis: dir, zAxis: cross(x, dir) };
  const chains = halfProfile(computeSection(app, mesh.id, frame));
  if (!chains.length) throw new Error("The scan has no section through this axis");

  const sketch = createSketch();
  ensureOrigin(sketch);
  const pointAt = (p: [number, number]) => findNearest(sketch, p, 0.2, { pointsOnly: true })?.id ?? addPoint(sketch, p);
  const all = chains.flatMap((c) => c.points);
  const box = bounds2(all);
  const extent = box.max[0] + box.max[1] - box.min[1];
  const spacing = Math.max(0.05, extent / 400);
  for (const c of chains) {
    mergeSketch(sketch, autoSketch(densify(c, spacing), { tolerance: 0.1, closed: c.closed, horizontalVertical: true }), pointAt);
    if (c.closed) continue;
    const [a, b] = [pointAt(c.points[0]), pointAt(c.points[c.points.length - 1])];
    if (a !== b) addLine(sketch, a, b); // close along the axis
  }
  const e = app.doc.transact("Turned profile", () =>
    app.doc.add<SketchEntity>({ id: newId("s"), kind: "sketch", name: app.doc.uniqueName("Turned profile"), visible: true, frame, sketch, sections: chains }),
  );
  app.setActiveEntity(e.id);
  app.toast("success", "Half profile created. Check it, then use Revolve with the Sketch Y axis.");
}

export async function autoHelixCommand(app: App): Promise<void> {
  const mesh = app.activeMesh();
  const rt = mesh ? app.sync?.meshRuntime(mesh.id) : undefined;
  if (!mesh || !rt) throw new Error("Import a scan first");
  await app.busy("Detecting helix", async () => {
    const h = await compute.run<DetectedHelix>("detectHelix", { mesh: mesh.mesh, triangles: rt.selectionCount ? rt.selectedTriangles() : undefined });
    const name = app.doc.uniqueName(`Helix R${h.radius.toFixed(2)} P${h.pitch.toFixed(2)} T${h.turns.toFixed(1)} ${h.leftHand ? "LH" : "RH"}`);
    const length = h.pitch * h.turns;
    const e = app.doc.transact("Auto helix", () => {
      app.doc.add<RefLineEntity>({ id: newId("l"), kind: "refline", name: app.doc.uniqueName(`${name} axis`), visible: true, def: { kind: "line", origin: h.origin, direction: h.axis }, tMin: -h.pitch, tMax: length + h.pitch });
      return app.doc.add<Sketch3DEntity>({ id: newId("s3"), kind: "sketch3d", name, visible: true, curves: [{ points: helixPoints(h), closed: false }], meshId: mesh.id, helix: true });
    });
    rt.clearSelection();
    app.setActiveEntity(e.id);
    app.toast("success", `Helix: outer Ø${h.outerDiameter.toFixed(2)}, inner Ø${h.innerDiameter.toFixed(2)}, pitch ${h.pitch.toFixed(3)}, ${h.turns.toFixed(1)} turns, ${h.leftHand ? "left" : "right"} hand`);
  });
}

/** Move the scan, with everything built on it, to a sensible coordinate system. */
export async function autoAlignCommand(app: App): Promise<void> {
  const mesh = app.activeMesh();
  if (!mesh) throw new Error("Import a scan first");
  await app.busy("Aligning", async () => {
    const r = await compute.run<AutoAlignResult>("autoAlign", { mesh: mesh.mesh });
    app.transformEntities(app.doc.all().map((e) => e.id), r.matrix, "Auto align");
    app.viewer?.fitAll("iso");
    const z = r.z === "flat face" ? "largest face on Z = 0" : "no large flat face, used the shape";
    const x = r.x === "side walls" ? "walls along X/Y" : r.x === "shape" ? "long side along X" : "round part, rotation about Z not fixed";
    app.toast("success", `Aligned: ${z}; ${x}; origin at ${r.origin === "centre" ? "the middle" : "the bore / shaft axis"}. Check the view, Ctrl+Z to undo.`, 8000);
  });
}
