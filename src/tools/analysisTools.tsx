/** Analysis tools: CAD-vs-scan deviation map, curvature map and measurements. */
import type { App } from "../app/App";
import type { MeshEntity, PrimitiveEntity, RefLineEntity } from "../core/entities";
import type { LineDef, MeshData, PlaneDef, Vec3 } from "../core/types";
import { compute } from "../app/compute";
import { Tool, type ToolClass, type ToolPointerEvent } from "./Tool";
import { Overlay } from "./overlay";
import { Section, Field, NumberInput, Segmented, Stats, Check, Select, Slider, mm, int } from "../ui/widgets";
import { deviationColors, robustRange, sequentialColors } from "../analysis/colormap";
import { deviationStats, greyBeyond, percent, type DeviationStats } from "../analysis/stats";
import { findVolumeErrors, type VolumeRegion } from "../analysis/volumeErrors";
import type { MeshView } from "../viewer/MeshView";
import type { BodyView } from "../viewer/views";
import { fatSegments, lineMaterial, pointSprites } from "../viewer/draw";
import { copyReport, reportText } from "./report";
import { inspectDiameters, type InspectResult } from "../analysis/inspect";
import { inspectionPdf, verdict, zoneName, type InspectLine } from "../analysis/inspectPdf";
import { saveFile } from "./files";
import { gdtChecks, type GdtFeature } from "../fit/gdt";
import { angleBetweenLines, angleBetweenPlanes, axisOf, distancePointLine, distancePointPlane } from "../fit/reference";

function resetMeshColors(app: App, meshId: string) {
  const mv = app.sync?.view<MeshView>(meshId);
  const e = app.doc.get<MeshEntity>(meshId);
  if (mv && e) {
    mv.setColorMode("solid", null);
    app.applyMeshDisplay(mv, e);
  }
}

/** Merge the tessellations of all visible bodies into one triangle mesh. */
function bodiesMesh(app: App): MeshData | null {
  const parts: { positions: Float32Array; indices: Uint32Array; normals: Float32Array }[] = [];
  for (const b of app.doc.ofKind("body")) {
    if (!b.visible) continue;
    const t = app.sync?.view<BodyView>(b.id)?.tess;
    if (t) parts.push(t);
  }
  if (!parts.length) return null;
  let nv = 0, nt = 0;
  for (const p of parts) {
    nv += p.positions.length / 3;
    nt += p.indices.length / 3;
  }
  const positions = new Float32Array(nv * 3), normals = new Float32Array(nv * 3), indices = new Uint32Array(nt * 3);
  let vo = 0, to = 0;
  for (const p of parts) {
    positions.set(p.positions, vo * 3);
    normals.set(p.normals, vo * 3);
    for (let i = 0; i < p.indices.length; i++) indices[to * 3 + i] = p.indices[i] + vo;
    vo += p.positions.length / 3;
    to += p.indices.length / 3;
  }
  return { positions, indices, normals };
}

// ---------------------------------------------------------------------------
// Deviation
// ---------------------------------------------------------------------------

interface DeviationState {
  target: "scan" | "cad";
  range: number;
  autoRange: boolean;
  tolerance: number;
  maxDistance: number;
  stats: DeviationStats | null;
  running: boolean;
  regions: VolumeRegion[] | null;
}

class DeviationTool extends Tool<DeviationState> {
  id = "deviation";
  label = "Deviation Analysis";
  hint = "Distance between the CAD bodies and the scan. Green = within tolerance, red = material above the CAD surface, blue = below.";
  okLabel: string | null = null;
  private meshId: string;
  private values: Float32Array | null = null;
  private bodyColored: string[] = [];
  private marks = new Overlay(this.app);
  /** vertices that `values` belong to */
  private points: Float32Array | null = null;

  constructor(app: App) {
    const size = app.sceneSize();
    super(app, { target: "scan", range: 0.5, autoRange: true, tolerance: 0.1, maxDistance: Math.max(1, Math.round(size * 0.02)), stats: null, running: false, regions: null });
    const m = app.activeMesh();
    if (!m) throw new Error("Import a mesh first");
    this.meshId = m.id;
    if (!app.doc.ofKind("body").some((b) => b.visible)) throw new Error("Create (and show) at least one CAD body first");
  }

  activate() {
    void this.run();
  }

