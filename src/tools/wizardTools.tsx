/**
 * Extrude / Revolve / Fillet wizards: select triangles on the scan, check the preview and press OK
 * to get one editable feature, merged into or cut from the chosen body.
 */
import type { UiState } from "../app/ui-state";
import type { App } from "../app/App";
import { compute } from "../app/compute";
import { newId } from "../core/document";
import type { BodyEntity, FeatureDef, PrimitiveEntity, SketchEntity } from "../core/entities";
import type { Vec3 } from "../core/types";
import { filletEdges, roundTo, type FilletFit, type WizardResult } from "../convert/wizard";
import { extractProfiles } from "../sketch/profiles";
import { Field, Section, Segmented, Select, Stats } from "../ui/widgets";
import { KernelPreview } from "./modelTools";
import { Tool } from "./Tool";

type Kind = "extrude" | "revolve" | "fillet";
type Round = "0" | "0.1" | "0.5" | "1";
type Operation = "auto" | "add" | "cut";

interface State {
  round: Round;
  operation: Operation;
  /** body the feature is merged into or cut from; "" makes a new body */
  target: string;
  result: WizardResult | null;
  fillet: (FilletFit & { radius: number; edges: number[] }) | null;
  running: boolean;
  error: string | null;
}

const TITLE = { extrude: "Extrude Wizard", revolve: "Revolve Wizard", fillet: "Fillet Wizard" };
const HINT = {
  extrude: "Click ONE flat face (smart select is on): the top of a boss, or the floor of a pocket.",
  revolve: "Select the round surface of one journal, boss or bore. Pick a reference axis first to force it.",
  fillet: "Select only the rounded surface of a fillet.",
};

class WizardTool extends Tool<State> {
  id: string;
  label: string;
  allowMeshSelection = true;
  /** selection mode to go back to when the wizard closes */
  private previousMode: UiState["selectionMode"] | null = null;
  okLabel = "Create feature";
  private preview: KernelPreview;
  private meshId: string;
  private axis: { origin: Vec3; dir: Vec3 } | undefined;
  private timer = 0;
  private token = 0;

  constructor(
    app: App,
    private kind: Kind,
  ) {
    const bodies = app.doc.ofKind("body").filter((b) => b.visible);
    super(app, { round: "0.1", operation: "auto", target: bodies[bodies.length - 1]?.id ?? "", result: null, fillet: null, running: false, error: null });
    this.id = `${kind}Wizard`;
    this.label = TITLE[kind];
    this.hint = HINT[kind];
    const mesh = app.activeMesh();
    if (!mesh) throw new Error("Import a scan first");
    this.meshId = mesh.id;
    const picked = app.doc.get(app.ui.get().activeEntityId);
    if (picked?.kind === "refline") this.axis = { origin: picked.def.origin, dir: picked.def.direction };
    this.preview = new KernelPreview(app, (error) => {
      if (error) this.set({ error });
    });
  }

  activate() {
    // one click on a face selects all of it
    this.previousMode = this.app.ui.get().selectionMode;
    this.app.ui.patch({ selectionMode: "smart" });
    this.schedule();
  }

  onSelectionChanged() {
    this.schedule();
  }

  private upd(patch: Partial<State>) {
    this.set(patch);
    this.schedule();
  }

  private schedule() {
    window.clearTimeout(this.timer);
    this.token++;
    this.timer = window.setTimeout(() => void this.run(), 400);
  }

  private async run() {
    const token = ++this.token;
    const mesh = this.app.doc.get(this.meshId);
    const rt = this.app.sync?.meshRuntime(this.meshId);
    this.preview.clear();
    if (mesh?.kind !== "mesh" || !rt?.selectionCount) return this.set({ result: null, fillet: null, error: null, running: false });
    this.set({ running: true, error: null });
    try {
      const { round, operation, target } = this.s;
      const out = await compute.run<WizardResult | (FilletFit & { points: Float32Array })>("wizard", {
        mesh: mesh.mesh,
        mask: rt.selection.slice(),
        kind: this.kind,
        opts: { round: Number(round), operation },
        axis: this.axis,
      });
      if (token !== this.token) return;
      if ("points" in out) {
        const radius = roundTo(out.radius, Number(round));
        let edges: number[] = [];
        if (target && radius > 0) {
          const k = await this.app.getKernel();
          const tess = await k.tessellate(await this.app.features.ensureShape(target), { linearDeflection: 0.05, angularDeflectionDeg: 10 });
          edges = filletEdges(tess.edges, out.points, radius);
        }
        if (token !== this.token) return;
        this.set({ fillet: { radius, kind: out.kind, rms: out.rms, edges }, result: null, running: false });
        if (edges.length) this.preview.update(async (kk) => kk.fillet(await this.app.features.ensureShape(target), edges, radius));
      } else {
        this.set({ result: out, fillet: null, running: false });
        const { profile } = extractProfiles(out.sketch);
        const f = out.feature;
        this.preview.update((k) =>
          f.type === "extrude"
            ? k.extrude({ frame: out.frame, profile, distance: f.distance, draftDeg: f.draftDeg })
            : k.revolve({ frame: out.frame, profile, axisOrigin: f.axisOrigin, axisDir: f.axisDir, angleDeg: 360 }),
        );
      }
    } catch (e) {
      if (token === this.token) this.set({ result: null, fillet: null, running: false, error: e instanceof Error ? e.message : String(e) });
    }
  }

