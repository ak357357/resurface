import { describe, expect, it } from "vitest";
import type { Vec2 } from "../core/types";
import { autoSketch } from "./fit2d";
import { densify, halfProfile } from "./halfProfile";
import { classifyEdge } from "./projectEdge";

const ring = (n: number, r: number, from = 0, to = 2 * Math.PI): Vec2[] =>
  Array.from({ length: n + 1 }, (_, i) => [r * Math.cos(from + ((to - from) * i) / n), r * Math.sin(from + ((to - from) * i) / n)]);

describe("halfProfile", () => {
  it("cuts a shaft section at the axis", () => {
    const [half, ...rest] = halfProfile([{ points: [[-5, 0], [5, 0], [5, 20], [-5, 20]], closed: true }]);
    expect(rest).toHaveLength(0);
    expect(half.points).toEqual([[0, 0], [5, 0], [5, 20], [0, 20]]);
  });

  it("keeps only the right-hand wall of a bush", () => {
    const wall = (s: number) => ({ points: [[s * 4, 0], [s * 6, 0], [s * 6, 9], [s * 4, 9]] as Vec2[], closed: true });
    const out = halfProfile([wall(1), wall(-1)]);
    expect(out).toHaveLength(1);
    expect(out[0].closed).toBe(true);
  });
});

describe("classifyEdge", () => {
  it("recognises lines, circles, arcs and ellipses", () => {
    expect(classifyEdge([[0, 0], [1, 1], [2, 2]])?.type).toBe("line");
    expect(classifyEdge(ring(40, 7))?.type).toBe("circle");
    expect(classifyEdge(ring(20, 7, 0, 2))?.type).toBe("arc");
    expect(classifyEdge(ring(40, 7).map(([x, y]) => [x, y / 2]))?.type).toBe("polyline");
    expect(classifyEdge([[1, 1], [1, 1]])).toBeNull();
  });
});

describe("turned profile fit", () => {
  it("fits four exact lines to a densified bush wall", () => {
    const wall = { points: [[8, 0], [20, 0], [20, 30], [8, 30]] as Vec2[], closed: true };
    const s = autoSketch(densify(wall, 0.1), { tolerance: 0.1, closed: true, horizontalVertical: true });
    expect(s.entities.map((e) => e.type)).toEqual(["line", "line", "line", "line"]);
    for (const p of s.points) {
      expect(Math.min(Math.abs(p.x - 8), Math.abs(p.x - 20))).toBeLessThan(0.05);
      expect(Math.min(Math.abs(p.y), Math.abs(p.y - 30))).toBeLessThan(0.05);
    }
  });
});