  async run() {
    const mesh = this.app.doc.get<MeshEntity>(this.meshId)?.mesh;
    const cad = bodiesMesh(this.app);
    if (!mesh || !cad) {
      this.app.toast("error", "No tessellated bodies to compare against yet — wait for them to finish building");
      return;
    }
    this.set({ running: true });
    this.clearColors();
    try {
      let values: Float32Array;
      if (this.s.target === "scan") {
        // split scan vertices across the worker pool
        const nv = mesh.positions.length / 3;
        // closed solids get a robust inside/outside sign (ray parity)
        const closed = await this.allSolid();
        const parts = Math.max(1, Math.min(compute.size, Math.ceil(nv / 50000)));
        const step = Math.ceil(nv / parts);
        const jobs: Promise<Float32Array>[] = [];
        for (let i = 0; i < parts; i++) {
          const start = i * step, end = Math.min(nv, start + step);
          jobs.push(compute.run<Float32Array>("deviation", { points: mesh.positions, start, end, target: cad, maxDistance: Infinity, closed }));
        }
        const res = await this.app.busy("Computing deviation", () => Promise.all(jobs));
        if (!res) return;
        values = new Float32Array(nv);
        let o = 0;
        for (const r of res) {
          values.set(r, o);
          o += r.length;
        }
      } else {
        const rt = this.app.sync!.meshRuntime(this.meshId)!;
        const n = cad.positions.length / 3;
        values = new Float32Array(n);
        const q = rt.spatial;
        for (let i = 0; i < n; i++) {
          const p: Vec3 = [cad.positions[3 * i], cad.positions[3 * i + 1], cad.positions[3 * i + 2]];
          const hit = q.closestPoint(p, Infinity);
          if (!hit) {
            values[i] = NaN;
            continue;
          }
          // sign: scan above the CAD surface (along the CAD normal) is positive
          const n3: Vec3 = [cad.normals![3 * i], cad.normals![3 * i + 1], cad.normals![3 * i + 2]];
          const s = (hit.point[0] - p[0]) * n3[0] + (hit.point[1] - p[1]) * n3[1] + (hit.point[2] - p[2]) * n3[2];
          values[i] = s >= 0 ? hit.distance : -hit.distance;
        }
      }
      this.values = values;
      this.points = this.s.target === "scan" ? mesh.positions : cad.positions;
      this.marks.clear();
      this.set({ regions: null });
      this.computeStats();
      if (this.s.autoRange) this.set({ range: Math.max(this.s.tolerance * 2, Number(robustRange(greyBeyond(values, this.s.maxDistance), 0.99).toPrecision(2))) });
      this.applyColors();
    } finally {
      this.set({ running: false });
    }
  }

  /** Click on the colour map to read the deviation there. */
  onPointerDown(e: ToolPointerEvent): boolean {
    if (e.button !== 0 || !this.values || !this.points) return false;
    const hit = e.pick();
    if (!hit) return false;
    const P = this.points;
    let best = -1, near = Infinity;
    for (let i = 0; i < P.length; i += 3) {
      const d = (P[i] - hit.point[0]) ** 2 + (P[i + 1] - hit.point[1]) ** 2 + (P[i + 2] - hit.point[2]) ** 2;
      if (d < near) [near, best] = [d, i / 3];
    }
    if (best >= 0) this.mark(best, "");
    return true;
  }

  private mark(vertex: number, prefix: string) {
    const P = this.points!, v = this.values![vertex];
    const at: Vec3 = [P[3 * vertex], P[3 * vertex + 1], P[3 * vertex + 2]];
    this.marks.clear();
    this.marks.add(pointSprites(new Float32Array(at), "#ffffff", 10));
    this.marks.label(`${prefix}${Number.isFinite(v) ? `${v >= 0 ? "+" : ""}${v.toFixed(3)} mm` : "not modelled here"}`, at);
  }

  /** Patches of extra or missing material, biggest first (scan colouring only). */
  private findRegions() {
    const mesh = this.app.doc.get<MeshEntity>(this.meshId)?.mesh;
    if (!mesh || !this.values || this.s.target !== "scan") return;
    const size = this.app.sceneSize();
    // patches under about 1/10000 of the part's footprint are scan noise
    const regions = findVolumeErrors(mesh.positions, mesh.indices, this.values, this.s.tolerance, size * size * 1e-4);
    this.set({ regions: regions.slice(0, 20) });
    if (!regions.length) this.app.toast("info", "No patch of extra or missing material beyond the tolerance");
  }

  private showRegion(r: VolumeRegion) {
    const P = this.points;
    if (!P) return;
    const at: Vec3 = [P[3 * r.peakVertex], P[3 * r.peakVertex + 1], P[3 * r.peakVertex + 2]];
    this.marks.clear();
    this.marks.add(pointSprites(new Float32Array(at), "#ffffff", 10));
    this.marks.label(`${r.kind === "extra" ? "Extra" : "Missing"} ≈ ${r.volume.toFixed(1)} mm³`, at);
    this.app.viewer?.controls.target.set(...at);
    this.app.viewer?.requestRender();
  }

  private showWorst() {
    const v = this.values;
    if (!v) return;
    let worst = -1;
    for (let i = 0; i < v.length; i++) if (Number.isFinite(v[i]) && (worst < 0 || Math.abs(v[i]) > Math.abs(v[worst]))) worst = i;
    if (worst >= 0) this.mark(worst, "Worst ");
  }

