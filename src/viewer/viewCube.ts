/**
 * Geometry of the view selector (V key), a see-through cube round the model: every face is split into 3 x 3 cells, and a cell
 * stands for the direction to look from - the face itself, an edge or a corner (26 in all).
 */
import type { Vec3 } from "../core/types";

export interface CubeCell {
  /** direction from the model towards the eye, components -1, 0 or 1 */
  dir: Vec3;
  /** corners on screen, as given by the projector */
  points: [number, number][];
}

export interface CubeFace {
  name: string;
  cells: CubeCell[];
  /** screen position of the face centre, for the name */
  center: [number, number];
  /** 0..1, how squarely the face looks at the eye */
  facing: number;
}

const FACES: { name: string; n: Vec3; u: Vec3; v: Vec3 }[] = [
  { name: "Front", n: [0, -1, 0], u: [1, 0, 0], v: [0, 0, 1] },
  { name: "Back", n: [0, 1, 0], u: [-1, 0, 0], v: [0, 0, 1] },
  { name: "Left", n: [-1, 0, 0], u: [0, -1, 0], v: [0, 0, 1] },
  { name: "Right", n: [1, 0, 0], u: [0, 1, 0], v: [0, 0, 1] },
  { name: "Top", n: [0, 0, 1], u: [1, 0, 0], v: [0, 1, 0] },
  { name: "Bottom", n: [0, 0, -1], u: [1, 0, 0], v: [0, -1, 0] },
];

/** cell borders across a face: a wide middle, narrower rims for edges and corners */
const CUTS = [-1, -0.56, 0.56, 1];

const dot = (a: Vec3, b: Vec3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];

/** True when the screen point lies inside the (convex) cell. */
export function insideCell(points: [number, number][], x: number, y: number): boolean {
  let side = 0;
  for (let i = 0; i < points.length; i++) {
    const [ax, ay] = points[i];
    const [bx, by] = points[(i + 1) % points.length];
    const cross = (bx - ax) * (y - ay) - (by - ay) * (x - ax);
    if (cross === 0) continue;
    if (side && Math.sign(cross) !== side) return false;
    side = Math.sign(cross);
  }
  return side !== 0;
}

/**
 * The faces turned towards the eye. The cube spans -1..1: `eye` is the camera position in those
 * units and `screen` projects a cube point to the screen.
 */
export function cubeFaces(eye: Vec3, screen: (p: Vec3) => [number, number]): CubeFace[] {
  const out: CubeFace[] = [];
  for (const f of FACES) {
    const to = [0, 1, 2].map((k) => eye[k] - f.n[k]) as Vec3;
    const facing = dot(f.n, to) / Math.hypot(...to);
    if (facing < 0.02) continue;
    const at = (a: number, b: number): Vec3 => [0, 1, 2].map((k) => f.n[k] + f.u[k] * a + f.v[k] * b) as Vec3;
    const cells: CubeCell[] = [];
    for (let i = -1; i <= 1; i++) {
      for (let j = -1; j <= 1; j++) {
        const [a0, a1, b0, b1] = [CUTS[i + 1], CUTS[i + 2], CUTS[j + 1], CUTS[j + 2]];
        cells.push({
          dir: [0, 1, 2].map((k) => f.n[k] + f.u[k] * i + f.v[k] * j + 0) as Vec3,
          points: [at(a0, b0), at(a1, b0), at(a1, b1), at(a0, b1)].map(screen),
        });
      }
    }
    out.push({ name: f.name, cells, center: screen(f.n), facing });
  }
  return out;
}

/** "Front Right Top" for a view cube direction. */
export function viewName(dir: Vec3): string {
  const part = (v: number, plus: string, minus: string) => (v > 0 ? plus : v < 0 ? minus : "");
  return [part(dir[1], "Back", "Front"), part(dir[0], "Right", "Left"), part(dir[2], "Top", "Bottom")].filter(Boolean).join(" ");
}

/** Screen-up direction for a view from `dir`: Z up, except when looking straight down or up. */
export function viewUp(dir: Vec3): Vec3 {
  if (dir[0] === 0 && dir[1] === 0) return [0, dir[2] > 0 ? 1 : -1, 0];
  return [0, 0, 1];
}
