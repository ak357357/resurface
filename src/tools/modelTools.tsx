/**
 * CAD feature tools: extrude, revolve, loft, primitive surface, boolean, fillet/chamfer, mirror.
 * Each tool previews the result through the OCCT kernel and commits a BodyEntity holding the
 * feature definition (re-evaluated by FeatureEvaluator when inputs change).
 */
import { radialSections } from "../cad/radialLoft";
import * as THREE from "three";
import type { App } from "../app/App";
import { newId } from "../core/document";
import type { BodyEntity, FeatureDef, PrimitiveEntity, RefLineEntity, Sketch3DEntity, SketchEntity } from "../core/entities";
import { applyCut, applyJoin, buildPattern, buildSplit, buildSweep } from "../app/features";
import { helixPoints } from "../cad/helix";
import type { Frame, Vec3 } from "../core/types";
import { frameToWorld, normalize } from "../core/vec";
import { Tool, type ToolClass, type ToolPointerEvent } from "./Tool";
import { Overlay } from "./overlay";
import { Section, Field, Select, NumberInput, Check, Segmented, Stats, mm } from "../ui/widgets";
import { fatSegments, lineMaterial } from "../viewer/draw";
import type { BodyTessellation, BodyView } from "../viewer/views";
import { lazy } from "../app/lazy";
import { getEntity, getPoint } from "../sketch/model";

// ---------------------------------------------------------------------------
// Preview helper
// ---------------------------------------------------------------------------

export class KernelPreview {
  private overlay: Overlay;
  private shape: number | null = null;
  private token = 0;
  private timer = 0;
  private faceMat = new THREE.MeshStandardMaterial({ color: "#7fb2ff", roughness: 0.5, metalness: 0.1, transparent: true, opacity: 0.6, side: THREE.DoubleSide, depthWrite: false });
  private edgeMat = lineMaterial({ color: "#cfe3ff", width: 1.4 });
  error: string | null = null;

  constructor(private app: App, private onError: (msg: string | null) => void) {
    this.overlay = new Overlay(app);
  }

  /** Debounced: build a shape with `build`, tessellate and show it. */
  update(build: (k: import("../cad/KernelClient").KernelClient) => Promise<number>, delay = 120): void {
    window.clearTimeout(this.timer);
    this.timer = window.setTimeout(() => void this.run(build), delay);
  }

  private async run(build: (k: import("../cad/KernelClient").KernelClient) => Promise<number>) {
    const t = ++this.token;
    try {
      const k = await this.app.getKernel();
      const id = await build(k);
      if (t !== this.token) {
        void k.release(id);
        return;
      }
      const tess = await k.tessellate(id, { linearDeflection: 0.1, angularDeflectionDeg: 15 });
      if (t !== this.token) {
        void k.release(id);
        return;
      }
      this.releaseShape();
      this.shape = id;
      this.show(tess);
      this.error = null;
      this.onError(null);
    } catch (e) {
      if (t !== this.token) return;
      this.overlay.clear();
      this.error = e instanceof Error ? e.message : String(e);
      this.onError(this.error);
    }
  }

  private show(t: BodyTessellation) {
    this.overlay.clear();
    const g = new THREE.BufferGeometry();
    g.setAttribute("position", new THREE.BufferAttribute(t.positions, 3));
    g.setAttribute("normal", new THREE.BufferAttribute(t.normals, 3));
    g.setIndex(new THREE.BufferAttribute(t.indices, 1));
    const m = new THREE.Mesh(g, this.faceMat);
    m.renderOrder = 5;
    this.overlay.add(m);
    let n = 0;
    for (const e of t.edges) n += Math.max(0, e.points.length / 3 - 1);
    const pairs = new Float32Array(n * 6);
    let k = 0;
    for (const e of t.edges)
      for (let i = 0; i + 5 < e.points.length; i += 3) {
        pairs.set(e.points.subarray(i, i + 6), k);
        k += 6;
      }
    if (pairs.length) this.overlay.add(fatSegments(pairs, this.edgeMat));
  }

  /** drop the shown shape and any build still on its way */
  clear() {
    this.token++;
    window.clearTimeout(this.timer);
    this.releaseShape();
    this.overlay.clear();
  }

  private releaseShape() {
    if (this.shape !== null) {
      const id = this.shape;
      this.shape = null;
      void this.app.getKernel().then((k) => k.release(id));
    }
  }

  dispose() {
    this.token++;
    window.clearTimeout(this.timer);
    this.releaseShape();
    this.overlay.dispose();
    this.faceMat.dispose();
    this.edgeMat.dispose();
  }
}

const sketchOptions = (app: App) => app.doc.ofKind("sketch").map((s) => ({ value: s.id, label: s.name }));
const bodyOptions = (app: App) => app.doc.ofKind("body").map((b) => ({ value: b.id, label: b.name }));

function defaultSketch(app: App): string {
  const active = app.doc.get(app.ui.get().activeEntityId);
  if (active?.kind === "sketch") return active.id;
  const all = app.doc.ofKind("sketch");
  return all[all.length - 1]?.id ?? "";
}

function defaultBody(app: App, exclude?: string): string {
  const active = app.doc.get(app.ui.get().activeEntityId);
  if (active?.kind === "body" && active.id !== exclude) return active.id;
  return app.doc.ofKind("body").find((b) => b.id !== exclude && b.visible)?.id ?? "";
}

abstract class FeatureTool<S extends object> extends Tool<S> {
  protected preview: KernelPreview;
  /** when editing an existing body */
  protected editId: string | null = null;

  constructor(app: App, initial: S) {
    super(app, { ...initial, error: null } as S);
    this.preview = new KernelPreview(app, (error) => this.set({ error } as unknown as Partial<S>));
  }

  /** Kernel shape for the current parameters (or null when inputs are incomplete). */
  protected abstract feature(): FeatureDef | null;
  protected abstract baseName(): string;

  activate() {
    if (this.editId) this.app.sync?.view<BodyView>(this.editId)?.setVisible(false);
    this.refresh();
  }

  /** Recompute the preview. Uses a temporary BodyEntity-like evaluation through the kernel. */
  protected refresh() {
    const f = this.feature();
    if (!f) {
      this.preview.update(async () => {
        throw new Error("Incomplete input");
      }, 0);
      return;
    }
    this.preview.update((k) => buildFeature(this.app, k, f));
  }

