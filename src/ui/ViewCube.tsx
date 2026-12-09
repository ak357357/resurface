import { useEffect, useRef, useState } from "react";
import { app } from "../app/App";
import { cubeFaces, viewName, viewUp } from "../viewer/viewCube";
import type { StandardView } from "../viewer/Viewer";
import type { Vec3 } from "../core/types";
import { useUi } from "./hooks";

const BUTTONS: StandardView[] = ["front", "back", "left", "right", "top", "bottom", "iso"];

/** View selector (V): click a face, edge or corner of the cube to look from there. */
export function ViewCube() {
  const open = useUi((s) => s.viewCube);
  const [, redraw] = useState(0);
  const [hover, setHover] = useState<string | null>(null);
  const [named, setNamed] = useState<StandardView | null>(null);
  const preview = useRef<HTMLCanvasElement>(null);

  // the box shows the view under the mouse, otherwise the current one
  useEffect(() => {
    const viewer = app.viewer;
    const target = preview.current;
    if (!open || !viewer || !target) return;
    if (hover) {
      const dir = hover.split(",").map(Number) as Vec3;
      viewer.preview(dir, viewUp(dir), target);
    } else if (named) {
      const v = viewer.standardView(named);
      viewer.preview(v.dir, v.up, target);
    } else {
      const e = viewer.camera.matrixWorld.elements;
      viewer.preview([e[8], e[9], e[10]], [e[4], e[5], e[6]], target);
    }
  });

  useEffect(() => {
    if (!open) return;
    setHover(null);
    setNamed(null);
    redraw((n) => n + 1);
    return app.viewer?.on("camera", () => redraw((n) => n + 1));
  }, [open]);

  const viewer = app.viewer;
  if (!open || !viewer) return null;
  const e = viewer.camera.matrixWorld.elements;
  const faces = cubeFaces([e[0], e[1], e[2]], [e[4], e[5], e[6]], [e[8], e[9], e[10]]);
  const close = () => app.ui.patch({ viewCube: false });
  const cap = (v: string) => v[0].toUpperCase() + v.slice(1);
  const label = hover ? viewName(hover.split(",").map(Number) as Vec3) : named ? cap(named) : "Current view";

  return (
    <div className="view-cube">
      <div className="view-cube-top">
        <svg viewBox="-1.8 -1.8 3.6 3.6">
          {faces.map((f) => (
            <g key={f.name}>
              {f.cells.map((c) => {
                const key = c.dir.join();
                return (
                  <polygon
                    key={key}
                    data-dir={key}
                    className={hover === key ? "hover" : undefined}
                    style={{ fillOpacity: hover === key ? 0.95 : 0.35 + 0.45 * f.facing }}
                    points={c.points.map((p) => p.join()).join(" ")}
                    onMouseEnter={() => setHover(key)}
                    onMouseLeave={() => setHover(null)}
                    onClick={() => {
                      viewer.viewFrom(c.dir as Vec3);
                      close();
                    }}
                  />
                );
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
      </div>
      <div className="view-cube-buttons">
        {BUTTONS.map((v) => (
          <button
            key={v}
            className="btn"
            onMouseEnter={() => setNamed(v)}
            onMouseLeave={() => setNamed(null)}
            onClick={() => {
              viewer.fitAll(v);
              close();
            }}
          >
            {cap(v)}
          </button>
        ))}
      </div>
      <div className="view-cube-hint">V / Esc = close</div>
    </div>
  );
}