  /** True when every visible body is a closed solid (enables the ray-parity sign). */
  private async allSolid(): Promise<boolean> {
    try {
      const k = await this.app.getKernel();
      for (const b of this.app.doc.ofKind("body")) {
        if (!b.visible) continue;
        const info = await k.info(await this.app.features.ensureShape(b.id));
        if (info.type !== "solid" || !info.closed) return false;
      }
      return true;
    } catch {
      return false;
    }
  }

  private computeStats() {
    this.set({ stats: deviationStats(this.values!, this.s.tolerance, this.s.maxDistance) });
  }

  private applyColors() {
    const v = this.values;
    if (!v) return;
    const s = this.s;
    const colors = deviationColors(greyBeyond(v, s.maxDistance), s.range, s.tolerance);
    if (s.target === "scan") {
      this.app.sync?.view<MeshView>(this.meshId)?.updateMapColors(colors);
    } else {
      // distribute over the bodies in the same order as bodiesMesh()
      let o = 0;
      this.bodyColored = [];
      for (const b of this.app.doc.ofKind("body")) {
        if (!b.visible) continue;
        const view = this.app.sync?.view<BodyView>(b.id);
        const t = view?.tess;
        if (!t || !view) continue;
        const n = t.positions.length / 3;
        view.setVertexColors(colors.slice(o * 3, (o + n) * 3));
        this.bodyColored.push(b.id);
        o += n;
      }
    }
    const st = s.stats;
    this.app.ui.patch({
      legend: {
        title: s.target === "scan" ? "Scan → CAD deviation" : "CAD → scan deviation",
        min: -s.range,
        max: s.range,
        tolerance: s.tolerance,
        stats: st ? [`RMS ${st.rms.toFixed(3)} mm`, `In tolerance ${percent(st.within)}`, `Beyond ${s.maxDistance} mm: ${percent(st.beyond)}`] : undefined,
      },
    });
  }

  private clearColors() {
    resetMeshColors(this.app, this.meshId);
    for (const id of this.bodyColored) this.app.sync?.view<BodyView>(id)?.setVertexColors(null);
    this.bodyColored = [];
  }

  renderPanel() {
    const s = this.s;
    const st = s.stats;
    const meshes = this.app.doc.ofKind("mesh").map((m) => ({ value: m.id, label: m.name }));
    return (
      <>
        <Section title="Compare">
          <Field label="Scan">
            <Select value={this.meshId} options={meshes} onChange={(id) => { this.clearColors(); this.meshId = id; void this.run(); }} />
          </Field>
          <Field label="Colour">
            <Segmented value={s.target} options={[{ value: "scan", label: "Scan" }, { value: "cad", label: "CAD" }]} onChange={(target) => { this.set({ target }); void this.run(); }} />
          </Field>
          <Field label="Max distance">
            <NumberInput value={s.maxDistance} unit="mm" min={0.01} onChange={(maxDistance) => { this.set({ maxDistance }); if (this.values) { this.computeStats(); this.applyColors(); } }} />
          </Field>
          <div className="note">Points farther than this are shown grey. They are still counted as out of tolerance.</div>
        </Section>
        <Section title="Colour scale">
          <Field label="Tolerance ±">
            <NumberInput value={s.tolerance} unit="mm" min={0} step={0.01} onChange={(tolerance) => { this.set({ tolerance }); this.computeStats(); this.applyColors(); }} />
          </Field>
          <Field label="Range ±">
            <NumberInput value={s.range} unit="mm" min={0.001} step={0.05} onChange={(range) => { this.set({ range, autoRange: false }); this.applyColors(); }} />
          </Field>
          <Check checked={s.autoRange} onChange={(autoRange) => this.set({ autoRange })}>
            Auto range on recompute
          </Check>
          <button className="btn small" onClick={() => void this.run()} disabled={s.running}>
            Recompute
          </button>
        </Section>
        <Section title="Statistics">
          {st ? (
            <Stats
              rows={[
                ["Points compared", `${int(st.count)} / ${int(st.total)}`],
                ["Mean", mm(st.mean, 4)],
                ["RMS", mm(st.rms, 4), st.rms <= s.tolerance ? "good" : "warn"],
                ["Largest +", st.max > 0 ? mm(st.max, 4) : "none"],
                ["Largest −", st.min < 0 ? mm(st.min, 4) : "none"],
                ["Within ±tol", percent(st.within)],
                ["Beyond max distance", percent(st.beyond), st.beyond > 0 ? "bad" : "good"],
                [
                  s.target === "scan" ? "Scan inside CAD" : "CAD inside scan",
                  st.inside ? `${int(st.inside)} pts` : "none",
                  st.inside ? "warn" : "good",
                ],
              ]}
            />
          ) : (
            <div className="note">{s.running ? "Computing…" : "No data"}</div>
          )}
          <button className="btn small" onClick={() => this.showWorst()} disabled={!st}>
            Show worst point
          </button>
          <button
            className="btn small"
            disabled={!st}
            onClick={() =>
              st &&
              void copyReport(
                this.app,
                reportText(
                  "Deviation, scan vs CAD",
                  [
                    ["Points compared", `${int(st.count)} / ${int(st.total)}`],
                    ["Mean", mm(st.mean, 4)],
                    ["RMS", mm(st.rms, 4)],
                    ["Largest +", st.max > 0 ? mm(st.max, 4) : "none"],
                    ["Largest -", st.min < 0 ? mm(st.min, 4) : "none"],
                    [`Within +-${s.tolerance} mm`, percent(st.within)],
                    [`Beyond ${s.maxDistance} mm`, percent(st.beyond)],
                  ],
                  s.regions?.length ? [`Extra material ${s.regions.filter((r) => r.kind === "extra").reduce((a, r) => a + r.volume, 0).toFixed(1)} mm3, missing ${s.regions.filter((r) => r.kind === "missing").reduce((a, r) => a + r.volume, 0).toFixed(1)} mm3 (estimates)`] : [],
                ),
              )
            }
          >
            Copy report
          </button>
          <div className="note">Click anywhere on the coloured part to read the value there.</div>
        </Section>
        <Section title="Volume errors">
          <button className="btn small" onClick={() => this.findRegions()} disabled={!st || s.target !== "scan"}>
            Find extra / missing material
          </button>
          {s.target !== "scan" && <div className="note">Colour the scan (not the CAD) to find volume errors.</div>}
          {s.regions && s.regions.length > 0 && (
            <>
              <Stats
                rows={[
                  ["Extra", `${s.regions.filter((r) => r.kind === "extra").reduce((a, r) => a + r.volume, 0).toFixed(1)} mm³`, "warn"],
                  ["Missing", `${s.regions.filter((r) => r.kind === "missing").reduce((a, r) => a + r.volume, 0).toFixed(1)} mm³`, "warn"],
                ]}
              />
              <div className="note">Click a patch to go to its worst point. Volumes are estimates (area × mean deviation).</div>
              {s.regions.map((r, i) => (
                <button key={i} className="btn small" onClick={() => this.showRegion(r)}>
                  {r.kind === "extra" ? "Extra" : "Missing"} {r.volume.toFixed(1)} mm³ · {r.area.toFixed(0)} mm² · peak {r.peak >= 0 ? "+" : ""}{r.peak.toFixed(2)}
                </button>
              ))}
            </>
          )}
        </Section>
      </>
    );
  }

