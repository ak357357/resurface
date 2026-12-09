/**
 * Geometric tolerances (GD&T) between two fitted features. All values come from the fitted
 * planes and axes, not from the raw points, so form errors are estimates.
 */
import type { LineDef, PlaneDef } from "../core/types";
import { distancePointLine } from "./reference";

export interface GdtFeature {
  plane?: PlaneDef;
  /** axis of a cylinder / cone / line */
  line?: LineDef;
  /** extent of the fit along the axis from line.origin, mm */
  extent?: { hMin: number; hMax: number };
  /** largest fit residual, mm (from the fit statistics) */
  maxAbs?: number;
}

export interface GdtResult {
  label: string;
  /** the tolerance-zone size, mm (or degrees when unit is "°") */
  value: number;
  unit: "mm" | "°";
  note?: string;
}

const REF_LENGTH = 100;
const dot = (a: readonly number[], b: readonly number[]) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const deg = (r: number) => (r * 180) / Math.PI;

/** angle (rad) between two directions, ignoring their sense: 0..90° */
function angleBetweenDirs(a: readonly number[], b: readonly number[]): number {
  return Math.acos(Math.min(1, Math.abs(dot(a, b)) / (Math.hypot(a[0], a[1], a[2]) * Math.hypot(b[0], b[1], b[2]))));
}

/** The direction that defines a feature for orientation: plane normal or axis. */
const dirOf = (f: GdtFeature) => f.plane?.normal ?? f.line?.direction;

/** Largest distance from the axis of `of` to the ends of the fitted extent of `f` */
function axisOffset(f: GdtFeature, of: GdtFeature): number {
  const ln = f.line!, ax = of.line!;
  const { hMin, hMax } = f.extent ?? { hMin: 0, hMax: 0 };
  let worst = 0;
  for (const h of hMin === hMax ? [0] : [hMin, hMax]) {
    const p: [number, number, number] = [ln.origin[0] + ln.direction[0] * h, ln.origin[1] + ln.direction[1] * h, ln.origin[2] + ln.direction[2] * h];
    worst = Math.max(worst, distancePointLine(p, ax));
  }
  return worst;
}

export function gdtChecks(a: GdtFeature, b: GdtFeature): GdtResult[] {
  const out: GdtResult[] = [];
  for (const [f, name] of [[a, "A"], [b, "B"]] as const) {
    if (f.maxAbs !== undefined && (f.plane || f.line)) {
      out.push({
        label: f.plane ? `Flatness ${name}` : `Cylindricity ${name}`,
        value: 2 * f.maxAbs,
        unit: "mm",
        note: "upper bound from the fit residuals (2 × largest)",
      });
    }
  }
  const da = dirOf(a), db = dirOf(b);
  if (!da || !db) return out;
  const ang = angleBetweenDirs(da, db);
  // plane–plane and axis–axis: 0° = parallel, 90° = perpendicular. Plane–axis: the axis lies
  // parallel to the plane at 90° between axis and normal, and stands perpendicular at 0°.
  const mixed = !!a.plane !== !!b.plane;
  const fromParallel = mixed ? Math.PI / 2 - ang : ang;
  const fromPerp = Math.abs(Math.PI / 2 - fromParallel);
  const isParallel = fromParallel <= fromPerp;
  const dev = Math.min(fromParallel, fromPerp);
  out.push({
    label: isParallel ? "Parallelism" : "Perpendicularity",
    value: REF_LENGTH * Math.tan(dev),
    unit: "mm",
    note: `${deg(dev).toFixed(3)}° off, zone per ${REF_LENGTH} mm`,
  });
  if (a.line && b.line && isParallel && deg(dev) < 5) {
    out.push({
      label: "Coaxiality",
      value: 2 * Math.max(axisOffset(b, a), axisOffset(a, b)),
      unit: "mm",
      note: "Ø zone, measured at the ends of the fitted lengths",
    });
  }
  return out;
}