  protected upd(p: Partial<S>) {
    this.set(p);
    this.refresh();
  }

  protected errorNote() {
    const err = (this.s as { error?: string | null }).error;
    return err && err !== "Incomplete input" ? <div className="note err" style={{ marginTop: 8 }}>{err}</div> : null;
  }

  async commit() {
    const f = this.feature();
    if (!f) {
      this.app.toast("error", "Complete the inputs first");
      return false;
    }
    const consumes =
      f.type === "boolean" ? [f.targetId, f.toolId]
      : f.type === "fillet" || f.type === "chamfer" || f.type === "pattern" || f.type === "split" || f.type === "thicken" ? [f.baseId]
      : (f.type === "extrude" || f.type === "revolve" || f.type === "sweep") && f.cutFrom ? [f.cutFrom]
      : (f.type === "extrude" || f.type === "revolve") && f.joinTo ? [f.joinTo]
      : undefined;
    if (this.editId) {
      this.app.doc.transact(`Edit ${this.baseName()}`, () => {
        for (const id of consumes ?? []) if (this.app.doc.get(id)?.visible) this.app.doc.update(id, { visible: false });
        this.app.doc.update<BodyEntity>(this.editId!, { feature: f, consumes });
      });
      return;
    }
    const e = this.app.doc.transact(this.baseName(), () => {
      for (const id of consumes ?? []) if (this.app.doc.get(id)?.visible) this.app.doc.update(id, { visible: false });
      return this.app.doc.add<BodyEntity>({
        id: newId("b"),
        kind: "body",
        name: this.app.doc.uniqueName(this.baseName()),
        visible: true,
        feature: f,
        consumes,
      });
    });
    this.app.setActiveEntity(e.id);
  }

  deactivate() {
    if (this.editId) this.app.sync?.view<BodyView>(this.editId)?.setVisible(this.app.doc.get(this.editId)?.visible ?? true);
    this.preview.dispose();
  }
}

/** Build a kernel shape for a feature definition without a document entity (preview). */
async function buildFeature(app: App, k: import("../cad/KernelClient").KernelClient, f: FeatureDef): Promise<number> {
  const { extractProfiles } = await lazy<typeof import("../sketch/profiles")>("../sketch/profiles.ts");
  const sk = (id: string) => {
    const s = app.doc.get<SketchEntity>(id);
    if (!s) throw new Error("Sketch not found");
    return s;
  };
  switch (f.type) {
    case "sweep":
      return buildSweep(app, k, f);
    case "pattern":
      return buildPattern(app, k, f);
    case "split":
      return buildSplit(app, k, f);
    case "thicken":
      return k.thicken(await app.features.ensureShape(f.baseId), f.thickness);
    case "extrude": {
      const s = sk(f.sketchId);
      const ex = extractProfiles(s.sketch.entities.length ? s.sketch : s.sketch);
      if (ex.profile.loops.length)
        return applyJoin(app, k, f.joinTo, await applyCut(app, k, f.cutFrom, await k.extrude({ frame: s.frame, profile: ex.profile, distance: f.distance, distance2: f.distance2, solid: f.solid, draftDeg: f.draftDeg })));
      if (f.cutFrom) throw new Error("A cut needs a closed profile");
      if (ex.openWires.length) return k.extrudeWire({ frame: s.frame, wire: ex.openWires[0], distance: f.distance, distance2: f.distance2 });
      throw new Error("The sketch has no closed profile or curve to extrude");
    }
    case "revolve": {
      const s = sk(f.sketchId);
      const ex = extractProfiles(s.sketch);
      if (ex.profile.loops.length) return applyJoin(app, k, f.joinTo, await applyCut(app, k, f.cutFrom, await k.revolve({ frame: s.frame, profile: ex.profile, axisOrigin: f.axisOrigin, axisDir: f.axisDir, angleDeg: f.angleDeg, solid: f.solid })));
      if (f.cutFrom) throw new Error("A cut needs a closed profile");
      if (ex.openWires.length) return k.revolve({ frame: s.frame, wire: ex.openWires[0], axisOrigin: f.axisOrigin, axisDir: f.axisDir, angleDeg: f.angleDeg, solid: false });
      throw new Error("The sketch has no geometry to revolve");
    }
    case "loft":
      return k.loft({ sections: f.radial ? radialSections(f.radial) : f.sketchIds.map((id) => ({ frame: sk(id).frame, profile: extractProfiles(sk(id).sketch).profile })), solid: f.solid });
    case "primitive":
      return k.primitiveFace(f.def, { size: f.size });
    case "boolean": {
      const a = await app.features.ensureShape(f.targetId);
      const b = await app.features.ensureShape(f.toolId);
      return k.boolean(f.op, a, b, { simplify: true });
    }
    case "fillet":
      return k.fillet(await app.features.ensureShape(f.baseId), f.edges, f.radius);
    case "chamfer":
      return k.chamfer(await app.features.ensureShape(f.baseId), f.edges, f.distance);
    case "mirror":
      return k.mirror(await app.features.ensureShape(f.baseId), { origin: f.planeOrigin, normal: f.planeNormal });
    default:
      throw new Error(`Preview not supported for ${f.type}`);
  }
}

// ---------------------------------------------------------------------------
// Extrude
// ---------------------------------------------------------------------------

interface ExtrudeState {
  sketchId: string;
  distance: number;
  distance2: number;
  mode: "one" | "symmetric" | "two";
  solid: boolean;
  draftDeg: number;
  cutFrom: string;
  /** kept while editing a boss that is merged into a body */
  joinTo: string;
  error: string | null;
}

class ExtrudeTool extends FeatureTool<ExtrudeState> {
  id = "extrude";
  label = "Extrude";
  hint = "Extrudes the closed loops of a sketch (holes are subtracted automatically). Open curves become surfaces.";
  private arrow = new Overlay(this.app);

  constructor(app: App, edit?: BodyEntity, cut = false) {
    const f = edit?.feature.type === "extrude" ? edit.feature : null;
    super(app, {
      sketchId: f?.sketchId ?? defaultSketch(app),
      distance: f?.distance ?? Math.round(app.sceneSize() * 0.1),
      distance2: f?.distance2 ?? 0,
      mode: f ? (f.distance2 === 0 ? "one" : f.distance2 === f.distance ? "symmetric" : "two") : "one",
      solid: f?.solid ?? true,
      draftDeg: f?.draftDeg ?? 0,
      cutFrom: f?.cutFrom ?? (cut ? defaultBody(app) : ""),
      joinTo: f?.joinTo ?? "",
      error: null,
    });
    if (edit) this.editId = edit.id;
    if (!this.s.sketchId) throw new Error("Create a sketch first");
  }

