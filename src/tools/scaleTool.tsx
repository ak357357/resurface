/** Fix the size of a scan exported in the wrong unit. STL files carry no unit. */
import type { App } from "../app/App";
import type { MeshEntity } from "../core/entities";
import { Field, NumberInput, Section, Select, Stats } from "../ui/widgets";
import { toShared } from "../app/shared";
import { Tool } from "./Tool";

const FACTORS: Record<string, number> = { mm: 1, inch: 25.4, cm: 10, m: 1000 };

export function meshSize(mesh: MeshEntity["mesh"]): [number, number, number] {
  const P = mesh.positions;
  const lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i < P.length; i++) {
    lo[i % 3] = Math.min(lo[i % 3], P[i]);
    hi[i % 3] = Math.max(hi[i % 3], P[i]);
  }
  return [hi[0] - lo[0], hi[1] - lo[1], hi[2] - lo[2]];
}

export const sizeText = (s: number[], factor = 1) => s.map((v) => (v * factor).toFixed(1)).join(" × ") + " mm";

class ScaleTool extends Tool<{ unit: string; factor: number }> {
  id = "units";
  label = "Units / Scale";
  hint = "If the part size is wrong, choose the unit the scan was saved in.";
  private meshId: string;
  private size: [number, number, number];

  constructor(app: App) {
    super(app, { unit: "mm", factor: 1 });
    const m = app.activeMesh();
    if (!m) throw new Error("Import a scan first");
    this.meshId = m.id;
    this.size = meshSize(m.mesh);
  }

  renderPanel() {
    const s = this.s;
    return (
      <Section title="Scan size">
        <Field label="File unit">
          <Select
            value={s.unit}
            options={[...Object.keys(FACTORS), "custom"].map((value) => ({ value, label: value }))}
            onChange={(unit) => this.set({ unit, factor: FACTORS[unit] ?? s.factor })}
          />
        </Field>
        <Field label="Multiply by">
          <NumberInput value={s.factor} min={0.000001} onChange={(factor) => this.set({ factor, unit: "custom" })} />
        </Field>
        <Stats
          rows={[
            ["Now", sizeText(this.size)],
            ["After", sizeText(this.size, s.factor)],
          ]}
        />
      </Section>
    );
  }

  async commit() {
    const f = this.s.factor;
    const e = this.app.doc.get<MeshEntity>(this.meshId);
    if (!e || f === 1 || !(f > 0)) return;
    const positions = new Float32Array(e.mesh.positions.length);
    for (let i = 0; i < positions.length; i++) positions[i] = e.mesh.positions[i] * f;
    this.app.replaceMesh(this.meshId, { ...e.mesh, positions: toShared(positions) }, "Scale scan");
    this.app.viewer?.fitAll("iso");
  }
}

export function startScaleTool(app: App): void {
  app.startTool(new ScaleTool(app));
}
