/** List of detected holes with sizes and positions, savable as CSV (opens in Excel). */
import type { App } from "../app/App";
import type { BoltCircle, Hole } from "../convert/holes";
import { holeNote, metricMatch } from "../convert/holes";
import { Section } from "../ui/widgets";
import { Tool } from "./Tool";
import { saveFile } from "./files";

export function holeCsv(holes: Hole[], circles: BoltCircle[]): string {
  const f = (v: number) => v.toFixed(2);
  const rows: (string | number)[][] = [["No", "Diameter mm", "Depth mm", "Thread match", "X mm", "Y mm", "Z mm", "Note"]];
  holes.forEach((h, i) => rows.push([i + 1, f(h.diameter), f(h.depth), metricMatch(h.diameter) ?? "", ...h.center.map(f), holeNote(h)]));
  if (circles.length) rows.push([], ["Bolt circle", "PCD mm", "Holes", "Hole diameter mm", "Equally spaced", "Centre X", "Centre Y", "Centre Z"]);
  circles.forEach((c, i) => rows.push([i + 1, f(c.diameter), c.count, f(c.holeDiameter), c.equallySpaced ? "yes" : "no", ...c.center.map(f)]));
  // the byte order mark makes Excel read Ø and × correctly
  return "\uFEFF" + rows.map((r) => r.join(",")).join("\r\n") + "\r\n";
}

class HoleTable extends Tool {
  id = "detectHoles";
  label = "Holes found";
  hint = "Sizes and positions are measured from the scan. Align the scan first for meaningful X / Y / Z.";
  okLabel = "Close";

  constructor(app: App, private holes: Hole[], private circles: BoltCircle[]) {
    super(app, {});
  }

  private async save() {
    if (await saveFile(holeCsv(this.holes, this.circles), "holes.csv", "text/csv")) this.app.toast("success", "Hole table saved");
  }

  renderPanel() {
    return (
      <>
        <Section title={`${this.holes.length} holes`}>
          <table className="holes">
            <thead>
              <tr>
                <th>#</th>
                <th>Ø</th>
                <th>Depth</th>
                <th>X</th>
                <th>Y</th>
                <th>Z</th>
                <th>Note</th>
              </tr>
            </thead>
            <tbody>
              {this.holes.map((h, i) => (
                <tr key={i}>
                  <td>{i + 1}</td>
                  <td>{h.diameter.toFixed(2)}</td>
                  <td>{h.depth.toFixed(1)}</td>
                  {h.center.map((v, k) => (
                    <td key={k}>{v.toFixed(1)}</td>
                  ))}
                  <td>{holeNote(h)}</td>
                </tr>
              ))}
            </tbody>
          </table>
          {this.circles.map((c, i) => (
            <div className="note" key={i}>
              {c.count} holes Ø{c.holeDiameter.toFixed(2)} on PCD {c.diameter.toFixed(2)}
              {c.equallySpaced ? ", equally spaced" : ""}
            </div>
          ))}
          <button className="btn small" onClick={() => void this.save()}>
            Save CSV (Excel)
          </button>
        </Section>
      </>
    );
  }
}

export function showHoleTable(app: App, holes: Hole[], circles: BoltCircle[]): void {
  app.startTool(new HoleTable(app, holes, circles));
}
