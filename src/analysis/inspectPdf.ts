import type { InspectResult, InspectZone } from "./inspect";

export interface InspectLine {
  zone: InspectZone;
  nominal: number | null;
  tol: number;
}

export function verdict(l: InspectLine): "ok" | "bad" | "-" {
  if (l.nominal === null) return "-";
  return Math.abs(l.zone.diameter - l.nominal) <= l.tol ? "ok" : "bad";
}

export function zoneName(z: InspectZone): string {
  if (z.flighted) return z.kind === "od" ? "Flight outer diameter" : "Core (root) diameter";
  return "Diameter";
}

/** Inspection report as a PDF. jsPDF is only loaded when a report is made. */
export async function inspectionPdf(r: InspectResult, lines: InspectLine[], title: string): Promise<Uint8Array> {
  const { jsPDF } = await import("jspdf");
  const doc = new jsPDF({ unit: "mm", format: "a4" });
  const W = 210, M = 12;
  doc.setFont("helvetica", "bold").setFontSize(15).text("Inspection report - diameters", M, 16);
  doc.setFont("helvetica", "normal").setFontSize(9);
  doc.text(`Part: ${title}`, M, 22);
  doc.text(`Date: ${new Date().toISOString().slice(0, 10)}     Length: ${r.length.toFixed(2)} mm     Axis found by fitting the scan`, M, 27);

  // drawing: the side view of the scan, in rows so that it can be drawn big; a balloon at each zone
  const rowLen = 330, rows = Math.max(1, Math.ceil(r.length / rowLen));
  const dx = M + 4, dw = W - 2 * M - 8;
  const sc = dw / Math.min(rowLen, r.length);
  const rmax = Math.max(...r.outline.map((p) => Math.max(Math.abs(p.top), Math.abs(p.bot))), 1);
  const rowH = Math.max(2 * rmax * sc + 14, 24);
  let dy0 = 36;
  doc.setFontSize(7);
  for (let k = 0; k < rows; k++) {
    const a0 = k * rowLen, a1 = Math.min(r.length, a0 + rowLen), cy = dy0 + 7 + rmax * sc;
    const X = (z: number) => dx + (z - a0) * sc;
    doc.setDrawColor(150).setLineWidth(0.1).setLineDashPattern([2, 1], 0).line(dx - 2, cy, X(a1) + 2, cy).setLineDashPattern([], 0);
    doc.setDrawColor(40).setLineWidth(0.2);
    const seg = r.outline.filter((p) => p.z >= a0 - 1 && p.z <= a1 + 1);
    for (let i = 1; i < seg.length; i++) {
      const p = seg[i - 1], q = seg[i];
      if (q.z - p.z > 3) continue;
      doc.line(X(p.z), cy - p.top * sc, X(q.z), cy - q.top * sc);
      doc.line(X(p.z), cy - p.bot * sc, X(q.z), cy - q.bot * sc);
    }
    if (seg.length) {
      const f = seg[0], l = seg[seg.length - 1];
      doc.line(X(f.z), cy - f.top * sc, X(f.z), cy - f.bot * sc);
      doc.line(X(l.z), cy - l.top * sc, X(l.z), cy - l.bot * sc);
    }
    doc.setTextColor(120).text(`${a0.toFixed(0)} - ${a1.toFixed(0)} mm`, dx - 2, dy0 + 2).setTextColor(0);
    lines.forEach((l, i) => {
      const z = l.zone, zm = (Math.max(z.z0, a0) + Math.min(z.z1, a1)) / 2;
      if (z.z1 < a0 || z.z0 > a1) return;
      const x = X(zm), y = dy0 + 3 + (i % 3) * 5;
      doc.setDrawColor(150).setLineWidth(0.12).line(x, y + 2.2, x, cy - (z.diameter / 2) * sc);
      doc.setDrawColor(30).setLineWidth(0.25).setFillColor(255, 255, 255).circle(x, y, 2.2, "FD");
      doc.text(String(z.id), x, y + 0.9, { align: "center" });
    });
    dy0 += rowH;
  }
  const dy = dy0 - rowH, dh = rowH;

  // table
  const cols = [M, M + 8, M + 62, M + 80, M + 97, M + 112, M + 130, M + 150, M + 170];
  const head = ["#", "Feature", "Nominal", "Measured", "Dev.", "Roundness", "Straight.", "From-to mm", "Result"];
  let y = dy0 + 4;
  doc.setFontSize(8).setFont("helvetica", "bold").setFillColor(230, 230, 230);
  doc.rect(M, y - 4, W - 2 * M, 6, "F");
  head.forEach((h, i) => doc.text(h, cols[i], y));
  doc.setFont("helvetica", "normal");
  y += 6;
  for (const l of lines) {
    const z = l.zone, v = verdict(l);
    if (y > 270) {
      doc.addPage();
      y = 20;
    }
    const row = [
      String(z.id),
      zoneName(z),
      l.nominal === null ? "-" : `${l.nominal.toFixed(2)} +-${l.tol.toFixed(2)}`,
      `${z.diameter.toFixed(3)}`,
      l.nominal === null ? "-" : (z.diameter - l.nominal >= 0 ? "+" : "") + (z.diameter - l.nominal).toFixed(3),
      z.roundness === null ? "-" : z.flighted ? `${z.roundness.toFixed(2)}*` : z.roundness.toFixed(3),
      z.straightness === null ? "-" : z.straightness.toFixed(3),
      `${z.z0.toFixed(1)} - ${z.z1.toFixed(1)}`,
      v === "ok" ? "OK" : v === "bad" ? "NOT OK" : "-",
    ];
    if (v === "bad") doc.setTextColor(190, 20, 20);
    row.forEach((t, i) => doc.text(t, cols[i], y));
    doc.setTextColor(0);
    doc.setDrawColor(210).setLineWidth(0.1).line(M, y + 1.6, W - M, y + 1.6);
    y += 5.6;
  }
  y += 4;
  if (y > 250) {
    doc.addPage();
    y = 20;
  }
  doc.setFontSize(8).setFont("helvetica", "bold").text("How these were measured", M, y);
  doc.setFont("helvetica", "normal");
  const notes = [
    "Cross-sections of the scan are cut every 0.5 to 2 mm along the fitted axis; a circle is fitted to each section (least squares).",
    "Diameter = median of the circle fits over the zone; the first and last millimetre of a zone are left out.",
    "* On a flighted part the tops of the flight are fitted, roundness there is the spread of the top land, not out-of-roundness.",
    "Straightness = axis wander of the circle centres over a plain zone. Roundness = largest minus smallest radius of a section.",
    "The figures are as good as the scan: scanner accuracy (typically 0.02 - 0.05 mm) and scale error are not included.",
    ...r.notes,
  ];
  y += 5;
  for (const n of notes) {
    const t = doc.splitTextToSize("- " + n, W - 2 * M) as string[];
    doc.text(t, M, y);
    y += 4 * t.length;
  }
  return new Uint8Array(doc.output("arraybuffer"));
}