  deactivate() {
    this.marks.dispose();
    this.clearColors();
    this.app.ui.patch({ legend: null });
  }
}

// ---------------------------------------------------------------------------
// Wall thickness
// ---------------------------------------------------------------------------

interface WallState {
  /** thinnest wall that is still fine, mm */
  minWall: number;
  /** thickness shown in the coolest colour, mm */
  range: number;
  running: boolean;
  below: number | null;
  thinnest: number | null;
}

class WallThicknessTool extends Tool<WallState> {
  id = "wallThickness";
  label = "Wall Thickness";
  hint = "Thickness of the scan from one surface to the one behind it. Red = thin, blue = thick, grey = no wall found.";
  okLabel: string | null = null;
  private meshId: string;
  private values: Float32Array | null = null;
  private marks = new Overlay(this.app);

  constructor(app: App) {
    super(app, { minWall: 2, range: 10, running: false, below: null, thinnest: null });
    const m = app.activeMesh();
    if (!m) throw new Error("Import a mesh first");
    this.meshId = m.id;
  }

  activate() {
    void this.run();
  }

  async run() {
    const mesh = this.app.doc.get<MeshEntity>(this.meshId)?.mesh;
    if (!mesh) return;
    this.set({ running: true });
    try {
      const nv = mesh.positions.length / 3;
      const parts = Math.max(1, Math.min(compute.size, Math.ceil(nv / 50000)));
      const step = Math.ceil(nv / parts);
      const jobs: Promise<Float32Array>[] = [];
      for (let i = 0; i < parts; i++) jobs.push(compute.run<Float32Array>("wallThickness", { mesh, start: i * step, end: Math.min(nv, (i + 1) * step) }));
      const res = await this.app.busy("Measuring wall thickness", () => Promise.all(jobs));
      if (!res) return;
      const values = new Float32Array(nv);
      let o = 0;
      for (const r of res) {
        values.set(r, o);
        o += r.length;
      }
      this.values = values;
      this.set({ range: Math.max(this.s.minWall * 2, Number((robustRange(values, 0.5) * 2).toPrecision(2))) });
      this.apply();
    } finally {
      this.set({ running: false });
    }
  }