  baseName() {
    return "Extrude";
  }

  feature(): FeatureDef | null {
    const s = this.s;
    if (!s.sketchId) return null;
    const d2 = s.mode === "one" ? 0 : s.mode === "symmetric" ? s.distance : s.distance2;
    return { type: "extrude", sketchId: s.sketchId, distance: s.distance, distance2: d2, solid: s.cutFrom ? true : s.solid, draftDeg: s.draftDeg || undefined, cutFrom: s.cutFrom || undefined, joinTo: (!s.cutFrom && s.joinTo) || undefined };
  }

  protected refresh() {
    super.refresh();
    this.arrow.clear();
    const sk = this.app.doc.get<SketchEntity>(this.s.sketchId);
    if (!sk) return;
    const f = sk.frame;
    const L = this.s.distance;
    const a = new THREE.ArrowHelper(new THREE.Vector3(...f.zAxis).multiplyScalar(Math.sign(L) || 1), new THREE.Vector3(...f.origin), Math.abs(L) || 1, 0x2dd4bf, Math.min(6, Math.abs(L) * 0.2), Math.min(3, Math.abs(L) * 0.1));
    this.arrow.add(a);
  }

  renderPanel() {
    const s = this.s;
    return (
      <>
        <Section title="Profile">
          <Field label="Sketch">
            <Select value={s.sketchId} options={sketchOptions(this.app)} onChange={(sketchId) => this.upd({ sketchId })} />
          </Field>
          <Check checked={s.solid} onChange={(solid) => this.upd({ solid })}>
            Solid (unchecked: surface)
          </Check>
          <CutSelect app={this.app} value={s.cutFrom} self={this.editId} onChange={(cutFrom) => this.upd({ cutFrom })} />
        </Section>
        <Section title="Extent">
          <Field label="Direction">
            <Segmented
              value={s.mode}
              options={[{ value: "one", label: "One side" }, { value: "symmetric", label: "Symmetric" }, { value: "two", label: "Two sides" }]}
              onChange={(mode) => this.upd({ mode })}
            />
          </Field>
          <Field label={s.mode === "symmetric" ? "Each side" : "Distance"}>
            <NumberInput value={s.distance} unit="mm" step={1} onChange={(distance) => this.upd({ distance })} />
          </Field>
          {s.mode === "two" && (
            <Field label="Opposite side">
              <NumberInput value={s.distance2} unit="mm" step={1} onChange={(distance2) => this.upd({ distance2 })} />
            </Field>
          )}
          <Field label="Draft angle">
            <NumberInput value={s.draftDeg} unit="°" step={0.5} min={-45} max={45} onChange={(draftDeg) => this.upd({ draftDeg })} />
          </Field>
          <button className="btn small" onClick={() => this.upd({ distance: -s.distance })}>
            Flip direction
          </button>
          {this.errorNote()}
        </Section>
      </>
    );
  }

  deactivate() {
    super.deactivate();
    this.arrow.dispose();
  }
}

// ---------------------------------------------------------------------------
// Revolve
// ---------------------------------------------------------------------------

interface RevolveState {
  sketchId: string;
  axis: string;
  angleDeg: number;
  solid: boolean;
  cutFrom: string;
  /** kept while editing a boss that is merged into a body */
  joinTo: string;
  error: string | null;
}

function axisOptions(app: App, sketchId: string): { value: string; label: string }[] {
  const out = [
    { value: "sketchY", label: "Sketch Y axis" },
    { value: "sketchX", label: "Sketch X axis" },
  ];
  const sk = app.doc.get<SketchEntity>(sketchId);
  for (const e of sk?.sketch.entities ?? []) if (e.type === "line") out.push({ value: `line:${e.id}`, label: `Sketch line ${e.id}${e.construction ? " (construction)" : ""}` });
  for (const p of app.doc.all()) {
    if (p.kind === "refline") out.push({ value: `ref:${p.id}`, label: p.name });
    if (p.kind === "primitive" && (p.def.kind === "cylinder" || p.def.kind === "cone")) out.push({ value: `ref:${p.id}`, label: `${p.name} axis` });
  }
  return out;
}

function resolveAxis(app: App, sketchId: string, key: string): { origin: Vec3; dir: Vec3 } | null {
  const sk = app.doc.get<SketchEntity>(sketchId);
  if (!sk) return null;
  const f: Frame = sk.frame;
  if (key === "sketchY") return { origin: f.origin, dir: f.yAxis };
  if (key === "sketchX") return { origin: f.origin, dir: f.xAxis };
  if (key.startsWith("line:")) {
    const e = getEntity(sk.sketch, key.slice(5));
    if (e?.type !== "line") return null;
    const a = getPoint(sk.sketch, e.p1)!, b = getPoint(sk.sketch, e.p2)!;
    const pa = frameToWorld(f, [a.x, a.y]), pb = frameToWorld(f, [b.x, b.y]);
    return { origin: pa, dir: normalize([pb[0] - pa[0], pb[1] - pa[1], pb[2] - pa[2]]) };
  }
  if (key.startsWith("ref:")) {
    const e = app.doc.get(key.slice(4));
    if (e?.kind === "refline") return { origin: (e as RefLineEntity).def.origin, dir: (e as RefLineEntity).def.direction };
    if (e?.kind === "primitive") {
      const d = (e as PrimitiveEntity).def;
      if (d.kind === "cylinder") return { origin: d.origin, dir: d.axis };
      if (d.kind === "cone") return { origin: d.apex, dir: d.axis };
    }
  }
  return null;
}

class RevolveTool extends FeatureTool<RevolveState> {
  id = "revolve";
  label = "Revolve";
  hint = "Revolves a sketch profile around an axis. For turned parts, sketch on a section through the axis and use the sketch Y axis.";
  private axisOverlay = new Overlay(this.app);
  private axisMat = lineMaterial({ color: "#00c2a8", width: 2.5, dashed: true, dashSize: 4, depthTest: false });

