import { useEffect, useRef, useState } from "react";
import { app } from "../app/App";
import { cubeFaces, insideCell, viewName, viewUp, type CubeFace } from "../viewer/viewCube";
import type { StandardView } from "../viewer/Viewer";
import type { Vec3 } from "../core/types";
import { useUi } from "./hooks";

const BUTTONS: StandardView[] = ["front", "back", "left", "right", "top", "bottom", "iso"];
const cap = (v: string) => v[0].toUpperCase() + v.slice(1);
const parse = (key: string) => key.split(",").map(Number) as Vec3;

/**
 * View selector (V): a see-through cube round the model. Click a face, edge or corner to look
 * from there; the box in the corner shows that view beforehand.
 */
export function ViewCube() {
  const open = useUi((s) => s.viewCube);
  const [, redraw] = useState(0);
  const [hover, setHover] = useState<string | null>(null);
  const [named, setNamed] = useState<StandardView | null>(null);
  const root = useRef<HTMLDivElement>(null);
  const preview = useRef<HTMLCanvasElement>(null);
  const faces = useRef<CubeFace[]>([]);
  const goBack = useRef<(() => void) | null>(null);

  useEffect(() => {
    const viewer = app.viewer;
    if (!open || !viewer) return;
    setHover(null);
    setNamed(null);
    goBack.current = viewer.frameSelector();
    redraw((n) => n + 1);
    const offCamera = viewer.on("camera", () => redraw((n) => n + 1));
    const offResize = viewer.on("resize", () => redraw((n) => n + 1));

    // The cube is only drawn, so that right drag and wheel still reach the view. The mouse is
    // followed on the viewport, ahead of the canvas, so a click on the cube selects nothing else.
    const host = root.current?.parentElement;
    const canvas = viewer.domElement;
    const cellAt = (e: PointerEvent): string | null => {
      if (e.target !== canvas) return null;
      const { x, y } = viewer.clientToLocal(e.clientX, e.clientY);
      const cell = faces.current.flatMap((f) => f.cells).find((c) => insideCell(c.points, x, y));
      return cell ? cell.dir.join() : null;
    };
    const move = (e: PointerEvent) => {
      const key = e.buttons ? null : cellAt(e);
      canvas.style.cursor = key ? "pointer" : "";
      setHover(key);
    };
    const down = (e: PointerEvent) => {
      const key = e.button === 0 ? cellAt(e) : null;
      if (!key) return;
      e.preventDefault();
      e.stopPropagation();
      goBack.current = null;
      viewer.viewFrom(parse(key));
      app.ui.patch({ viewCube: false });
    };
    host?.addEventListener("pointermove", move, true);
    host?.addEventListener("pointerdown", down, true);
    return () => {
      host?.removeEventListener("pointermove", move, true);
      host?.removeEventListener("pointerdown", down, true);
      canvas.style.cursor = "";
      offCamera();
      offResize();
      goBack.current?.();
      goBack.current = null;
    };
  }, [open]);

  // the box shows the view under the mouse, otherwise the current one
  useEffect(() => {
    const viewer = app.viewer;
    const target = preview.current;
    if (!open || !viewer || !target) return;
    if (hover) viewer.preview(parse(hover), viewUp(parse(hover)), target);
    else if (named) {
      const v = viewer.standardView(named);
      viewer.preview(v.dir, v.up, target);
    } else {
      const e = viewer.camera.matrixWorld.elements;
      viewer.preview([e[8], e[9], e[10]], [e[4], e[5], e[6]], target);
    }
  });

  const viewer = app.viewer;
  if (!open || !viewer) return null;
  const { center, half } = viewer.selectorCube();
  const eye = viewer.camera.position;
  faces.current = cubeFaces(
    [(eye.x - center[0]) / half, (eye.y - center[1]) / half, (eye.z - center[2]) / half],
    (p) => {
      const s = viewer.worldToScreen([center[0] + p[0] * half, center[1] + p[1] * half, center[2] + p[2] * half]);
      return [s.x, s.y];
    },
  );
  const label = hover ? viewName(parse(hover)) : named ? cap(named) : "Current view";

  return (
    <div className="view-cube" ref={root}>
      <svg>
        {faces.current.map((f) => (
          <g key={f.name}>
            {f.cells.map((c) => {
              const key = c.dir.join();
              return <polygon key={key} data-dir={key} className={hover === key ? "hover" : undefined} points={c.points.map((p) => p.join()).join(" ")} />;
            })}
            {f.facing > 0.3 && (
              <text x={f.center[0]} y={f.center[1]}>
                {f.name}
              </text>
            )}
          </g>
        ))}
      </svg>
      <figure className="view-cube-preview">
        <canvas ref={preview} width={440} height={440} />
        <figcaption>{label}</figcaption>
      </figure>
      <div className="view-cube-bar">
        {BUTTONS.map((v) => (
          <button
            key={v}
            className="btn"
            onMouseEnter={() => setNamed(v)}
            onMouseLeave={() => setNamed(null)}
            onClick={() => {
              goBack.current = null;
              viewer.fitAll(v);
              app.ui.patch({ viewCube: false });
            }}
          >
            {cap(v)}
          </button>
        ))}
        <span>V / Esc = close</span>
      </div>
    </div>
  );
}
