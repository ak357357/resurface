/** STEP / IGES / STL export. */
import type { App } from "../app/App";
import { writeSTLBinary } from "../mesh/io/stl";
import { saveFile } from "./files";
import { referenceShapes } from "./referenceExport";
import { writeDxf, type DxfLayer } from "../sketch/dxf";
import { drawSketch } from "../sketch/drawing";
import { buildSheet } from "../sketch/sheet";
import { entityToSegments } from "../sketch/model";
import { extractProfiles } from "../sketch/profiles";
import { simplifyPolyline } from "../sketch/simplify";
import type { KernelClient } from "../cad/KernelClient";

function projectName(app: App): string {
  const m = app.doc.ofKind("mesh")[0];
  return (m?.name ?? "resurface").replace(/[^\w\-. ]+/g, "_");
}

async function bodyShapes(app: App, visibleOnly = true) {
  const bodies = app.doc.ofKind("body").filter((b) => !visibleOnly || b.visible);
  if (!bodies.length && visibleOnly) throw new Error("There are no visible CAD bodies to export");
  const shapes: { id: number; name: string }[] = [];
  for (const b of bodies) {
    try {
      shapes.push({ id: await app.features.ensureShape(b.id), name: b.name });
    } catch (e) {
      throw new Error(`${b.name} could not be built: ${e instanceof Error ? e.message : e}`);
    }
  }
  return shapes;
}

/** STEP / IGES content: visible bodies plus visible reference geometry. */
async function withCadShapes<T>(app: App, write: (k: KernelClient, shapes: { id: number; name: string }[]) => Promise<T>): Promise<T> {
  const k = await app.getKernel();
  const bodies = app.doc.ofKind("body").some((b) => b.visible) ? await bodyShapes(app) : [];
  const refs = await referenceShapes(app, k);
  try {
    if (!bodies.length && !refs.length) throw new Error("There is nothing visible to export");
    return await write(k, [...bodies, ...refs]);
  } finally {
    for (const r of refs) void k.release(r.id);
  }
}

export async function runExport(app: App, id: string): Promise<void> {
  switch (id) {
    case "exportStlMesh": {
      const m = app.activeMesh();
      if (!m) throw new Error("No mesh to export");
      const data = await app.busy("Writing STL", () => writeSTLBinary(m.mesh, `Resurface export: ${m.name}`));
      if (data && (await saveFile(data, `${m.name}.stl`, "model/stl"))) app.toast("success", `Saved ${m.name}.stl`);
      return;
    }
    case "exportStep": {
      const text = await app.busy("Exporting STEP", () => withCadShapes(app, (k, shapes) => k.exportSTEP(shapes)));
      if (text && (await saveFile(text, `${projectName(app)}.step`, "model/step"))) app.toast("success", "STEP file saved");
      return;
    }
    case "exportDxf":
    case "exportDrawing": {
      const drawing = id === "exportDrawing";
      let x: number | null = null; // right edge of the previous view on the sheet
      let sketches = app.doc.ofKind("sketch").filter((e) => e.visible);
      if (!sketches.length) {
        const hidden = app.doc.ofKind("sketch");
        if (!hidden.length) throw new Error("There are no sketches yet. Make one with Sketch → 2D Sketch.");
        if (!confirm(`All ${hidden.length} sketches are hidden. Export them anyway?`)) return;
        sketches = hidden;
      }
      const layers = sketches.flatMap((e): DxfLayer[] => {
        const { profile, openWires } = extractProfiles(e.sketch);
        const segments = [...profile.loops.flat(), ...openWires.flatMap((w) => w.segments)];
        if (!drawing) {
          // a section that has not been sketched yet goes out as polylines
          const polylines = segments.length ? [] : e.sections.map((s) => ({ points: simplifyPolyline(s.points), closed: s.closed }));
          return segments.length || polylines.length ? [{ name: e.name, segments, polylines }] : [];
        }
        // arcs that carry a radius dimension in the sketch get one on the drawing too
        const sized = new Set(e.sketch.constraints.filter((c) => c.type === "radius").flatMap((c) => c.refs));
        const arcs = e.sketch.entities.filter((g) => sized.has(g.id) && !g.construction).flatMap((g) => entityToSegments(e.sketch, g));
        const view = drawSketch(segments, arcs);
        if (!view) return [];
        // several views sit side by side
        const offset: [number, number] = [x === null ? 0 : x - view.min[0], 0];
        x = view.max[0] + offset[0];
        return [{ name: e.name, segments, drawing: view, offset }];
      });
      if (!layers.length) throw new Error("The sketches are empty: draw or auto fit some lines, arcs or circles first");
      const file = `${projectName(app)}${drawing ? "-drawing" : ""}.dxf`;
      if (await saveFile(writeDxf(layers), file, "application/dxf"))
        app.toast("success", `${drawing ? "Drawing" : "DXF"} saved: ${layers.length} sketch${layers.length > 1 ? "es, one layer each" : ""}`);
      return;
    }
    case "exportSheet": {
      const text = await app.busy("Drawing the views", async () => {
        const k = await app.getKernel();
        const parts = [];
        for (const s of await bodyShapes(app)) parts.push(await k.tessellate(s.id, { linearDeflection: 0.02, angularDeflectionDeg: 6 }));
        const positions = new Float32Array(parts.reduce((n, p) => n + p.positions.length, 0));
        const indices = new Uint32Array(parts.reduce((n, p) => n + p.indices.length, 0));
        let v = 0, i = 0;
        for (const p of parts) {
          positions.set(p.positions, v * 3);
          for (const x of p.indices) indices[i++] = x + v;
          v += p.positions.length / 3;
        }
        const now = new Date();
        return writeDxf(buildSheet({ positions, indices }, { title: projectName(app), date: now.toLocaleDateString("en-GB") }));
      });
      if (text && (await saveFile(text, `${projectName(app)}-A3.dxf`, "application/dxf"))) app.toast("success", "A3 drawing saved");
      return;
    }
    case "exportIges": {
      const text = await app.busy("Exporting IGES", () => withCadShapes(app, (k, shapes) => k.exportIGES(shapes)));
      if (text && (await saveFile(text, `${projectName(app)}.igs`, "model/iges"))) app.toast("success", "IGES file saved");
      return;
    }
    case "exportStlCad": {
      const data = await app.busy("Exporting STL", async () => {
        const k = await app.getKernel();
        // print quality: 0.01 mm chordal error, 5° max angle between facets on curves
        return k.exportSTL(await bodyShapes(app), { linearDeflection: 0.01, angularDeflectionDeg: 5 });
      });
      if (data && (await saveFile(data, `${projectName(app)}-cad.stl`, "model/stl"))) app.toast("success", "STL saved");
      return;
    }
  }
}
