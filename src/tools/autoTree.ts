/** Auto Tree: turn a part plan into numbered, editable planes, sketches and features. */
import type { App } from "../app/App";
import { compute } from "../app/compute";
import { newId } from "../core/document";
import type { BodyEntity, FeatureDef, PrimitiveEntity, RefLineEntity, SketchEntity } from "../core/entities";
import type { Vec3 } from "../core/types";
import { dot, scale, sub } from "../core/vec";
import type { PartPlan, TreeStep } from "../convert/partPlan";
import { meshBounds } from "../mesh/topology";

const TYPE_LABEL = { revolve: "Revolve part", extrude: "Extrude part", mixed: "Mixed part (revolve + extrude)" };

export async function autoTreeCommand(app: App): Promise<void> {
  const mesh = app.activeMesh();
  if (!mesh) throw new Error("Import a scan first");
  await app.busy("Analysing the model", async () => {
    const plan = await compute.run<PartPlan>("planPart", { mesh: mesh.mesh });
    // size the reference planes to the part
    const box = meshBounds(mesh.mesh);
    const center: Vec3 = [(box.min[0] + box.max[0]) / 2, (box.min[1] + box.max[1]) / 2, (box.min[2] + box.max[2]) / 2];
    const span = Math.max(box.max[0] - box.min[0], box.max[1] - box.min[1], box.max[2] - box.min[2]);
    let step = 0;
    let bodyId = "";

    app.doc.transact("Auto tree", () => {
      const label = (text: string) => app.doc.uniqueName(`${++step}. ${text}`);
      const planes: string[] = [];
      /** a reference plane under each sketch, shared by sketches on the same plane */
      const plane = ({ frame }: TreeStep) => {
        const n = frame.zAxis;
        const key = [...n, n[0] * frame.origin[0] + n[1] * frame.origin[1] + n[2] * frame.origin[2]].map((v) => v.toFixed(2)).join();
        if (planes.includes(key)) return;
        planes.push(key);
        const off = dot(sub(center, frame.origin), n);
        const origin = sub(center, scale(n, off));
        app.doc.add<PrimitiveEntity>({ id: newId("r"), kind: "primitive", name: label(`Plane ${planes.length}`), visible: true, def: { kind: "plane", origin, normal: n }, meshId: mesh.id, displaySize: span * 0.6, step });
      };
      const body = (text: string, feature: FeatureDef, consumes?: string[]) => {
        for (const id of consumes ?? []) app.doc.update(id, { visible: false });
        return app.doc.add<BodyEntity>({ id: newId("b"), kind: "body", name: label(text), visible: true, feature, consumes, step }).id;
      };

      let axisRef = "Z";
      if (plan.axis) {
        const { origin, dir, length } = plan.axis;
        axisRef = app.doc.add<RefLineEntity>({ id: newId("l"), kind: "refline", name: label("Center axis"), visible: true, def: { kind: "line", origin, direction: dir }, tMin: -length, tMax: length, step }).id;
      }
      for (const s of plan.steps) {
        plane(s);
        const sketchId = app.doc.add<SketchEntity>({ id: newId("s"), kind: "sketch", name: label(`Sketch - ${s.name}`), visible: false, frame: s.frame, sketch: s.sketch, sections: [], step }).id;
        const feature: FeatureDef =
          s.feature.type === "extrude"
            ? { type: "extrude", sketchId, distance: s.feature.distance, distance2: 0, solid: true, draftDeg: s.feature.draftDeg }
            : { type: "revolve", sketchId, axisOrigin: s.feature.axisOrigin, axisDir: s.feature.axisDir, angleDeg: 360, solid: true };
        if (s.pattern) {
          const tool = body("Tool", feature);
          const copies = body(`Circular pattern x${s.pattern.count}`, { type: "pattern", kind: "circular", baseId: tool, count: s.pattern.count, value: 360, axisOrigin: s.pattern.axisOrigin, axisDir: s.pattern.axisDir, axisRef }, [tool]);
          bodyId = body(s.name, { type: "boolean", op: s.op === "cut" ? "cut" : "union", targetId: bodyId, toolId: copies }, [bodyId, copies]);
        } else if (s.op === "cut") bodyId = body(s.name, { ...feature, cutFrom: bodyId } as FeatureDef, [bodyId]);
        // an extruded boss merges into the body as one feature, as in other CAD programs
        else if (!bodyId) bodyId = body(s.name, feature);
        else if (feature.type === "extrude") bodyId = body(s.name, { ...feature, joinTo: bodyId }, [bodyId]);
        else {
          const boss = body(s.name, feature);
          bodyId = body("Combine", { type: "boolean", op: "union", targetId: bodyId, toolId: boss }, [bodyId, boss]);
        }
      }
    });

    app.setActiveEntity(bodyId);
    const summary = `${TYPE_LABEL[plan.type]}${plan.teeth ? `, ${plan.teeth} teeth` : ""}: ${step} steps.`;
    try {
      const k = await app.getKernel();
      const volume = (await k.info(await app.features.ensureShape(bodyId))).volume ?? 0;
      const diff = (Math.abs(volume - plan.meshVolume) / plan.meshVolume) * 100;
      app.toast(diff < 2 ? "success" : "info", `${summary} Volume differs from the scan by ${diff.toFixed(1)}%. Check with Deviation.`);
    } catch (e) {
      app.toast("error", `${summary} The final body failed to build: ${e instanceof Error ? e.message : e}`);
    }
  });
}
