import { describe, expect, it, vi } from "vitest";
import { Document } from "../core/document";
import type { RefPointEntity } from "../core/entities";
import type { App } from "./App";
import { Autosave, type Snapshot, type SnapshotStore } from "./autosave";

function memory(): SnapshotStore & { saved?: Snapshot } {
  const s: SnapshotStore & { saved?: Snapshot } = {
    read: async () => s.saved,
    write: async (v) => void (s.saved = v),
    clear: async () => void (s.saved = undefined),
  };
  return s;
}

const session = (store: SnapshotStore) => {
  const doc = new Document();
  const app = { doc, toast: vi.fn() } as unknown as App;
  return { doc, autosave: new Autosave(app, store) };
};

const point = (doc: Document, id: string) => doc.add<RefPointEntity>({ id, kind: "refpoint", name: id, visible: true, def: { kind: "point", position: [1, 2, 3] } });

describe("autosave", () => {
  it("keeps unsaved work and restores it in the next session", async () => {
    const store = memory();
    const first = session(store);
    await first.autosave.start();
    expect(first.autosave.unsaved).toBe(false);
    point(first.doc, "a");
    expect(first.autosave.unsaved).toBe(true);
    await first.autosave.flush();

    const next = session(store);
    await next.autosave.start();
    expect(next.autosave.pending.get().snapshot).toBeTruthy();
    // nothing may overwrite the copy before the user has chosen
    point(next.doc, "b");
    await next.autosave.flush();
    next.autosave.restore();
    expect(next.doc.all().map((e) => e.id)).toEqual(["a"]);
    expect(next.autosave.unsaved).toBe(true);
  });

  it("drops the copy after saving and after discard", async () => {
    const store = memory();
    const s = session(store);
    await s.autosave.start();
    point(s.doc, "a");
    await s.autosave.flush();
    s.autosave.markSaved();
    await s.autosave.flush();
    expect(store.saved).toBeUndefined();
    expect(s.autosave.unsaved).toBe(false);

    point(s.doc, "b");
    await s.autosave.flush();
    const next = session(store);
    await next.autosave.start();
    await next.autosave.discard();
    expect(store.saved).toBeUndefined();
  });
});
