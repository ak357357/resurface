/** Design-intent rounding: snap scanned sizes (24.97) to nominal values (25). */
import { addConstraint, isDimension, type Sketch } from "./model";

/** Nearest multiple of `step`, without floating point tails; never rounds a size down to zero. */
export function roundTo(value: number, step: number): number {
  const r = Math.max(1, Math.round(value / step)) * step;
  return Math.round(r * 1e6) / 1e6;
}

/**
 * Round every driving dimension to `step` mm (angles to 0.5°). Circles and arcs without a
 * radius/diameter dimension get one first. Mutates the sketch; the caller re-solves it.
 */
export function roundDimensions(s: Sketch, step: number): { changed: number; maxShift: number } {
  for (const e of s.entities) {
    if (e.type !== "circle" && e.type !== "arc") continue;
    const sized = s.constraints.some((c) => (c.type === "radius" || c.type === "diameter" || c.type === "equal") && c.refs.includes(e.id));
    if (!sized) addConstraint(s, { type: e.type === "circle" ? "diameter" : "radius", refs: [e.id] });
  }
  let changed = 0, maxShift = 0;
  for (const c of s.constraints) {
    if (!isDimension(c) || !c.driving || c.value <= 0) continue;
    const angle = c.type === "angle";
    const next = angle ? roundTo(c.value, Math.PI / 360) : roundTo(c.value, step);
    const shift = Math.abs(next - c.value);
    if (shift < 1e-6) continue;
    changed++;
    if (!angle) maxShift = Math.max(maxShift, shift);
    c.value = next;
  }
  return { changed, maxShift };
}