  private apply() {
    const v = this.values;
    if (!v) return;
    const { minWall, range } = this.s;
    let n = 0, below = 0, thinnest = Infinity;
    // thin walls get the hot end of the ramp; anything under the minimum wall is fully hot
    const hot = new Float32Array(v.length);
    for (let i = 0; i < v.length; i++) {
      const t = v[i];
      if (!Number.isFinite(t)) {
        hot[i] = NaN;
        continue;
      }
      n++;
      if (t < minWall) below++;
      if (t < thinnest) thinnest = t;
      hot[i] = t < minWall ? range : Math.max(0, range - t);
    }
    this.set({ below: n ? below / n : null, thinnest: n ? thinnest : null });
    this.app.sync?.view<MeshView>(this.meshId)?.updateMapColors(sequentialColors(hot, range));
    this.app.ui.patch({
      legend: {
        title: "Wall thickness (mm)",
        min: range,
        max: 0,
        stats: n ? [`Thinnest ${thinnest.toFixed(2)} mm`, `Under ${minWall} mm: ${percent(below / n)}`] : ["No wall found"],
      },
    });
  }

  private showThinnest() {
    const v = this.values, mesh = this.app.doc.get<MeshEntity>(this.meshId)?.mesh;
    if (!v || !mesh) return;
    let best = -1;
    for (let i = 0; i < v.length; i++) if (Number.isFinite(v[i]) && (best < 0 || v[i] < v[best])) best = i;
    if (best < 0) return;
    const at: Vec3 = [mesh.positions[3 * best], mesh.positions[3 * best + 1], mesh.positions[3 * best + 2]];
    this.marks.clear();
    this.marks.add(pointSprites(new Float32Array(at), "#ffffff", 10));
    this.marks.label(`Thinnest ${v[best].toFixed(2)} mm`, at);
  }

  onPointerDown(e: ToolPointerEvent): boolean {
    const mesh = this.app.doc.get<MeshEntity>(this.meshId)?.mesh;
    if (e.button !== 0 || !this.values || !mesh) return false;
    const hit = e.pick();
    if (!hit) return false;
    let best = -1, near = Infinity;
    const P = mesh.positions;
    for (let i = 0; i < P.length; i += 3) {
      const d = (P[i] - hit.point[0]) ** 2 + (P[i + 1] - hit.point[1]) ** 2 + (P[i + 2] - hit.point[2]) ** 2;
      if (d < near) [near, best] = [d, i / 3];
    }
    if (best < 0) return true;
    const t = this.values[best];
    this.marks.clear();
    this.marks.add(pointSprites(new Float32Array([P[3 * best], P[3 * best + 1], P[3 * best + 2]]), "#ffffff", 10));
    this.marks.label(Number.isFinite(t) ? `${t.toFixed(2)} mm` : "no wall found", [P[3 * best], P[3 * best + 1], P[3 * best + 2]]);
    return true;
  }

  renderPanel() {
    const s = this.s;
    return (
      <>
        <Section title="Wall thickness">
          <Field label="Minimum wall">
            <NumberInput value={s.minWall} unit="mm" min={0.01} step={0.1} onChange={(minWall) => { this.set({ minWall }); this.apply(); }} />
          </Field>
          <Field label="Scale up to">
            <NumberInput value={s.range} unit="mm" min={0.1} step={0.5} onChange={(range) => { this.set({ range }); this.apply(); }} />
          </Field>
          <button className="btn small" onClick={() => void this.run()} disabled={s.running}>
            Recompute
          </button>
        </Section>
        <Section title="Result">
          <Stats
            rows={[
              ["Thinnest wall", s.thinnest === null ? "–" : mm(s.thinnest, 3), s.thinnest !== null && s.thinnest < s.minWall ? "bad" : "good"],
              ["Under minimum", s.below === null ? "–" : percent(s.below), s.below ? "warn" : "good"],
            ]}
          />
          <button className="btn small" onClick={() => this.showThinnest()} disabled={s.thinnest === null}>
            Show thinnest point
          </button>
          <button
            className="btn small"
            disabled={s.thinnest === null}
            onClick={() =>
              void copyReport(this.app, reportText("Wall thickness", [["Minimum wall", `${s.minWall} mm`], ["Thinnest wall", `${s.thinnest?.toFixed(3)} mm`], ["Under minimum", s.below === null ? "–" : percent(s.below)]]))
            }
          >
            Copy report
          </button>
          <div className="note">Click on the part to read the thickness there. It is measured straight in, against the surface normal, so sharp edges can read thinner than they are.</div>
        </Section>
      </>
    );
  }

  deactivate() {
    this.marks.dispose();
    resetMeshColors(this.app, this.meshId);
    this.app.ui.patch({ legend: null });
  }
}

// ---------------------------------------------------------------------------
// Curvature map
// ---------------------------------------------------------------------------

class CurvatureTool extends Tool<{ kind: "mean" | "signedMean"; scale: number; max: number }> {
  id = "curvatureMap";
  label = "Curvature Map";
  hint = "Colours the scan by curvature — useful to see fillets, feature lines and where to split regions.";
  okLabel: string | null = null;
  private meshId: string;
  private values: Float32Array | null = null;

  constructor(app: App) {
    super(app, { kind: "mean", scale: 1, max: 0 });
    const m = app.activeMesh();
    if (!m) throw new Error("Import a mesh first");
    this.meshId = m.id;
  }

  activate() {
    void this.run();
  }

