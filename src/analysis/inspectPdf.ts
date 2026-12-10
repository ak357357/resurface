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

  // drawing: outer silhouette with a balloon at each zone
  const dx = M + 4, dw = W - 2 * M - 8, dy = 58, dh = 28;
  const rmax = Math.max(...r.silhouette.map((p) => p.r), 1);
  const sx = dw / r.length, sy = Math.min(sx * 1.0, (dh / 2) / rmax * 1.0);
  const X = (z: number) => dx + z * sx;
  doc.setDrawColor(60).setLineWidth(0.25);
  doc.setLineDashPattern([2, 1], 0).line(dx - 2, dy, dx + dw + 2, dy).setLineDashPattern([], 0);
  for (let i = 1; i < r.silhouette.length; i++) {
    const a = r.silhouette[i - 1], b = r.silhouette[i];
    doc.line(X(a.z), dy - a.r * sy, X(b.z), dy - b.r * sy);
    doc.line(X(a.z), dy + a.r * sy, X(b.z), dy + b.r * sy);
  }
  doc.setFontSize(7);
  lines.forEach((l, i) => {
    const z = l.zone;
    const x = X((z.z0 + z.z1) / 2);
    const y = 36 + (i % 3) * 5.5;
    doc.setDrawColor(150).setLineWidth(0.15).line(x, y + 2.2, x, dy - (z.kind === "root" || !z.flighted ? z.diameter / 2 : z.diameter / 2) * sy);
    doc.setDrawColor(30).setLineWidth(0.25).circle(x, y, 2.2);
    doc.text(String(z.id), x, y + 0.9, { align: "center" });
  });

  // table
  const cols = [M, M + 8, M + 62, M + 80, M + 97, M + 112, M + 130, M + 150, M + 170];
  const head = ["#", "Feature", "Nominal", "Measured", "Dev.", "Roundness", "Straight.", "From-to mm", "Result"];
  let y = dy + dh + 10;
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
