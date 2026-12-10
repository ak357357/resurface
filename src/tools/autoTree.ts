/** Auto Tree: turn a part plan into numbered, editable planes, sketches and features. */
import type { App } from "../app/App";
import { compute } from "../app/compute";
import { helixPoints } from "../cad/helix";
import { newId } from "../core/document";
import type { BodyEntity, FeatureDef, PrimitiveEntity, RefLineEntity, Sketch3DEntity, SketchEntity } from "../core/entities";
import type { Vec3 } from "../core/types";
import { dot, scale, sub } from "../core/vec";
import manifoldWasm from "manifold-3d/manifold.wasm?url";
import { pickEdges } from "../convert/chamfers";
import { modelProblem, type ModelCheck } from "../convert/checkModel";
import type { PartPlan, TreeStep } from "../convert/partPlan";
import { unionMeshes } from "../mesh/csg";
import { meshVolume } from "../mesh/meshVolume";
import { meshBounds } from "../mesh/topology";

const TYPE_LABEL = { revolve: "Revolve part", extrude: "Extrude part", mixed: "Mixed part (revolve + extrude)", screw: "Screw (revolve core + helical flight)" };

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
    /** a flight fused into a core: the kernel can fail at this, and a mesh union then stands in */
    let fuse: { core: string; flight: string; combine: string } | null = null;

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
        app.doc.add<PrimitiveEntity>({ id: newId("r"), kind: "primitive", name: label(`Plane ${planes.length}`), visible: false, def: { kind: "plane", origin, normal: n }, meshId: mesh.id, displaySize: span * 0.6, step });
      };
      const body = (text: string, feature: FeatureDef, consumes?: string[]) => {
        for (const id of consumes ?? []) app.doc.update(id, { visible: false });
        return app.doc.add<BodyEntity>({ id: newId("b"), kind: "body", name: label(text), visible: true, feature, consumes, step }).id;
      };

      let axisRef = "Z";
      const refLine = (text: string, origin: Vec3, direction: Vec3, length: number) =>
        `ref:${app.doc.add<RefLineEntity>({ id: newId("l"), kind: "refline", name: label(text), visible: true, def: { kind: "line", origin, direction }, tMin: -length, tMax: length, step }).id}`;
      if (plan.axis) {
        const { origin, dir, length } = plan.axis;
        axisRef = refLine("Center axis", origin, dir, length);
      }
      for (const s of plan.steps) {
        plane(s);
        const sketchId = app.doc.add<SketchEntity>({ id: newId("s"), kind: "sketch", name: label(`Sketch - ${s.name}`), visible: false, frame: s.frame, sketch: s.sketch, sections: [], step }).id;
        let feature: FeatureDef;
        if (s.feature.type === "sweep") {
          // the flight profile is swept along a helix curve made for it
          const hx = s.feature.helix;
          const pathId = app.doc.add<Sketch3DEntity>({ id: newId("s3"), kind: "sketch3d", name: label(`Helix R${hx.radius.toFixed(2)} P${hx.pitch.toFixed(2)} T${hx.turns.toFixed(1)} ${hx.leftHand ? "LH" : "RH"}`), visible: true, curves: [{ points: s.feature.path ?? helixPoints(hx), closed: false }], meshId: mesh.id, helix: true, step }).id;
          feature = { type: "sweep", pathId, curve: 0, sketchId, diameter: 0 };
        } else if (s.feature.type === "radialLoft") feature = { type: "loft", sketchIds: [], solid: true, radial: s.feature.radial };
        else
          feature =
            s.feature.type === "extrude"
              ? { type: "extrude", sketchId, distance: s.feature.distance, distance2: 0, solid: true, draftDeg: s.feature.draftDeg }
              : { type: "revolve", sketchId, axisOrigin: s.feature.axisOrigin, axisDir: s.feature.axisDir, angleDeg: 360, solid: true };
        if (s.pattern) {
          const { count, axisOrigin, axisDir, spacing } = s.pattern;
          const tool = body("Tool", feature);
          const copies =
            spacing === undefined
              ? body(`Circular pattern x${count}`, { type: "pattern", kind: "circular", baseId: tool, count, value: 360, axisOrigin, axisDir, axisRef }, [tool])
              : body(`Linear pattern x${count}`, { type: "pattern", kind: "linear", baseId: tool, count, value: spacing, axisOrigin, axisDir, axisRef: refLine("Pattern direction", s.frame.origin, axisDir, span / 2) }, [tool]);
          bodyId = body(s.name, { type: "boolean", op: s.op === "cut" ? "cut" : "union", targetId: bodyId, toolId: copies }, [bodyId, copies]);
        } else if (s.mirror) {
          const tool = body("Tool", feature);
          const half = body(s.name, { type: "boolean", op: "cut", targetId: bodyId, toolId: tool }, [bodyId]);
          const copy = body("Mirror", { type: "mirror", baseId: tool, planeOrigin: s.mirror.origin, planeNormal: s.mirror.normal }, [tool]);
          bodyId = body("Mirrored cut", { type: "boolean", op: "cut", targetId: half, toolId: copy }, [half, copy]);
        } else if (s.op === "cut") bodyId = body(s.name, { ...feature, cutFrom: bodyId } as FeatureDef, [bodyId]);
        // an extruded boss merges into the body as one feature, as in other CAD programs
        else if (!bodyId) bodyId = body(s.name, feature);
        else if (feature.type === "extrude") bodyId = body(s.name, { ...feature, joinTo: bodyId }, [bodyId]);
        else {
          const boss = body(s.name, feature);
          const core = bodyId;
          bodyId = body("Combine", { type: "boolean", op: "union", targetId: bodyId, toolId: boss }, [bodyId, boss]);
          if (feature.type === "sweep") fuse = { core, flight: boss, combine: bodyId };
        }
      }
    });

    for (const r of plan.references ?? []) {
      app.doc.transact("Auto tree reference", () => {
        if (r.curve) app.doc.add<Sketch3DEntity>({ id: newId("s3"), kind: "sketch3d", name: app.doc.uniqueName(`${++step}. ${r.name}`), visible: true, curves: [{ points: r.curve, closed: false }], meshId: mesh.id, helix: true, step });
        else if (r.sketch && r.frame) app.doc.add<SketchEntity>({ id: newId("s"), kind: "sketch", name: app.doc.uniqueName(`${++step}. ${r.name}`), visible: true, frame: r.frame, sketch: r.sketch, sections: [], step });
      });
    }
    // chamfers go last: their edges only exist once the body is built
    let chamferFailed = false;
    for (const c of plan.chamfers ?? []) {
      const base = bodyId;
      let added = "";
      try {
        const k = await app.getKernel();
        const shape = await app.features.ensureShape(base);
        const edges = pickEdges((await k.tessellate(shape, { linearDeflection: 0.05, angularDeflectionDeg: 10 })).edges, c.loops, 0.3);
        if (!edges.length) continue;
        app.doc.transact("Auto tree chamfer", () => {
          app.doc.update(base, { visible: false });
          added = app.doc.add<BodyEntity>({ id: newId("b"), kind: "body", name: app.doc.uniqueName(`${++step}. Chamfer ${c.distance.toFixed(1)}`), visible: true, feature: { type: "chamfer", baseId: base, edges, distance: c.distance }, consumes: [base], step }).id;
        });
        await app.features.ensureShape(added);
        bodyId = added;
      } catch {
        chamferFailed = true;
        // the kernel could not chamfer: keep the body as it was
        app.doc.transact("Undo Auto tree chamfer", () => {
          if (added) app.doc.remove(added);
          app.doc.update(base, { visible: true });
        });
      }
    }
    app.setActiveEntity(bodyId);
    const summary = `${TYPE_LABEL[plan.type]}${plan.teeth ? `, ${plan.teeth} teeth` : ""}: ${step} steps.`;
    const report = plan.report ?? plan.fallback?.report;
    if (report) void navigator.clipboard?.writeText(report).catch(() => undefined);
    const notModelledBase = plan.notModelled ? ` ${plan.notModelled}` : chamferFailed ? " A chamfer was found but could not be built." : plan.countersinks ? ` ${plan.countersinks} countersink${plan.countersinks > 1 ? "s are" : " is"} not modelled.` : "";
    const notModelled = notModelledBase + (report ? `\nScrew dimensions (also copied):\n${report}` : "");
    /** The kernel could not fuse the flight with the core: keep them as two bodies and check a mesh union. */
    const meshFallback = async (f: { core: string; flight: string; combine: string }, why: string) => {
      const k = await app.getKernel();
      const tess = async (id: string) => {
        const t = await k.tessellate(await app.features.ensureShape(id), { linearDeflection: 0.05, angularDeflectionDeg: 10 });
        return { positions: t.positions, indices: t.indices };
      };
      const union = await unionMeshes([await tess(f.core), await tess(f.flight)], manifoldWasm);
      const check = await compute.run<ModelCheck>("checkModel", { scan: mesh.mesh, model: union.mesh });
      const diff = (Math.abs(union.volume - plan.meshVolume) / plan.meshVolume) * 100;
      const active = app.ui.get().activeMeshId;
      app.doc.transact("Auto tree: separate bodies", () => {
        app.doc.remove(f.combine);
        app.doc.update(f.core, { visible: true });
        app.doc.update(f.flight, { visible: true });
      });
      const fused = app.addMesh("Screw fused (mesh, Manifold)", union.mesh, "Manifold union of the core and the flight");
      app.doc.update(fused.id, { visible: false });
      app.ui.patch({ activeMeshId: active });
      app.setActiveEntity(f.flight);
      const verdict = check.bad ? `${check.beyond.toFixed(1)} % of the scan is more than ${check.limit.toFixed(2)} mm from the fused model (worst ${check.worst.toFixed(2)} mm): the flight or the core is wrong.` : `The fused mesh differs from the scan by ${diff.toFixed(1)} % in volume and fits within ${check.limit.toFixed(2)} mm.`;
      app.toast(check.bad ? "error" : "info", `${summary} The kernel could not fuse the flight with the core (${why}), so they are two bodies. ${verdict} The fused mesh is in Scan data, hidden.${notModelled}`, 15000);
    };
    /** The kernel could not fuse the flight: build the screw as one loft through radial sections instead. */
    const loftFallback = async (f: { core: string; flight: string; combine: string }, why: string) => {
      const alt = plan.fallback!.steps[0];
      if (alt.feature.type !== "radialLoft") throw new Error("no loft plan");
      const radial = alt.feature.radial;
      let added = "";
      app.doc.transact("Auto tree: screw as loft", () => {
        app.doc.remove(f.combine);
        app.doc.update(f.core, { visible: false });
        app.doc.update(f.flight, { visible: false });
        added = app.doc.add<BodyEntity>({ id: newId("b"), kind: "body", name: app.doc.uniqueName(`${++step}. ${alt.name}`), visible: true, feature: { type: "loft", sketchIds: [], solid: true, radial }, step }).id;
      });
      try {
        const k = await app.getKernel();
        const shape = await app.features.ensureShape(added);
        const info = await k.info(shape);
        if (info.valid === false || info.solids !== 1) throw new Error("the loft is not one valid solid");
        const model = await k.tessellate(shape, { linearDeflection: 0.05, angularDeflectionDeg: 10 });
        const check = await compute.run<ModelCheck>("checkModel", { scan: mesh.mesh, model: { positions: model.positions, indices: model.indices } });
        const diff = (Math.abs(meshVolume(model.positions, model.indices) - plan.meshVolume) / plan.meshVolume) * 100;
        // a loft that is far from the scan is no better than separate bodies
        if (check.bad || diff > 3) throw new Error(`the loft is ${diff.toFixed(1)} % off in volume`);
        app.setActiveEntity(added);
        app.toast(check.bad ? "error" : "info", `${summary} The kernel could not fuse the flight with the core (${why}), so the screw is one loft through ${radial.sections.length} sections of the scan. Volume differs by ${diff.toFixed(1)} %${check.bad ? `, ${check.beyond.toFixed(1)} % of the scan is more than ${check.limit.toFixed(2)} mm away (worst ${check.worst.toFixed(2)} mm)` : `, fits within ${check.limit.toFixed(2)} mm`}. The core and the flight stay in the tree, hidden.`, 15000);
      } catch (e) {
        // not usable: back to the separate core and flight
        app.doc.transact("Undo screw loft", () => {
          app.doc.remove(added);
          app.doc.update(f.core, { visible: true });
          app.doc.update(f.flight, { visible: true });
        });
        throw e;
      }
    };
    const fuseFailed = async (f: { core: string; flight: string; combine: string }, why: string) => {
      if (plan.fallback) {
        try {
          return await loftFallback(f, why);
        } catch {
          // the mesh union below is the last resort
        }
      }
      return meshFallback(f, why);
    };
    try {
      const k = await app.getKernel();
      const shape = await app.features.ensureShape(bodyId);
      const info = await k.info(shape);
      if (fuse && (info.valid === false || info.solids !== 1)) return await fuseFailed(fuse, "the result is not one valid solid");
      // compare the scan with the body: a volume figure alone can hide a missing hole
      const model = await k.tessellate(shape, { linearDeflection: 0.05, angularDeflectionDeg: 10 });
      // from the mesh: the kernel\'s volume of a sewn B-spline solid is wrong
      const diff = (Math.abs(meshVolume(model.positions, model.indices) - plan.meshVolume) / plan.meshVolume) * 100;
      const check = await compute.run<ModelCheck>("checkModel", { scan: mesh.mesh, model: { positions: model.positions, indices: model.indices } });
      const problem = modelProblem(check, info.solids);
      if (problem) {
        const name = app.doc.get(bodyId)!.name;
        // right after the step number: the model tree cuts long names off
        app.doc.annotate(bodyId, { name: app.doc.uniqueName(name.replace(/^(\d+\. )?/, `$1(${problem.tag}) `)) });
        app.toast("error", `${summary} ${problem.text}${notModelled}`, 15000);
      } else {
        const advice = diff < 8 ? "Check with Deviation." : "This is a rough tree: check with Deviation, and model the odd faces by hand or use Autosurface.";
        app.toast(diff < 2 && !notModelled ? "success" : "info", `${summary} Volume differs from the scan by ${diff.toFixed(1)}%. ${advice}${notModelled}`, notModelled ? 10000 : undefined);
      }
    } catch (e) {
      if (fuse) {
        try {
          return await fuseFailed(fuse, e instanceof Error ? e.message : String(e));
        } catch (e2) {
          e = e2;
        }
      }
      app.toast("error", `${summary} The final body could not be built or checked: ${e instanceof Error ? e.message : e}${notModelled}`);
    }
  });
}