  private async run() {
    const mesh = this.app.doc.get<MeshEntity>(this.meshId)?.mesh;
    if (!mesh) return;
    const v = await this.app.busy("Computing curvature", () => compute.run<Float32Array>("curvature", { mesh, kind: this.s.kind }));
    if (!v) return;
    this.values = v;
    this.set({ max: robustRange(v, 0.95) });
    this.apply();
  }

  private apply() {
    const v = this.values;
    if (!v) return;
    const m = this.s.max * this.s.scale;
    const colors = this.s.kind === "mean" ? sequentialColors(v, m) : deviationColors(v, m, 0);
    this.app.sync?.view<MeshView>(this.meshId)?.updateMapColors(colors);
    this.app.ui.patch({
      legend: {
        title: this.s.kind === "mean" ? "Curvature |H| (1/mm)" : "Mean curvature (1/mm)",
        min: this.s.kind === "mean" ? 0 : -m,
        max: m,
        stats: [`Radius at max ≈ ${(1 / Math.max(m, 1e-9)).toFixed(2)} mm`],
      },
    });
  }

  renderPanel() {
    const s = this.s;
    return (
      <Section title="Curvature">
        <Field label="Type">
          <Segmented value={s.kind} options={[{ value: "mean", label: "Magnitude" }, { value: "signedMean", label: "Signed" }]} onChange={(kind) => { this.set({ kind }); void this.run(); }} />
        </Field>
        <Field label="Contrast">
          <Slider value={s.scale} min={0.1} max={3} step={0.05} onChange={(scale) => { this.set({ scale }); this.apply(); }} format={(v) => `${v.toFixed(2)}×`} />
        </Field>
      </Section>
    );
  }

  deactivate() {
    resetMeshColors(this.app, this.meshId);
    this.app.ui.patch({ legend: null });
  }
}

// ---------------------------------------------------------------------------
// Measure
// ---------------------------------------------------------------------------

interface Measurement {
  label: string;
  value: string;
}

class MeasureTool extends Tool<{ mode: "points" | "refs"; picks: Vec3[]; a: string; b: string; results: Measurement[] }> {
  id = "measure";
  label = "Measure";
  hint = "Point mode: click two points on the model. Reference mode: choose two planes/axes/points to get distances and angles.";
  okLabel: string | null = null;
  private overlay = new Overlay(this.app);
  private mat = lineMaterial({ color: "#ffd23f", width: 2, depthTest: false });

  constructor(app: App) {
    super(app, { mode: "points", picks: [], a: "", b: "", results: [] });
  }

  onPointerDown(e: ToolPointerEvent): boolean {
    if (this.s.mode !== "points" || e.button !== 0) return false;
    const hit = e.pick();
    if (!hit) return true;
    const picks = this.s.picks.length >= 2 ? [hit.point] : [...this.s.picks, hit.point];
    this.set({ picks });
    this.draw();
    return true;
  }

  private draw() {
    this.overlay.clear();
    const p = this.s.picks;
    if (p.length) this.overlay.add(pointSprites(p.flat(), "#ffd23f", 9, { depthTest: false })).renderOrder = 40;
    if (p.length === 2) {
      this.overlay.add(fatSegments([...p[0], ...p[1]], this.mat)).renderOrder = 39;
      const d = Math.hypot(p[1][0] - p[0][0], p[1][1] - p[0][1], p[1][2] - p[0][2]);
      const mid: Vec3 = [(p[0][0] + p[1][0]) / 2, (p[0][1] + p[1][1]) / 2, (p[0][2] + p[1][2]) / 2];
      this.overlay.label(`${d.toFixed(3)} mm`, mid);
      this.set({
        results: [
          { label: "Distance", value: mm(d) },
          { label: "ΔX", value: mm(p[1][0] - p[0][0]) },
          { label: "ΔY", value: mm(p[1][1] - p[0][1]) },
          { label: "ΔZ", value: mm(p[1][2] - p[0][2]) },
        ],
      });
    }
  }

  private refGeom(id: string): { plane?: PlaneDef; line?: LineDef; point?: Vec3 } | null {
    const e = this.app.doc.get(id);
    if (!e) return null;
    if (e.kind === "primitive") {
      const d = (e as PrimitiveEntity).def;
      if (d.kind === "plane") return { plane: d };
      if (d.kind === "cylinder" || d.kind === "cone") return { line: axisOf(d) };
      if (d.kind === "sphere") return { point: d.center };
    }
    if (e.kind === "refline") return { line: (e as RefLineEntity).def };
    if (e.kind === "refpoint") return { point: e.def.position };
    return null;
  }

