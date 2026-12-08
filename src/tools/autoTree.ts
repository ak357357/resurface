/** Auto Tree: turn a feature plan into numbered, editable planes, sketches and features. */
import type { App } from "../app/App";
import { compute } from "../app/compute";
import { newId } from "../core/document";
import type { BodyEntity, FeatureDef, PrimitiveEntity, SketchEntity } from "../core/entities";
import { add, scale } from "../core/vec";
import { frameAt, type FeaturePlan } from "../convert/featurePlan";
import { autoSketch } from "../sketch/fit2d";
import { densify } from "../sketch/halfProfile";
import { addCircle, addPoint, createSketch, ensureOrigin, findNearest, type Sketch } from "../sketch/model";
import { mergeSketch } from "./sketchTool";

export async function autoTreeCommand(app: App): Promise<void> {
  const mesh = app.activeMesh();
  if (!mesh) throw new Error("Import a scan first");
  await app.busy("Analysing the model", async () => {
    const plan = await compute.run<FeaturePlan>("planFeatures", { mesh: mesh.mesh });
    const all = plan.levels.flatMap((l) => l.chains.flatMap((c) => c.points));
    const span = Math.max(...all.map((p) => p[0])) - Math.min(...all.map((p) => p[0]));
    const spacing = Math.max(0.05, span / 600);
    let step = 0;
    let bodyId = "";

    app.doc.transact("Auto tree", () => {
      const label = (text: string) => app.doc.uniqueName(`${++step}. ${text}`);
      const plane = (h: number, text: string) => {
        const f = frameAt(plan, h);
        // place the displayed plane under the part, not at the world origin
        const origin = add(f.origin, add(scale(f.xAxis, (Math.max(...all.map((p) => p[0])) + Math.min(...all.map((p) => p[0]))) / 2), scale(f.yAxis, (Math.max(...all.map((p) => p[1])) + Math.min(...all.map((p) => p[1]))) / 2)));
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
        const sketch = createSketch();
        ensureOrigin(sketch);
        const pointAt = (p: [number, number]) => findNearest(sketch, p, 0.2, { pointsOnly: true })?.id ?? addPoint(sketch, p);
        for (const c of level.chains) mergeSketch(sketch, autoSketch(densify(c, spacing), { tolerance: 0.1, closed: true, horizontalVertical: true }), pointAt);
        const sketchId = sketchAt(level.from, "Sketch profile", sketch);
        const height = level.to - level.from;
        const boss = body(`${i === 0 ? "Base" : "Boss"} extrude ${height.toFixed(2)}`, { type: "extrude", sketchId, distance: height, distance2: 0, solid: true });
        bodyId = bodyId ? body("Combine", { type: "boolean", op: "union", targetId: bodyId, toolId: boss }, [bodyId, boss]) : boss;
      });

      // holes with the same start and depth share one sketch, like one cut feature
      const groups = new Map<string, FeaturePlan["holes"]>();
      for (const h of plan.holes) {
        const key = `${h.from.toFixed(3)}:${h.to.toFixed(3)}`;
        groups.set(key, [...(groups.get(key) ?? []), h]);
      }
      for (const holes of groups.values()) {
        const { from, to } = holes[0];
        const sketch = createSketch();
        ensureOrigin(sketch);
        for (const h of holes) addCircle(sketch, addPoint(sketch, h.center), h.radius);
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
