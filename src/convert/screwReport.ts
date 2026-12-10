/** A short dimension report of a screw read from its radial sections: for a drawing or a check. */
import type { RadialLoft } from "../cad/radialLoft";

export interface ScrewReport {
  text: string;
  starts: number;
  zones: { z0: number; z1: number; diameter: number; flighted: boolean }[];
}

const pct = (a: number[], p: number) => [...a].sort((x, y) => x - y)[Math.floor(p * (a.length - 1))];
const median = (a: number[]) => [...a].sort((x, y) => x - y)[Math.floor((a.length - 1) / 2)];

export function screwReport(rl: RadialLoft, leftHand: boolean, lead: number): ScrewReport {
  const secs = rl.sections;
  const z0 = secs[0].z;
  const hi = secs.map((s) => Math.max(...s.r)), lo = secs.map((s) => Math.min(...s.r));
  // number of flights: the arcs of the outline above its middle level, as most sections with a flight show them
  const counts: number[] = [];
  secs.forEach((sec, i) => {
    if (hi[i] - lo[i] < 8) return;
    const mid = (hi[i] + lo[i]) / 2, r = sec.r;
    let arcs = 0;
    for (let j = 0; j < r.length; j++) if (r[j] > mid && r[(j + r.length - 1) % r.length] <= mid) arcs++;
    counts.push(arcs);
  });
  const starts = counts.length ? Math.max(1, median(counts)) : 1;
  // zones of one outer diameter
  const zones: ScrewReport["zones"] = [];
  secs.forEach((s, i) => {
    const d = 2 * hi[i], flighted = hi[i] - lo[i] > 3;
    const last = zones[zones.length - 1];
    if (last && Math.abs(last.diameter - d) < 0.3 && last.flighted === flighted) last.z1 = s.z - z0;
    else zones.push({ z0: s.z - z0, z1: s.z - z0, diameter: d, flighted });
  });
  // transitions shorter than 3 mm are the edge of a zone, not a zone
  const kept = zones.filter((z) => z.z1 - z.z0 >= 3);
  for (let i = 0; i < kept.length; i++) {
    if (i > 0) kept[i].z0 = kept[i - 1].z1;
  }
  // lead along the flight, from the turn of the angles between neighbouring sections
  const leads: number[] = [];
  for (let i = 1; i < secs.length; i++) {
    const dz = secs[i].z - secs[i - 1].z;
    const turn = Math.abs((secs[i].phase ?? 0) - (secs[i - 1].phase ?? 0));
    if (dz > 1 && turn > 0.02 && hi[i] - lo[i] > 3 && hi[i - 1] - lo[i - 1] > 3) leads.push((2 * Math.PI * dz) / turn);
  }
  const f = (v: number, n = 1) => v.toFixed(n);
  const maxD = Math.max(...kept.map((z) => z.diameter));
  const label = (z: (typeof kept)[number], i: number) => {
    const core = f(2 * median(secs.filter((s) => s.z - z0 >= z.z0 && s.z - z0 <= z.z1).map((s) => Math.min(...s.r))));
    if (z.flighted && z.diameter >= 0.85 * maxD) return `flight Ø${f(z.diameter)}, core Ø${core}`;
    if (z.flighted) return `shaft Ø${f(z.diameter)} with flats or grooves (down to Ø${core})`;
    const flightNear = (kept[i - 1]?.flighted && kept[i - 1].diameter >= 0.85 * maxD) || (kept[i + 1]?.flighted && kept[i + 1].diameter >= 0.85 * maxD);
    return flightNear && z.diameter < 0.85 * maxD ? `gap in the flight, core Ø${f(z.diameter)}` : `shaft Ø${f(z.diameter)}`;
  };
  const lines = [
    `Length ${f(secs[secs.length - 1].z - z0)} mm, ${leftHand ? "left" : "right"} hand, ${starts} start${starts > 1 ? "s" : ""}.`,
    leads.length ? `Lead ${f(median(leads))} mm (pitch ${f(median(leads) / starts)} mm between flights); lead ${f(pct(leads, 0.1))} to ${f(pct(leads, 0.9))} along the screw.` : `Lead ${f(lead)} mm.`,
    ...kept.map((z, i) => `${f(z.z0, 0)} to ${f(z.z1, 0)} mm: ${label(z, i)}`),
  ];
  return { text: lines.join("\n"), starts, zones: kept };
}
