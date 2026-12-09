/** STEP / IGES / STL export. */
import type { App } from "../app/App";
import { writeSTLBinary } from "../mesh/io/stl";
import { saveFile } from "./files";
import { referenceShapes } from "./referenceExport";
import { writeDxf } from "../sketch/dxf";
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
    case "exportDxf": {
      const layers = app.doc.ofKind("sketch").filter((e) => e.visible).map((e) => {
        const { profile, openWires } = extractProfiles(e.sketch);
        const segments = [...profile.loops.flat(), ...openWires.flatMap((w) => w.segments)];
        // a section that has not been sketched yet goes out as polylines
        const polylines = segments.length ? [] : e.sections.map((s) => ({ points: simplifyPolyline(s.points), closed: s.closed }));
        return { name: e.name, segments, polylines };
      }).filter((l) => l.segments.length || l.polylines.length);
      if (!layers.length) throw new Error("There are no visible sketches to export");
      if (await saveFile(writeDxf(layers), `${projectName(app)}.dxf`, "application/dxf"))
        app.toast("success", `DXF saved: ${layers.length} sketch${layers.length > 1 ? "es, one layer each" : ""}`);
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