  constructor(app: App, edit?: BodyEntity, cut = false) {
    const f = edit?.feature.type === "revolve" ? edit.feature : null;
    super(app, { sketchId: f?.sketchId ?? defaultSketch(app), axis: f?.axisRef ?? "sketchY", angleDeg: f?.angleDeg ?? 360, solid: f?.solid ?? true, cutFrom: f?.cutFrom ?? (cut ? defaultBody(app) : ""), joinTo: f?.joinTo ?? "", error: null });
    if (edit) this.editId = edit.id;
    if (!this.s.sketchId) throw new Error("Create a sketch first");
  }

  baseName() {
    return "Revolve";
  }

  feature(): FeatureDef | null {
    const ax = resolveAxis(this.app, this.s.sketchId, this.s.axis);
    if (!ax) return null;
    return { type: "revolve", sketchId: this.s.sketchId, axisOrigin: ax.origin, axisDir: ax.dir, axisRef: this.s.axis, angleDeg: this.s.angleDeg, solid: this.s.cutFrom ? true : this.s.solid, cutFrom: this.s.cutFrom || undefined, joinTo: (!this.s.cutFrom && this.s.joinTo) || undefined };
  }

  protected refresh() {
    super.refresh();
    this.axisOverlay.clear();
    const ax = resolveAxis(this.app, this.s.sketchId, this.s.axis);
    if (!ax) return;
    const L = this.app.sceneSize() * 0.6;
    const a = ax.origin.map((v, i) => v - ax.dir[i] * L);
    const b = ax.origin.map((v, i) => v + ax.dir[i] * L);
    this.axisOverlay.add(fatSegments([...a, ...b], this.axisMat)).renderOrder = 30;
  }

  renderPanel() {
    const s = this.s;
    return (
      <Section title="Revolve">
        <Field label="Sketch">
          <Select value={s.sketchId} options={sketchOptions(this.app)} onChange={(sketchId) => this.upd({ sketchId })} />
        </Field>
        <Field label="Axis">
          <Select value={s.axis} options={axisOptions(this.app, s.sketchId)} onChange={(axis) => this.upd({ axis })} />
        </Field>
        <Field label="Angle">
          <NumberInput value={s.angleDeg} unit="°" step={15} min={-360} max={360} onChange={(angleDeg) => this.upd({ angleDeg })} />
        </Field>
        <Check checked={s.solid} onChange={(solid) => this.upd({ solid })}>
          Solid (unchecked: surface)
        </Check>
        <CutSelect app={this.app} value={s.cutFrom} self={this.editId} onChange={(cutFrom) => this.upd({ cutFrom })} />
        {this.errorNote()}
      </Section>
    );
  }

  deactivate() {
    super.deactivate();
    this.axisOverlay.dispose();
    this.axisMat.dispose();
  }
}

// ---------------------------------------------------------------------------
// Loft
// ---------------------------------------------------------------------------

class LoftTool extends FeatureTool<{ order: string[]; solid: boolean; error: string | null }> {
  id = "loft";
  label = "Loft";
  hint = "Lofts through the closed profiles of several sketches, in the listed order. Use Sketch → Sections to create parallel sections, then sketch a closed profile on each.";
  constructor(app: App, edit?: BodyEntity) {
    const f = edit?.feature.type === "loft" ? edit.feature : null;
    super(app, { order: f?.sketchIds ?? [], solid: f?.solid ?? true, error: null });
    if (edit) this.editId = edit.id;
  }
  baseName() {
    return "Loft";
  }
  feature(): FeatureDef | null {
    return this.s.order.length >= 2 ? { type: "loft", sketchIds: this.s.order, solid: this.s.solid } : null;
  }
  renderPanel() {
    const s = this.s;
    const all = this.app.doc.ofKind("sketch");
    const toggle = (id: string) => this.upd({ order: s.order.includes(id) ? s.order.filter((x) => x !== id) : [...s.order, id] });
    return (
      <Section title="Sections (in order)">
        <div className="list">
          {all.map((sk) => {
            const i = s.order.indexOf(sk.id);
            return (
              <div key={sk.id} className={`list-row${i >= 0 ? " on" : ""}`} onClick={() => toggle(sk.id)}>
                <input type="checkbox" readOnly checked={i >= 0} />
                {sk.name}
                <span className="mono">{i >= 0 ? `#${i + 1}` : ""}</span>
              </div>
            );
          })}
        </div>
        <div style={{ height: 8 }} />
        <Check checked={s.solid} onChange={(solid) => this.upd({ solid })}>
          Solid
        </Check>
        {this.errorNote()}
      </Section>
    );
  }
}

// ---------------------------------------------------------------------------
// Primitive → CAD surface
// ---------------------------------------------------------------------------

class PrimitiveBodyTool extends FeatureTool<{ primId: string; size: number; error: string | null }> {
  id = "primitiveBody";
  label = "Surface from Primitive";
  hint = "Turns a fitted plane, cylinder, cone or sphere into a CAD surface that can be trimmed or used in booleans.";
  constructor(app: App) {
    const prims = app.doc.ofKind("primitive");
    if (!prims.length) throw new Error("Fit a primitive first (Reference tab)");
    const active = app.doc.get(app.ui.get().activeEntityId);
    super(app, { primId: active?.kind === "primitive" ? active.id : prims[0].id, size: Math.round(app.sceneSize() * 0.3), error: null });
  }
  baseName() {
    return this.app.doc.get(this.s.primId)?.name ?? "Surface";
  }
  feature(): FeatureDef | null {
    const p = this.app.doc.get<PrimitiveEntity>(this.s.primId);
    if (!p) return null;
    return { type: "primitive", def: p.def, size: this.s.size };
  }
  renderPanel() {
    const s = this.s;
    const def = this.app.doc.get<PrimitiveEntity>(s.primId)?.def;
    return (
      <Section title="Primitive">
        <Field label="Primitive">
          <Select value={s.primId} options={this.app.doc.ofKind("primitive").map((p) => ({ value: p.id, label: p.name }))} onChange={(primId) => this.upd({ primId })} />
        </Field>
        {def?.kind === "plane" && (
          <Field label="Size">
            <NumberInput value={s.size} unit="mm" min={1} onChange={(size) => this.upd({ size })} />
          </Field>
        )}
        <div className="note">Cylinders and cones use the extent of the fitted data along their axis.</div>
        {this.errorNote()}
      </Section>
    );
  }
}