  /** Fitted feature for the GD&T checks: plane or axis, its extent and its fit residual. */
  private gdtFeature(id: string): GdtFeature | null {
    const e = this.app.doc.get(id);
    if (!e) return null;
    if (e.kind === "primitive") {
      const d = (e as PrimitiveEntity).def, maxAbs = (e as PrimitiveEntity).stats?.maxAbs;
      if (d.kind === "plane") return { plane: d, maxAbs };
      if (d.kind === "cylinder") return { line: axisOf(d), extent: { hMin: d.hMin, hMax: d.hMax }, maxAbs };
      if (d.kind === "cone") return { line: axisOf(d), maxAbs };
    }
    if (e.kind === "refline") return { line: (e as RefLineEntity).def };
    return null;
  }

  private measureRefs() {
    const A = this.refGeom(this.s.a), B = this.refGeom(this.s.b);
    const out: Measurement[] = [];
    const ga = this.gdtFeature(this.s.a), gb = this.gdtFeature(this.s.b);
    const gd = ga && gb ? gdtChecks(ga, gb) : ga ? gdtChecks(ga, {}) : [];
    if (A && B) {
      const deg = (r: number) => `${((r * 180) / Math.PI).toFixed(3)}°`;
      if (A.plane && B.plane) {
        const ang = angleBetweenPlanes(A.plane, B.plane);
        out.push({ label: "Angle", value: deg(ang) });
        if (Math.abs(Math.sin(ang)) < 1e-3) out.push({ label: "Distance", value: mm(Math.abs(distancePointPlane(B.plane.origin, A.plane))) });
      } else if (A.line && B.line) {
        out.push({ label: "Angle", value: deg(angleBetweenLines(A.line, B.line)) });
        out.push({ label: "Distance (B origin → A)", value: mm(distancePointLine(B.line.origin, A.line)) });
      } else if ((A.plane && B.line) || (A.line && B.plane)) {
        const pl = (A.plane ?? B.plane)!, ln = (A.line ?? B.line)!;
        const c = Math.abs(ln.direction[0] * pl.normal[0] + ln.direction[1] * pl.normal[1] + ln.direction[2] * pl.normal[2]);
        out.push({ label: "Angle to plane", value: deg(Math.asin(Math.min(1, c))) });
        out.push({ label: "Distance (axis origin)", value: mm(Math.abs(distancePointPlane(ln.origin, pl))) });
      } else {
        const pt = (A.point ?? B.point)!;
        const other = A.point ? B : A;
        if (other.point) out.push({ label: "Distance", value: mm(Math.hypot(pt[0] - other.point[0], pt[1] - other.point[1], pt[2] - other.point[2])) });
        if (other.plane) out.push({ label: "Distance to plane", value: mm(Math.abs(distancePointPlane(pt, other.plane))) });
        if (other.line) out.push({ label: "Distance to axis", value: mm(distancePointLine(pt, other.line)) });
      }
    }
    for (const g of gd) out.push({ label: g.label, value: `${g.value.toFixed(3)} ${g.unit}${g.note ? ` (${g.note})` : ""}` });
    this.set({ results: out });
  }

  renderPanel() {
    const s = this.s;
    const refs = this.app.doc.all().filter((e) => e.kind === "primitive" || e.kind === "refline" || e.kind === "refpoint").map((e) => ({ value: e.id, label: e.name }));
    return (
      <>
        <Section title="Mode">
          <Segmented value={s.mode} options={[{ value: "points", label: "Two points" }, { value: "refs", label: "References" }]} onChange={(mode) => { this.set({ mode, results: [], picks: [] }); this.draw(); }} />
          <div style={{ height: 8 }} />
          {s.mode === "refs" && (
            <>
              <Field label="A">
                <Select value={s.a} options={refs} placeholder="Choose…" onChange={(a) => { this.set({ a }); this.measureRefs(); }} />
              </Field>
              <Field label="B">
                <Select value={s.b} options={refs} placeholder="Choose…" onChange={(b) => { this.set({ b }); this.measureRefs(); }} />
              </Field>
            </>
          )}
          {s.mode === "points" && <div className="note">Click two points ({s.picks.length}/2).</div>}
        </Section>
        <Section title="Result">
          {s.results.length ? <Stats rows={s.results.map((r) => [r.label, r.value])} /> : <div className="note">—</div>}
          {s.results.length > 0 && (
            <button className="btn small" onClick={() => void copyReport(this.app, reportText("Measurement", s.results.map((r) => [r.label, String(r.value)])))}>
              Copy report
            </button>
          )}
        </Section>
      </>
    );
  }

  deactivate() {
    this.overlay.dispose();
    this.mat.dispose();
  }
}

// ---------------------------------------------------------------------------
// Diameter inspection
// ---------------------------------------------------------------------------

class InspectTool extends Tool<{ running: boolean; res: InspectResult | null; nominal: Record<number, number | null>; tol: number; picked: number | null }> {
  id = "inspect";
  label = "Inspect Diameters";
  hint = "Measures every diameter zone of a turned or screw part from the scan. Type the drawing size to get OK / NOT OK, click on the part to pick a zone, then make the PDF.";
  okLabel: string | null = null;
  private meshId: string;

