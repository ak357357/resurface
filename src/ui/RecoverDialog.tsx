import { app } from "../app/App";
import { useStore } from "./hooks";

/** Shown at start when an earlier session left unsaved work behind. */
export function RecoverDialog() {
  const { snapshot } = useStore(app.autosave.pending);
  if (!snapshot) return null;
  return (
    <div className="modal-backdrop">
      <div className="modal">
        <h2>Restore unsaved work?</h2>
        <div className="modal-body">
          {snapshot.title}
          <br />
          Autosaved {new Date(snapshot.when).toLocaleString()}
        </div>
        <div className="modal-actions">
          <button
            className="btn"
            onClick={() => {
              if (confirm("Delete the autosaved copy?")) void app.autosave.discard();
            }}
          >
            Discard
          </button>
          <button
            className="btn primary"
            onClick={() => {
              try {
                app.autosave.restore();
                app.viewer?.fitAll("iso");
              } catch (e) {
                app.toast("error", `Could not restore: ${e instanceof Error ? e.message : e}`);
              }
            }}
          >
            Restore
          </button>
        </div>
      </div>
    </div>
  );
}