// ---------------------------------------------------------------------------
// Boolean
// ---------------------------------------------------------------------------

class BooleanTool extends FeatureTool<{ targetId: string; toolId: string; op: "union" | "cut" | "intersect"; error: string | null }> {
  id = "boolean";
  label = "Boolean";
  hint = "Combine two bodies. The input bodies are hidden and kept in the history.";
  constructor(app: App, edit?: BodyEntity) {
    const f = edit?.feature.type === "boolean" ? edit.feature : null;
    const t = f?.targetId ?? defaultBody(app);
    super(app, { targetId: t, toolId: f?.toolId ?? defaultBody(app, t), op: f?.op ?? "cut", error: null });
    if (edit) this.editId = edit.id;
  }
  baseName() {
    return this.s.op === "union" ? "Union" : this.s.op === "cut" ? "Cut" : "Intersect";
  }
  feature(): FeatureDef | null {
    const s = this.s;
    return s.targetId && s.toolId && s.targetId !== s.toolId ? { type: "boolean", op: s.op, targetId: s.targetId, toolId: s.toolId } : null;
  }
  renderPanel() {
    const s = this.s;
    const bodies = bodyOptions(this.app).filter((b) => b.value !== this.editId);
    return (
      <Section title="Boolean">
        <Field label="Operation">
          <Segmented value={s.op} options={[{ value: "union", label: "Unite" }, { value: "cut", label: "Subtract" }, { value: "intersect", label: "Intersect" }]} onChange={(op) => this.upd({ op })} />
        </Field>
        <Field label="Target body">
          <Select value={s.targetId} options={bodies} onChange={(targetId) => this.upd({ targetId })} />
        </Field>
        <Field label="Tool body">
          <Select value={s.toolId} options={bodies.filter((b) => b.value !== s.targetId)} placeholder="Choose…" onChange={(toolId) => this.upd({ toolId })} />
        </Field>
        {this.errorNote()}
      </Section>
    );
  }
}

// ---------------------------------------------------------------------------
// Fillet / chamfer (edge picking)
// ---------------------------------------------------------------------------

class FilletTool extends FeatureTool<{ baseId: string; edges: number[]; radius: number; kind: "fillet" | "chamfer"; error: string | null }> {
  id = "fillet";
  label = "Fillet / Chamfer";
  hint = "Click the edges to round (click again to deselect). Adjust the radius and watch the preview.";
  private edgeOverlay = new Overlay(this.app);
  private selMat = lineMaterial({ color: "#ffb020", width: 4, depthTest: false });

  constructor(app: App, edit?: BodyEntity) {
    const f = edit?.feature.type === "fillet" || edit?.feature.type === "chamfer" ? edit.feature : null;
    super(app, {
      baseId: f?.baseId ?? defaultBody(app),
      edges: f?.edges ?? [],
      radius: f ? (f.type === "fillet" ? f.radius : f.distance) : 2,
      kind: f?.type === "chamfer" ? "chamfer" : "fillet",
      error: null,
    });
    if (edit) this.editId = edit.id;
    if (!this.s.baseId) throw new Error("Create a body first");
  }
  baseName() {
    return this.s.kind === "fillet" ? "Fillet" : "Chamfer";
  }
  feature(): FeatureDef | null {
    const s = this.s;
    if (!s.baseId || !s.edges.length) return null;
    return s.kind === "fillet" ? { type: "fillet", baseId: s.baseId, edges: s.edges, radius: s.radius } : { type: "chamfer", baseId: s.baseId, edges: s.edges, distance: s.radius };
  }

  private tess(): BodyTessellation | null {
    return this.app.sync?.view<BodyView>(this.s.baseId)?.tess ?? null;
  }

  onPointerDown(e: ToolPointerEvent): boolean {
    if (e.button !== 0) return false;
    const t = this.tess();
    if (!t) return true;
    const viewer = this.app.viewer!;
    // nearest edge polyline in screen space
    let best = -1, bestD = 10;
    for (const ed of t.edges) {
      const p = ed.points;
      for (let i = 0; i + 5 < p.length; i += 3) {
        const a = viewer.worldToScreen([p[i], p[i + 1], p[i + 2]]);
        const b = viewer.worldToScreen([p[i + 3], p[i + 4], p[i + 5]]);
        const dx = b.x - a.x, dy = b.y - a.y;
        const L2 = dx * dx + dy * dy || 1;
        const u = Math.max(0, Math.min(1, ((e.x - a.x) * dx + (e.y - a.y) * dy) / L2));
        const d = Math.hypot(a.x + u * dx - e.x, a.y + u * dy - e.y);
        if (d < bestD) {
          bestD = d;
          best = ed.id;
        }
      }
    }
    if (best >= 0) {
      const edges = this.s.edges.includes(best) ? this.s.edges.filter((x) => x !== best) : [...this.s.edges, best];
      this.upd({ edges });
      this.drawEdges();
    }
    return true;
  }

  private drawEdges() {
    this.edgeOverlay.clear();
    const t = this.tess();
    if (!t) return;
    const sel = new Set(this.s.edges);
    const pts: number[] = [];
    for (const ed of t.edges) {
      if (!sel.has(ed.id)) continue;
      const p = ed.points;
      for (let i = 0; i + 5 < p.length; i += 3) pts.push(p[i], p[i + 1], p[i + 2], p[i + 3], p[i + 4], p[i + 5]);
    }
    if (pts.length) this.edgeOverlay.add(fatSegments(pts, this.selMat)).renderOrder = 40;
  }

  activate() {
    super.activate();
    this.drawEdges();
  }

  renderPanel() {
    const s = this.s;
    return (
      <Section title="Edges">
        <Field label="Body">
          <Select value={s.baseId} options={bodyOptions(this.app).filter((b) => b.value !== this.editId)} onChange={(baseId) => { this.upd({ baseId, edges: [] }); this.drawEdges(); }} />
        </Field>
        <Field label="Type">
          <Segmented value={s.kind} options={[{ value: "fillet", label: "Fillet" }, { value: "chamfer", label: "Chamfer" }]} onChange={(kind) => this.upd({ kind })} />
        </Field>
        <Field label={s.kind === "fillet" ? "Radius" : "Distance"}>
          <NumberInput value={s.radius} unit="mm" min={0.001} step={0.25} onChange={(radius) => this.upd({ radius })} />
        </Field>
        <Stats rows={[["Selected edges", String(s.edges.length)]]} />
        {this.errorNote()}
      </Section>
    );
  }