  constructor(app: App) {
    super(app, { running: false, res: null, nominal: {}, tol: 0.1, picked: null });
    const m = app.activeMesh();
    if (!m) throw new Error("Import a mesh first");
    this.meshId = m.id;
  }

  activate() {
    void this.run();
  }

  async run() {
    const ent = this.app.doc.get<MeshEntity>(this.meshId);
    if (!ent) return;
    this.set({ running: true });
    try {
      const res = await this.app.busy("Measuring diameters", async () => inspectDiameters(ent.mesh));
      if (!res) return;
      if (!res.zones.length) this.app.toast("info", "No round (turned) zones found on this part.");
      this.set({ res, nominal: {}, picked: null });
    } finally {
      this.set({ running: false });
    }
  }

  private lines(): InspectLine[] {
    const res = this.s.res;
    if (!res) return [];
    return res.zones.map((zone) => ({ zone, nominal: this.s.nominal[zone.id] ?? null, tol: this.s.tol }));
  }

  onPointerDown(e: ToolPointerEvent): boolean {
    const res = this.s.res;
    if (e.button !== 0 || !res) return false;
    const hit = e.pick();
    if (!hit) return false;
    const f = res.frame;
    const z = (hit.point[0] - f.O[0]) * f.axis[0] + (hit.point[1] - f.O[1]) * f.axis[1] + (hit.point[2] - f.O[2]) * f.axis[2] - res.zMin;
    const along = res.zones.filter((q) => z >= q.z0 && z <= q.z1);
    if (!along.length) return true;
    // the radius of the clicked point decides between tops and root
    const d = (hit.point[0] - f.O[0]) ** 2 + (hit.point[1] - f.O[1]) ** 2 + (hit.point[2] - f.O[2]) ** 2 - ((hit.point[0] - f.O[0]) * f.axis[0] + (hit.point[1] - f.O[1]) * f.axis[1] + (hit.point[2] - f.O[2]) * f.axis[2]) ** 2;
    const rad = Math.sqrt(Math.max(0, d));
    const best = along.reduce((a, b) => (Math.abs(a.diameter / 2 - rad) <= Math.abs(b.diameter / 2 - rad) ? a : b));
    this.set({ picked: best.id });
    return true;
  }

  private async pdf() {
    const ent = this.app.doc.get<MeshEntity>(this.meshId);
    // the name of the scan file as it was opened (with its extension)
    const file = ent?.source ?? ent?.name ?? "Scan";
    const bytes = await this.app.busy("Making the report", () => inspectionPdf(this.s.res!, this.lines(), file));
    const safe = file.replace(/\.[^.]+$/, "").replace(/[^\p{L}\p{N} ._-]/gu, "");
    if (bytes) await saveFile(bytes, `Inspection report ${safe || "scan"}.pdf`, "application/pdf");
  }

  renderPanel() {
    const s = this.s;
    const res = s.res;
    return (
      <>
        <Section title="Inspection">
          <Field label="Tolerance +-">
            <NumberInput value={s.tol} unit="mm" min={0.001} step={0.01} onChange={(tol) => this.set({ tol })} />
          </Field>
          <button className="btn small" onClick={() => void this.run()} disabled={s.running}>
            Measure again
          </button>
          <button className="btn small" onClick={() => void this.pdf()} disabled={!res}>
            PDF report
          </button>
        </Section>
        {res && (
          <Section title={`Zones (length ${res.length.toFixed(2)} mm)`}>
            {this.lines().map((l) => {
              const z = l.zone, v = verdict(l);
              return (
                <div key={z.id} style={{ marginBottom: 8, outline: s.picked === z.id ? "1px solid #ffd23f" : "none", padding: 2 }}>
                  <div>
                    <b>{z.id}.</b> {zoneName(z)}: <b>{z.diameter.toFixed(3)} mm</b> {v === "ok" ? "OK" : v === "bad" ? "NOT OK" : ""}
                  </div>
                  <div className="note">
                    {z.z0.toFixed(1)} to {z.z1.toFixed(1)} mm, spread {z.sigma.toFixed(3)}, roundness {z.roundness === null ? "-" : z.roundness.toFixed(3)}
                    {z.straightness !== null ? `, straightness ${z.straightness.toFixed(3)}` : ""}
                  </div>
                  <Field label="Drawing size">
                    <NumberInput value={l.nominal ?? 0} unit="mm" min={0} step={0.1} onChange={(n) => this.set({ nominal: { ...s.nominal, [z.id]: n > 0 ? n : null } })} />
                  </Field>
                </div>
              );
            })}
            <div className="note">Figures are as good as the scan itself: scanner accuracy is not included.</div>
          </Section>
        )}
      </>
    );
  }
}

export function startAnalysisTool(app: App, id: string): void {
  const map: Record<string, ToolClass> = {
    deviation: DeviationTool,
    curvatureMap: CurvatureTool,
    wallThickness: WallThicknessTool,
    measure: MeasureTool,
    inspect: InspectTool,
  };
  const T = map[id];
  if (T) app.startTool(new T(app));
}

