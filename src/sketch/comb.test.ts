import { describe, expect, it } from "vitest";
import { curvatureComb } from "./comb";
import type { Vec3 } from "../core/types";

const spikes = (flat: number[]) => {
  const out: { len: number; dir: Vec3 }[] = [];
  for (let i = 0; i < flat.length; i += 6) {
    const d: Vec3 = [flat[i + 3] - flat[i], flat[i + 4] - flat[i + 1], flat[i + 5] - flat[i + 2]];
    out.push({ len: Math.hypot(...d), dir: d });
  }
  return out;
};
const circle = (r: number, n = 360): Vec3[] => Array.from({ length: n }, (_, i) => [r * Math.cos((2 * Math.PI * i) / n), r * Math.sin((2 * Math.PI * i) / n), 0]);
const opts = { window: 1, scale: 100, step: 1 };

describe("curvatureComb", () => {
  it("gives equal spikes on a circle, as long as scale / radius, pointing outwards", () => {
    const s = spikes(curvatureComb(circle(10), true, [0, 0, 1], opts));
    expect(s.length).toBeGreaterThan(50);
    for (const k of s) expect(k.len).toBeCloseTo(100 / 10, 0);
    const flat = curvatureComb(circle(10), true, [0, 0, 1], opts);
    const dx = flat[3] - flat[0], x = flat[0];
    expect(Math.sign(dx)).toBe(Math.sign(x));
  });

  it("is flat on a straight line and longer on a tighter curve", () => {
    const line: Vec3[] = Array.from({ length: 50 }, (_, i) => [i, 0, 0]);
    expect(Math.max(...spikes(curvatureComb(line, false, [0, 0, 1], opts)).map((k) => k.len))).toBeLessThan(1e-6);
    const tight = spikes(curvatureComb(circle(5), true, [0, 0, 1], opts))[0].len;
    const wide = spikes(curvatureComb(circle(20, 720), true, [0, 0, 1], opts))[0].len;
    expect(tight).toBeGreaterThan(3 * wide);
  });

  it("points the same way (outwards) whatever the travel direction", () => {
    const flat = curvatureComb([...circle(10)].reverse(), true, [0, 0, 1], opts);
    expect(Math.sign(flat[3] - flat[0])).toBe(Math.sign(flat[0]));
  });
});
