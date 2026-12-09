/**
 * Autosave: a copy of the project is kept in IndexedDB while there are unsaved changes, and
 * offered again at the next start. Saving or starting a new project removes the copy.
 */
import type { App } from "./App";
import type { Entity, MeshEntity } from "../core/entities";
import { Store } from "../core/emitter";
import { markPrepared } from "./MeshRuntime";
import { deserializeProject, serializeProject } from "../tools/project";

export interface Snapshot {
  bytes: Uint8Array;
  when: number;
  /** names of the scans in the project, to tell the user what can be restored */
  title: string;
}

export interface SnapshotStore {
  read(): Promise<Snapshot | undefined>;
  write(s: Snapshot): Promise<void>;
  clear(): Promise<void>;
}

/** Wait this long after the last change before writing... */
const IDLE_MS = 3000;
/** ...but never leave changes unwritten for longer than this. */
const MAX_WAIT_MS = 30000;

export class Autosave {
  /** a copy from an earlier session waiting for the user to restore or discard it */
  readonly pending = new Store<{ snapshot: Snapshot | null }>({ snapshot: null });
  private cleanVersion = 0;
  private writtenVersion = 0;
  private timer: ReturnType<typeof setTimeout> | undefined;
  private since = 0;
  private queue: Promise<void> = Promise.resolve();
  /** false until the earlier copy has been dealt with, so it cannot be overwritten */
  private ready = false;
  private warned = false;

  constructor(private app: App, private store: SnapshotStore) {
    this.cleanVersion = app.doc.version;
    app.doc.on("changed", ({ reason }) => {
      if (reason === "load") this.markSaved();
      else this.schedule();
    });
  }

  get unsaved(): boolean {
    return this.app.doc.version !== this.cleanVersion && this.app.doc.all().length > 0;
  }

  async start(): Promise<void> {
    try {
      const snapshot = await this.store.read();
      if (snapshot) return void this.pending.set({ snapshot });
    } catch {
      // no storage (private window): autosave is simply unavailable
    }
    this.ready = true;
    this.schedule();
  }

  restore(): void {
    const { snapshot } = this.pending.get();
    if (!snapshot) return;
    const entities: Entity[] = deserializeProject(snapshot.bytes);
    for (const e of entities) if (e.kind === "mesh") markPrepared((e as MeshEntity).mesh);
    this.pending.set({ snapshot: null });
    this.app.doc.reset(entities);
    // restored work is still not in a file of the user's
    this.cleanVersion = -1;
    this.ready = true;
  }

  async discard(): Promise<void> {
    this.pending.set({ snapshot: null });
    this.ready = true;
    await this.store.clear().catch(() => {});
    this.schedule();
  }

  /** The project is in a file (or was just opened from one): the copy is not needed. */
  markSaved(): void {
    this.cleanVersion = this.writtenVersion = this.app.doc.version;
    clearTimeout(this.timer);
    this.since = 0;
    if (this.ready) this.enqueue(() => this.store.clear());
  }

  private schedule(): void {
    if (!this.ready || this.app.doc.version === this.writtenVersion) return;
    clearTimeout(this.timer);
    this.since ||= Date.now();
    this.timer = setTimeout(() => void this.flush(), Math.max(0, Math.min(IDLE_MS, this.since + MAX_WAIT_MS - Date.now())));
  }

  /** Write the copy now. */
  flush(): Promise<void> {
    clearTimeout(this.timer);
    this.since = 0;
    const version = this.app.doc.version;
    if (!this.ready || version === this.writtenVersion) return this.queue;
    this.writtenVersion = version;
    const entities = this.app.doc.all();
    return this.enqueue(async () => {
      if (!entities.length || version === this.cleanVersion) return this.store.clear();
      const title = entities.filter((e) => e.kind === "mesh").map((e) => e.name).join(", ") || "Untitled project";
      await this.store.write({ bytes: serializeProject(entities), when: Date.now(), title });
    });
  }

  private enqueue(job: () => Promise<void>): Promise<void> {
    this.queue = this.queue.then(job).catch((err) => {
      if (this.warned) return;
      this.warned = true;
      this.app.toast("error", `Autosave is not working (${err instanceof Error ? err.message : err}). Save the project yourself.`);
    });
    return this.queue;
  }
}

export function browserStore(): SnapshotStore {
  const open = () =>
    new Promise<IDBDatabase>((resolve, reject) => {
      const req = indexedDB.open("resurface-autosave", 1);
      req.onupgradeneeded = () => req.result.createObjectStore("project");
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
  const run = async <T>(mode: IDBTransactionMode, op: (s: IDBObjectStore) => IDBRequest<T>): Promise<T> => {
    const db = await open();
    try {
      return await new Promise<T>((resolve, reject) => {
        const tx = db.transaction("project", mode);
        const req = op(tx.objectStore("project"));
        tx.oncomplete = () => resolve(req.result);
        tx.onerror = tx.onabort = () => reject(tx.error);
      });
    } finally {
      db.close();
    }
  };
  return {
    read: () => run("readonly", (s) => s.get("last") as IDBRequest<Snapshot | undefined>),
    write: async (v) => void (await run("readwrite", (s) => s.put(v, "last"))),
    clear: async () => void (await run("readwrite", (s) => s.delete("last"))),
  };
}