  async commit() {
    const { result, fillet, target, running } = this.s;
    if (running) return false;
    const body = (name: string, feature: FeatureDef) => {
      if (target) this.app.doc.update(target, { visible: false });
      return this.app.doc.add<BodyEntity>({ id: newId("b"), kind: "body", name: this.app.doc.uniqueName(name), visible: true, feature, consumes: target ? [target] : undefined });
    };
    if (this.kind === "fillet") {
      if (!fillet?.edges.length) {
        this.app.toast("error", "No matching sharp edge on the chosen body");
        return false;
      }
      const e = this.app.doc.transact(this.label, () => body(`Fillet R${fillet.radius}`, { type: "fillet", baseId: target, edges: fillet.edges, radius: fillet.radius }));
      this.app.setActiveEntity(e.id);
      return;
    }
    if (!result) {
      this.app.toast("error", "Select a region on the scan first");
      return false;
    }
    if (result.op === "cut" && !target) {
      this.app.toast("error", "Choose the body to cut from");
      return false;
    }
    const e = this.app.doc.transact(this.label, () => {
      const { frame } = result;
      this.app.doc.add<PrimitiveEntity>({ id: newId("r"), kind: "primitive", name: this.app.doc.uniqueName(`Plane - ${result.name}`), visible: false, def: { kind: "plane", origin: frame.origin, normal: frame.zAxis }, meshId: this.meshId, displaySize: this.app.sceneSize() * 0.4 });
      const sketchId = this.app.doc.add<SketchEntity>({ id: newId("s"), kind: "sketch", name: this.app.doc.uniqueName(`Sketch - ${result.name}`), visible: false, frame, sketch: result.sketch, sections: [] }).id;
      const merge = target ? (result.op === "cut" ? { cutFrom: target } : { joinTo: target }) : {};
      const f = result.feature;
      return body(
        result.name,
        f.type === "extrude"
          ? { type: "extrude", sketchId, distance: f.distance, distance2: 0, solid: true, draftDeg: f.draftDeg, ...merge }
          : { type: "revolve", sketchId, axisOrigin: f.axisOrigin, axisDir: f.axisDir, angleDeg: 360, solid: true, ...merge },
      );
    });
    this.app.setActiveEntity(e.id);
  }

  deactivate() {
    if (this.previousMode) this.app.ui.patch({ selectionMode: this.previousMode });
    window.clearTimeout(this.timer);
    this.token++;
    this.preview.dispose();
  }

  renderPanel() {
    const s = this.s;
    const bodies = this.app.doc.ofKind("body").filter((b) => b.visible);
    return (
      <>
        <Section title="Settings">
          <Field label="Round to (mm)">
            <Segmented<Round> value={s.round} options={[{ value: "0", label: "Off" }, { value: "0.1", label: "0.1" }, { value: "0.5", label: "0.5" }, { value: "1", label: "1" }]} onChange={(round) => this.upd({ round })} />
          </Field>
          {this.kind !== "fillet" && (
            <Field label="Operation">
              <Segmented<Operation> value={s.operation} options={[{ value: "auto", label: "Auto" }, { value: "add", label: "Boss" }, { value: "cut", label: "Cut" }]} onChange={(operation) => this.upd({ operation })} />
            </Field>
          )}
          <Field label="Body">
            <Select value={s.target} options={[{ value: "", label: "New body" }, ...bodies.map((b) => ({ value: b.id, label: b.name }))]} onChange={(target) => this.upd({ target })} />
          </Field>
        </Section>
        <Section title="Result">
          {s.running ? (
            <div className="note">Measuring…</div>
          ) : s.result ? (
            <Stats rows={s.result.info} />
          ) : s.fillet ? (
            <Stats rows={[["Radius", `${s.fillet.radius} mm`], ["Type", s.fillet.kind], ["Fit error", `${s.fillet.rms.toFixed(3)} mm`], ["Edges to round", s.target ? s.fillet.edges.length : "choose a body"]]} />
          ) : (
            <div className="note">{HINT[this.kind]}</div>
          )}
          {s.error && <div className="note err" style={{ marginTop: 8 }}>{s.error}</div>}
        </Section>
      </>
    );
  }
}

export function startWizard(app: App, id: string): void {
  app.startTool(new WizardTool(app, id.replace("Wizard", "") as Kind));
}
