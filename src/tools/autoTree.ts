/** Auto Tree: turn a feature plan into numbered, editable planes, sketches and features. */
import type { App } from "../app/App";
import { compute } from "../app/compute";
import { newId } from "../core/document";
import type { BodyEntity, FeatureDef, PrimitiveEntity, SketchEntity } from "../core/entities";
import type { Vec2 } from "../core/types";
import { add, scale } from "../core/vec";
import { frameAt, type FeaturePlan } from "../convert/featurePlan";
import { draftDeg, holeGroups, holeSketch, levelSketch, planSpacing } from "../convert/treeSketch";
import { bounds2 } from "../sketch/halfProfile";
import type { Sketch } from "../sketch/model";

export async function autoTreeCommand(app: App): Promise<void> {
  const mesh = app.activeMesh();
  if (!mesh) throw new Error("Import a scan first");
  await app.busy("Analysing the model", async () => {
    const plan = await compute.run<FeaturePlan>("planFeatures", { mesh: mesh.mesh });
    const spacing = planSpacing(plan);
    const box = bounds2(plan.levels.flatMap((l) => [...l.chains.flatMap((c) => c.points), ...l.circles.flatMap(({ center: [x, y], radius: r }): Vec2[] => [[x - r, y - r], [x + r, y + r]])]));
    const span = Math.max(box.max[0] - box.min[0], box.max[1] - box.min[1]);
    let step = 0;
    let bodyId = "";

    app.doc.transact("Auto tree", () => {
      const label = (text: string) => app.doc.uniqueName(`${++step}. ${text}`);
      const plane = (h: number, text: string) => {
        const f = frameAt(plan, h);
        // place the displayed plane under the part, not at the world origin
        const origin = add(f.origin, add(scale(f.xAxis, (box.min[0] + box.max[0]) / 2), scale(f.yAxis, (box.min[1] + box.max[1]) / 2)));
        app.doc.add<PrimitiveEntity>({ id: newId("r"), kind: "primitive", name: label(text), visible: true, def: { kind: "plane", origin, normal: f.zAxis }, meshId: mesh.id, displaySize: span * 0.65, step });
      };
      const sketchAt = (h: number, text: string, sketch: Sketch) => {
        const e = app.doc.add<SketchEntity>({ id: newId("s"), kind: "sketch", name: label(text), visible: false, frame: frameAt(plan, h), sketch, sections: [], step });
        return e.id;
      };
      const body = (text: string, feature: FeatureDef, consumes?: string[]) => {
        for (const id of consumes ?? []) app.doc.update(id, { visible: false });
        return app.doc.add<BodyEntity>({ id: newId("b"), kind: "body", name: label(text), visible: true, feature, consumes, step }).id;
      };

      plan.levels.forEach((level, i) => {
        plane(level.from, i === 0 ? "Base plane" : `Plane at ${(level.from - plan.levels[0].from).toFixed(2)}`);
        const sketch = levelSketch(level, spacing);
        const sketchId = sketchAt(level.from, "Sketch profile", sketch);
        const height = level.to - level.from;
        const boss = body(`${i === 0 ? "Base" : "Boss"} extrude ${height.toFixed(2)}`, { type: "extrude", sketchId, distance: height, distance2: 0, solid: true });
        bodyId = bodyId ? body("Combine", { type: "boolean", op: "union", targetId: bodyId, toolId: boss }, [bodyId, boss]) : boss;
        for (const t of level.tapers) {
          const angle = draftDeg(t.r0, t.r1, height);
          const hub = sketchAt(level.from, "Sketch tapered boss", levelSketch({ chains: [], circles: [{ center: t.center, radius: t.r0 }] }, spacing));
          const drafted = body(`Boss extrude with ${Math.abs(angle).toFixed(1)} deg draft`, { type: "extrude", sketchId: hub, distance: height, distance2: 0, solid: true, draftDeg: angle });
          bodyId = body("Combine", { type: "boolean", op: "union", targetId: bodyId, toolId: drafted }, [bodyId, drafted]);
          if (!t.inner.length) continue;
          const bore = sketchAt(level.from, "Sketch bore", levelSketch({ chains: t.inner, circles: [] }, spacing));
          bodyId = body(`Cut extrude ${height.toFixed(2)}`, { type: "extrude", sketchId: bore, distance: height, distance2: 0, solid: true, cutFrom: bodyId }, [bodyId]);
        }
      });

      for (const holes of holeGroups(plan)) {
        const { from, to } = holes[0];
        const sketch = holeSketch(holes);
        const sketchId = sketchAt(from, `Sketch ${holes.length} holes`, sketch);
        bodyId = body(`Cut extrude ${(to - from).toFixed(2)}`, { type: "extrude", sketchId, distance: to - from, distance2: 0, solid: true, cutFrom: bodyId }, [bodyId]);
      }
    });

    app.setActiveEntity(bodyId);
    try {
      const k = await app.getKernel();
      const volume = (await k.info(await app.features.ensureShape(bodyId))).volume ?? 0;
      const diff = (Math.abs(volume - plan.meshVolume) / plan.meshVolume) * 100;
      app.toast(diff < 2 ? "success" : "info", `${step} steps created. Volume differs from the scan by ${diff.toFixed(1)}%. Check with Deviation.`);
    } catch (e) {
      app.toast("error", `Steps created, but the final body failed to build: ${e instanceof Error ? e.message : e}`);
    }
  });
}