  deactivate() {
    super.deactivate();
    this.edgeOverlay.dispose();
    this.selMat.dispose();
  }
}

// ---------------------------------------------------------------------------
// Mirror
// ---------------------------------------------------------------------------

class MirrorTool extends FeatureTool<{ baseId: string; plane: string; error: string | null }> {
  id = "mirror";
  label = "Mirror";
  hint = "Mirror a body about a reference plane (e.g. the symmetry plane) or a world plane.";
  constructor(app: App, edit?: BodyEntity) {
    const planes = app.doc.ofKind("primitive").filter((p) => p.def.kind === "plane");
    super(app, { baseId: defaultBody(app), plane: planes.find((p) => p.symmetry)?.id ?? planes[0]?.id ?? "world:YZ", error: null });
    if (edit) this.editId = edit.id;
  }
  baseName() {
    return "Mirror";
  }
  private planeDef(): { origin: Vec3; normal: Vec3 } | null {
    const p = this.s.plane;
    if (p === "world:YZ") return { origin: [0, 0, 0], normal: [1, 0, 0] };
    if (p === "world:ZX") return { origin: [0, 0, 0], normal: [0, 1, 0] };
    if (p === "world:XY") return { origin: [0, 0, 0], normal: [0, 0, 1] };
    const e = this.app.doc.get<PrimitiveEntity>(p);
    return e?.def.kind === "plane" ? { origin: e.def.origin, normal: e.def.normal } : null;
  }
  feature(): FeatureDef | null {
    const pd = this.planeDef();
    return pd && this.s.baseId ? { type: "mirror", baseId: this.s.baseId, planeOrigin: pd.origin, planeNormal: pd.normal } : null;
  }
  renderPanel() {
    const s = this.s;
    const planes = [
      ...this.app.doc.ofKind("primitive").filter((p) => p.def.kind === "plane").map((p) => ({ value: p.id, label: p.name })),
      { value: "world:YZ", label: "World YZ" },
      { value: "world:ZX", label: "World ZX" },
      { value: "world:XY", label: "World XY" },
    ];
    return (
      <Section title="Mirror">
        <Field label="Body">
          <Select value={s.baseId} options={bodyOptions(this.app)} onChange={(baseId) => this.upd({ baseId })} />
        </Field>
        <Field label="Plane">
          <Select value={s.plane} options={planes} onChange={(plane) => this.upd({ plane })} />
        </Field>
        {this.errorNote()}
      </Section>
    );
  }
}

// ---------------------------------------------------------------------------
// Cut target, world axes
// ---------------------------------------------------------------------------

function CutSelect({ app, value, self, onChange }: { app: App; value: string; self: string | null; onChange: (v: string) => void }) {
  return (
    <Field label="Cut from">
      <Select value={value} options={[{ value: "", label: "None (new body)" }, ...bodyOptions(app).filter((b) => b.value !== self)]} onChange={onChange} />
    </Field>
  );
}

const WORLD_AXES: Record<string, Vec3> = { X: [1, 0, 0], Y: [0, 1, 0], Z: [0, 0, 1] };

function spaceAxisOptions(app: App): { value: string; label: string }[] {
  const out = Object.keys(WORLD_AXES).map((a) => ({ value: a, label: `World ${a} axis` }));
  for (const p of app.doc.all()) {
    if (p.kind === "refline") out.push({ value: `ref:${p.id}`, label: p.name });
    if (p.kind === "primitive" && (p.def.kind === "cylinder" || p.def.kind === "cone")) out.push({ value: `ref:${p.id}`, label: `${p.name} axis` });
  }
  return out;
}

function spaceAxis(app: App, key: string): { origin: Vec3; dir: Vec3 } | null {
  if (WORLD_AXES[key]) return { origin: [0, 0, 0], dir: WORLD_AXES[key] };
  const e = app.doc.get(key.slice(4));
  if (e?.kind === "refline") return { origin: e.def.origin, dir: e.def.direction };
  if (e?.kind === "primitive" && e.def.kind === "cylinder") return { origin: e.def.origin, dir: e.def.axis };
  if (e?.kind === "primitive" && e.def.kind === "cone") return { origin: e.def.apex, dir: e.def.axis };
  return null;
}

// ---------------------------------------------------------------------------
// Linear / circular pattern
// ---------------------------------------------------------------------------

class PatternTool extends FeatureTool<{ baseId: string; kind: "linear" | "circular"; axis: string; count: number; value: number; error: string | null }> {
  id = "pattern";
  label = "Pattern";
  hint = "Repeats a body along a direction (linear) or around an axis (circular).";
  constructor(app: App, edit?: BodyEntity, kind: "linear" | "circular" = "linear") {
    const f = edit?.feature.type === "pattern" ? edit.feature : null;
    const k = f?.kind ?? kind;
    super(app, { baseId: f?.baseId ?? defaultBody(app), kind: k, axis: f?.axisRef ?? (k === "linear" ? "X" : "Z"), count: f?.count ?? (k === "linear" ? 3 : 6), value: f?.value ?? (k === "linear" ? 20 : 360), error: null });
    if (edit) this.editId = edit.id;
    this.label = k === "linear" ? "Linear Pattern" : "Circular Pattern";
    if (!this.s.baseId) throw new Error("Create a body first");
  }
  baseName() {
    return this.s.kind === "linear" ? "Linear pattern" : "Circular pattern";
  }
  feature(): FeatureDef | null {
    const s = this.s;
    const ax = spaceAxis(this.app, s.axis);
    if (!ax || !s.baseId) return null;
    return { type: "pattern", kind: s.kind, baseId: s.baseId, count: Math.round(s.count), value: s.value, axisOrigin: ax.origin, axisDir: ax.dir, axisRef: s.axis };
  }
  renderPanel() {
    const s = this.s;
    const linear = s.kind === "linear";
    return (
      <Section title={this.label}>
        <Field label="Body">
          <Select value={s.baseId} options={bodyOptions(this.app).filter((b) => b.value !== this.editId)} onChange={(baseId) => this.upd({ baseId })} />
        </Field>
        <Field label={linear ? "Direction" : "Axis"}>
          <Select value={s.axis} options={spaceAxisOptions(this.app)} onChange={(axis) => this.upd({ axis })} />
        </Field>
        <Field label="Count">
          <NumberInput value={s.count} min={2} max={200} digits={0} onChange={(count) => this.upd({ count })} />
        </Field>
        <Field label={linear ? "Spacing" : "Total angle"}>
          <NumberInput value={s.value} unit={linear ? "mm" : "°"} onChange={(value) => this.upd({ value })} />
        </Field>
        {this.errorNote()}
      </Section>
    );
  }
}

