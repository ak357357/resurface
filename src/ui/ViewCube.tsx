import { useEffect, useState } from "react";
import { app } from "../app/App";
import { cubeFaces } from "../viewer/viewCube";
import type { StandardView } from "../viewer/Viewer";
import type { Vec3 } from "../core/types";
import { useUi } from "./hooks";

const BUTTONS: StandardView[] = ["front", "back", "left", "right", "top", "bottom", "iso"];

/** View selector (V): click a face, edge or corner of the cube to look from there. */
export function ViewCube() {
  const open = useUi((s) => s.viewCube);
  const [, redraw] = useState(0);
  const [hover, setHover] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    redraw((n) => n + 1);
    return app.viewer?.on("camera", () => redraw((n) => n + 1));
  }, [open]);

  const viewer = app.viewer;
  if (!open || !viewer) return null;
  const e = viewer.camera.matrixWorld.elements;
  const faces = cubeFaces([e[0], e[1], e[2]], [e[4], e[5], e[6]], [e[8], e[9], e[10]]);
  const close = () => app.ui.patch({ viewCube: false });

  return (
    <div className="view-cube">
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
      <div className="view-cube-buttons">
        {BUTTONS.map((v) => (
          <button
            key={v}
            className="btn"
            onClick={() => {
              viewer.fitAll(v);
              close();
            }}
          >
            {v[0].toUpperCase() + v.slice(1)}
          </button>
        ))}
      </div>
      <div className="view-cube-hint">V / Esc = close</div>
    </div>
  );
}