// ---------------------------------------------------------------------------
// Sweep
// ---------------------------------------------------------------------------

const pathOptions = (app: App) =>
  app.doc.ofKind("sketch3d").flatMap((e) => e.curves.map((_, i) => ({ value: `${e.id}:${i}`, label: e.curves.length > 1 ? `${e.name} curve ${i + 1}` : e.name })));

class SweepTool extends FeatureTool<{ path: string; section: "circle" | "sketch"; sketchId: string; diameter: number; cutFrom: string; error: string | null }> {
  id = "sweep";
  label = "Sweep";
  hint = "Sweeps a section along a helix or 3D sketch curve. A profile sketch must already sit at the start of the path.";
  constructor(app: App, edit?: BodyEntity) {
    const f = edit?.feature.type === "sweep" ? edit.feature : null;
    super(app, {
      path: f ? `${f.pathId}:${f.curve}` : (pathOptions(app).at(-1)?.value ?? ""),
      section: f?.sketchId ? "sketch" : "circle",
      sketchId: f?.sketchId ?? defaultSketch(app),
      diameter: f?.diameter ?? 2,
      cutFrom: f?.cutFrom ?? "",
      error: null,
    });
    if (edit) this.editId = edit.id;
    if (!this.s.path) throw new Error("Create a Helix or 3D sketch curve first");
  }
  baseName() {
    return "Sweep";
  }
  feature(): FeatureDef | null {
    const s = this.s;
    const [pathId, curve] = s.path.split(":");
    if (!pathId || (s.section === "sketch" && !s.sketchId)) return null;
    return { type: "sweep", pathId, curve: Number(curve), sketchId: s.section === "sketch" ? s.sketchId : undefined, diameter: s.diameter, cutFrom: s.cutFrom || undefined };
  }
  renderPanel() {
    const s = this.s;
    return (
      <Section title="Sweep">
        <Field label="Path">
          <Select value={s.path} options={pathOptions(this.app)} onChange={(path) => this.upd({ path })} />
        </Field>
        <Field label="Section">
          <Segmented value={s.section} options={[{ value: "circle", label: "Circle" }, { value: "sketch", label: "Sketch" }]} onChange={(section) => this.upd({ section })} />
        </Field>
        {s.section === "circle" ? (
          <Field label="Diameter">
            <NumberInput value={s.diameter} unit="mm" min={0.01} step={0.5} onChange={(diameter) => this.upd({ diameter })} />
          </Field>
        ) : (
          <Field label="Profile">
            <Select value={s.sketchId} options={sketchOptions(this.app)} onChange={(sketchId) => this.upd({ sketchId })} />
          </Field>
        )}
        <CutSelect app={this.app} value={s.cutFrom} self={this.editId} onChange={(cutFrom) => this.upd({ cutFrom })} />
        {this.errorNote()}
      </Section>
    );
  }
}

// ---------------------------------------------------------------------------
// Helix curve
// ---------------------------------------------------------------------------

class HelixTool extends Tool<{ axis: string; radius: number; pitch: number; turns: number; leftHand: boolean }> {
  id = "helix";
  label = "Helix";
  hint = "Creates a helix curve for springs and threads. Use Sweep to give it a section.";
  private overlay = new Overlay(this.app);
  private mat = lineMaterial({ color: "#2dd4bf", width: 2.5, depthTest: false });
  constructor(app: App) {
    super(app, { axis: "Z", radius: 10, pitch: 5, turns: 5, leftHand: false });
  }
  private points(): Vec3[] | null {
    const s = this.s;
    const ax = spaceAxis(this.app, s.axis);
    if (!ax || !(s.radius > 0 && s.pitch > 0 && s.turns > 0)) return null;
    return helixPoints({ origin: ax.origin, axis: ax.dir, radius: s.radius, pitch: s.pitch, turns: s.turns, leftHand: s.leftHand });
  }
  activate() {
    this.draw();
  }
  private draw() {
    this.overlay.clear();
    const p = this.points();
    if (p) this.overlay.add(fatSegments(p.slice(1).flatMap((q, i) => [...p[i], ...q]), this.mat)).renderOrder = 30;
    this.app.viewer?.requestRender();
  }
  private upd(patch: Partial<typeof this.s>) {
    this.set(patch);
    this.draw();
  }
  renderPanel() {
    const s = this.s;
    return (
      <Section title="Helix">
        <Field label="Axis">
          <Select value={s.axis} options={spaceAxisOptions(this.app)} onChange={(axis) => this.upd({ axis })} />
        </Field>
        <Field label="Radius">
          <NumberInput value={s.radius} unit="mm" min={0.01} onChange={(radius) => this.upd({ radius })} />
        </Field>
        <Field label="Pitch">
          <NumberInput value={s.pitch} unit="mm" min={0.01} onChange={(pitch) => this.upd({ pitch })} />
        </Field>
        <Field label="Turns">
          <NumberInput value={s.turns} min={0.1} max={100} step={0.5} onChange={(turns) => this.upd({ turns })} />
        </Field>
        <Check checked={s.leftHand} onChange={(leftHand) => this.upd({ leftHand })}>
          Left hand
        </Check>
      </Section>
    );
  }
  async commit() {
    const points = this.points();
    if (!points) return false;
    const e = this.app.doc.transact("Helix", () =>
      this.app.doc.add<Sketch3DEntity>({ id: newId("s3"), kind: "sketch3d", name: this.app.doc.uniqueName("Helix"), visible: true, curves: [{ points, closed: false }], helix: true }),
    );
    this.app.setActiveEntity(e.id);
  }
  deactivate() {
    this.overlay.dispose();
    this.mat.dispose();
  }
}

// ---------------------------------------------------------------------------
// Split / thicken
// ---------------------------------------------------------------------------

class SplitTool extends FeatureTool<{ baseId: string; plane: string; keep: "front" | "back" | "both"; error: string | null }> {
  id = "splitBody";
  label = "Split";
  hint = "Cuts a body or surface with a fitted or world plane.";
  constructor(app: App, edit?: BodyEntity) {
    const f = edit?.feature.type === "split" ? edit.feature : null;
    const planes = app.doc.ofKind("primitive").filter((p) => p.def.kind === "plane");
    super(app, { baseId: f?.baseId ?? defaultBody(app), plane: f ? "saved" : (planes[0]?.id ?? "world:XY"), keep: f?.keep ?? "back", error: null });
    if (edit) this.editId = edit.id;
  }
  baseName() {
    return "Split";
  }
  private planeDef(): { origin: Vec3; normal: Vec3 } | null {
    const p = this.s.plane;
    if (p === "saved") {
      const f = this.app.doc.get<BodyEntity>(this.editId!)?.feature;
      return f?.type === "split" ? { origin: f.planeOrigin, normal: f.planeNormal } : null;
    }
    if (p.startsWith("world:")) return { origin: [0, 0, 0], normal: p === "world:YZ" ? [1, 0, 0] : p === "world:ZX" ? [0, 1, 0] : [0, 0, 1] };
    const e = this.app.doc.get<PrimitiveEntity>(p);
    return e?.def.kind === "plane" ? { origin: e.def.origin, normal: e.def.normal } : null;
  }
  feature(): FeatureDef | null {
    const pd = this.planeDef();
    return pd && this.s.baseId ? { type: "split", baseId: this.s.baseId, planeOrigin: pd.origin, planeNormal: pd.normal, keep: this.s.keep } : null;
  }
  renderPanel() {
    const s = this.s;
    const planes = [
      ...(this.editId ? [{ value: "saved", label: "Current plane" }] : []),
      ...this.app.doc.ofKind("primitive").filter((p) => p.def.kind === "plane").map((p) => ({ value: p.id, label: p.name })),
      ...["XY", "YZ", "ZX"].map((a) => ({ value: `world:${a}`, label: `World ${a}` })),
    ];
    return (
      <Section title="Split">
        <Field label="Body">
          <Select value={s.baseId} options={bodyOptions(this.app).filter((b) => b.value !== this.editId)} onChange={(baseId) => this.upd({ baseId })} />
        </Field>
        <Field label="Plane">
          <Select value={s.plane} options={planes} onChange={(plane) => this.upd({ plane })} />
        </Field>
        <Field label="Keep">
          <Segmented value={s.keep} options={[{ value: "front", label: "Front" }, { value: "back", label: "Back" }, { value: "both", label: "Both" }]} onChange={(keep) => this.upd({ keep })} />
        </Field>
        {this.errorNote()}
      </Section>
    );
  }
}

class ThickenTool extends FeatureTool<{ baseId: string; thickness: number; error: string | null }> {
  id = "thicken";
  label = "Thicken";
  hint = "Turns a surface into a solid. A negative value thickens the other way.";
  constructor(app: App, edit?: BodyEntity) {
    const f = edit?.feature.type === "thicken" ? edit.feature : null;
    super(app, { baseId: f?.baseId ?? defaultBody(app), thickness: f?.thickness ?? 2, error: null });
    if (edit) this.editId = edit.id;
  }
  baseName() {
    return "Thicken";
  }
  feature(): FeatureDef | null {
    return this.s.baseId && this.s.thickness ? { type: "thicken", baseId: this.s.baseId, thickness: this.s.thickness } : null;
  }
  renderPanel() {
    const s = this.s;
    return (
      <Section title="Thicken">
        <Field label="Surface">
          <Select value={s.baseId} options={bodyOptions(this.app).filter((b) => b.value !== this.editId)} onChange={(baseId) => this.upd({ baseId })} />
        </Field>
        <Field label="Thickness">
          <NumberInput value={s.thickness} unit="mm" step={0.5} onChange={(thickness) => this.upd({ thickness })} />
        </Field>
        {this.errorNote()}
      </Section>
    );
  }
}

export function startModelTool(app: App, id: string): void {
  if (id === "cutExtrude" || id === "cutRevolve") {
    if (!defaultBody(app)) throw new Error("Create a body to cut first");
    return app.startTool(id === "cutExtrude" ? new ExtrudeTool(app, undefined, true) : new RevolveTool(app, undefined, true));
  }
  if (id === "linearPattern" || id === "circularPattern") return app.startTool(new PatternTool(app, undefined, id === "linearPattern" ? "linear" : "circular"));
  const map: Record<string, ToolClass> = {
    extrude: ExtrudeTool,
    revolve: RevolveTool,
    loft: LoftTool,
    primitiveBody: PrimitiveBodyTool,
    boolean: BooleanTool,
    fillet: FilletTool,
    mirror: MirrorTool,
    sweep: SweepTool,
    splitBody: SplitTool,
    thicken: ThickenTool,
    helix: HelixTool,
  };
  const T = map[id];
  if (T) app.startTool(new T(app));
}

export async function editBody(app: App, id: string): Promise<void> {
  const b = app.doc.get<BodyEntity>(id);
  if (!b) return;
  const f = b.feature;
  switch (f.type) {
    case "sweep":
      return app.startTool(new SweepTool(app, b));
    case "pattern":
      return app.startTool(new PatternTool(app, b));
    case "split":
      return app.startTool(new SplitTool(app, b));
    case "thicken":
      return app.startTool(new ThickenTool(app, b));
    case "extrude":
      return app.startTool(new ExtrudeTool(app, b));
    case "revolve":
      return app.startTool(new RevolveTool(app, b));
    case "loft":
      return app.startTool(new LoftTool(app, b));
    case "boolean":
      return app.startTool(new BooleanTool(app, b));
    case "fillet":
    case "chamfer":
      return app.startTool(new FilletTool(app, b));
    case "mirror":
      return app.startTool(new MirrorTool(app, b));
    case "fitSurface": {
      const m = await import("./fitSurfaceTool");
      return m.startFitSurface(app, id);
    }
    case "freeform": {
      const m = await import("./freeformTools");
      return m.startFreeformTool(app, "quadSurface", id);
    }
    default:
      app.toast("info", "This feature has no editable parameters");
  }
}

void mm;
