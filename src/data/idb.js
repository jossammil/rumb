// Projects kept in this browser (IndexedDB "rumb-projects"): each project's
// latest state (its head), its versions, and blobs by content hash (imported
// files, layer features) shared by every head and version that names them.
// A head's revision guards against two windows writing over each other, and
// a BroadcastChannel tells the other windows what changed. Scratchy's
// workspace storage, cut down. The rules are core/projects.js.
import { expired, prunable, shouldVersion } from "../core/projects.js";

const VERSION = 1;
const STORES = {
  projects: { keyPath: "id", indexes: ["region"] },
  versions: { keyPath: "id", indexes: ["projectId"] },
  blobs: { keyPath: "key", indexes: [] },
  kv: { indexes: [] },
};

const done = (request) =>
  new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });

/** SHA-256 of text or bytes, as hex. */
export async function digest(data) {
  const bytes = typeof data === "string" ? new TextEncoder().encode(data) : data;
  const hash = await crypto.subtle.digest("SHA-256", bytes);
  return Array.from(new Uint8Array(hash), (b) => b.toString(16).padStart(2, "0")).join("");
}

/**
 * A key for a large file without reading all of it: SHA-256 of its name,
 * size and date with its first and last megabyte. Rasters of a gigabyte or
 * more are kept this way.
 */
export async function sampleDigest(file) {
  const MB = 1 << 20;
  const parts = [new TextEncoder().encode([file.name, file.size, file.lastModified].join("|")), new Uint8Array(await file.slice(0, MB).arrayBuffer())];
  if (file.size > MB) parts.push(new Uint8Array(await file.slice(Math.max(MB, file.size - MB)).arrayBuffer()));
  const bytes = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const p of parts) {
    bytes.set(p, at);
    at += p.length;
  }
  return "s" + (await digest(bytes));
}

/** The blob keys a head names: its imported files, its rasters and its layers' features. */
export function headKeys(head) {
  const keys = [];
  for (const input of head?.inputs || []) for (const f of input.files || []) keys.push(f.key);
  for (const r of head?.rasters || []) keys.push(r.key);
  for (const l of head?.state?.layers || []) if (l.collection?.blob) keys.push(l.collection.blob);
  return keys;
}

/**
 * Opens the store. `onRemote({ type, id, revision })` hears what other
 * windows did. Resolves to null where IndexedDB is missing (some private
 * windows): the app then works without autosave.
 */
export async function openProjects({ name = "rumb-projects", onRemote } = {}) {
  if (!globalThis.indexedDB) return null;
  const request = indexedDB.open(name, VERSION);
  request.onupgradeneeded = () => {
    const db = request.result;
    for (const [store, { keyPath, indexes }] of Object.entries(STORES)) {
      const s = db.objectStoreNames.contains(store) ? request.transaction.objectStore(store) : db.createObjectStore(store, keyPath ? { keyPath } : undefined);
      for (const key of indexes) if (!s.indexNames.contains(key)) s.createIndex(key, key);
    }
  };
  let db;
  try {
    db = await done(request);
  } catch {
    return null;
  }
  const channel = typeof BroadcastChannel === "undefined" ? null : new BroadcastChannel(name);
  if (channel && onRemote) channel.onmessage = (e) => onRemote(e.data);
  const tell = (message) => channel?.postMessage(message);

  /** Runs `work(t)` in one transaction; t.get/put/delete/all/by return promises. */
  function run(stores, mode, work) {
    const tx = db.transaction(stores, mode);
    const t = {
      get: (s, key) => done(tx.objectStore(s).get(key)),
      put: (s, value, key) => done(tx.objectStore(s).put(value, key)),
      delete: (s, key) => done(tx.objectStore(s).delete(key)),
      clear: (s) => done(tx.objectStore(s).clear()),
      all: (s) => done(tx.objectStore(s).getAll()),
      keys: (s) => done(tx.objectStore(s).getAllKeys()),
      by: (s, index, value) => done(tx.objectStore(s).index(index).getAll(value)),
    };
    const finished = new Promise((resolve, reject) => {
      tx.oncomplete = resolve;
      tx.onerror = (e) => reject(e.target?.error || tx.error || new Error("The project store could not write."));
      tx.onabort = () => reject(tx.error || new Error("The project store stopped a write."));
    });
    finished.catch(() => {}); // reported through the work's own promise
    return Promise.resolve(work(t)).then(
      async (value) => {
        await finished;
        return value;
      },
      (error) => {
        try {
          tx.abort();
        } catch {
          /* already finished */
        }
        throw error;
      },
    );
  }

  /** Adds a version of a head when the policy says so, and prunes the oldest. */
  async function addVersion(t, projectId, { head, fingerprint, label, force }) {
    const versions = await t.by("versions", "projectId", projectId);
    if (!shouldVersion(versions, fingerprint, Date.now(), { force })) return false;
    await t.put("versions", { id: crypto.randomUUID(), projectId, createdAt: Date.now(), fingerprint, label: label || "", head });
    for (const old of prunable([...versions, { createdAt: Date.now() }])) if (old.id) await t.delete("versions", old.id);
    return true;
  }

  const api = {
    /** Every project, newest change first (trashed ones included, with deletedAt). */
    list: () => run(["projects"], "readonly", (t) => t.all("projects")).then((ps) => ps.sort((a, b) => b.updatedAt - a.updatedAt)),
    get: (id) => run(["projects"], "readonly", (t) => t.get("projects", id)),
    /** A new project holding `head`; `version` labels a first version of it. */
    async create({ name, region, head, fingerprint, version }) {
      const now = Date.now();
      const project = { id: crypto.randomUUID(), name, region, createdAt: now, updatedAt: now, deletedAt: null, revision: 0, fingerprint, head };
      await run(["projects", "versions"], "readwrite", async (t) => {
        await t.put("projects", project);
        if (version) await addVersion(t, project.id, { head, fingerprint, label: version, force: true });
      });
      tell({ type: "list" });
      return project;
    },
    /**
     * Writes a project's head when nobody wrote it since `revision`:
     * { revision } after, or { conflict: true }. `version` ({ head,
     * fingerprint, label, force }) is kept first when the policy allows.
     */
    async save(id, revision, { head, fingerprint, version }) {
      const out = await run(["projects", "versions"], "readwrite", async (t) => {
        const p = await t.get("projects", id);
        if (!p || p.deletedAt || p.revision !== revision) return { conflict: true };
        if (version) await addVersion(t, id, version);
        Object.assign(p, { head, fingerprint, revision: revision + 1, updatedAt: Date.now() });
        await t.put("projects", p);
        return { revision: p.revision };
      });
      if (!out.conflict) tell({ type: "saved", id, revision: out.revision });
      return out;
    },
    /** A project's versions, newest first. */
    versions: (id) =>
      run(["versions"], "readonly", (t) => t.by("versions", "projectId", id)).then((vs) => vs.sort((a, b) => b.createdAt - a.createdAt)),
    version: (id) => run(["versions"], "readonly", (t) => t.get("versions", id)),
    /**
     * Stores blobs ({ key, blob }) not stored yet, as bytes: WebKit cannot
     * keep Blobs in IndexedDB in a private window.
     */
    async putBlobs(items) {
      const have = new Set(await run(["blobs"], "readonly", (t) => t.keys("blobs")));
      const fresh = [];
      for (const { key, blob } of items)
        if (!have.has(key) && !fresh.some((f) => f.key === key)) fresh.push({ key, bytes: await blob.arrayBuffer(), type: blob.type, size: blob.size });
      if (fresh.length) await run(["blobs"], "readwrite", async (t) => {
        for (const record of fresh) await t.put("blobs", record);
      });
    },
    getBlob: (key) =>
      run(["blobs"], "readonly", (t) => t.get("blobs", key)).then((r) => (r ? r.blob || new Blob([r.bytes], { type: r.type || "" }) : null)),
    /** Changes a project's name or trash date (its head, and so its revision, stay). */
    async update(id, patch) {
      await run(["projects"], "readwrite", async (t) => {
        const p = await t.get("projects", id);
        if (p) await t.put("projects", { ...p, ...patch });
      });
      tell({ type: "list", id });
    },
    rename: (id, name) => api.update(id, { name }),
    trash: (id) => api.update(id, { deletedAt: Date.now() }),
    untrash: (id) => api.update(id, { deletedAt: null }),
    /** A copy of a project's head as a new project (its versions stay with the original). */
    async duplicate(id, name) {
      const p = await api.get(id);
      return api.create({ name, region: p.region, head: p.head, fingerprint: p.fingerprint });
    },
    /** Deletes a project, its versions and the blobs nothing else names. */
    async remove(id) {
      await run(["projects", "versions"], "readwrite", async (t) => {
        await t.delete("projects", id);
        for (const v of await t.by("versions", "projectId", id)) await t.delete("versions", v.id);
      });
      tell({ type: "list", id });
      await api.gc();
    },
    /** Empties the trash of projects deleted 30 days ago or more. */
    async purge() {
      for (const p of expired(await api.list(), Date.now())) await api.remove(p.id);
    },
    /** Deletes blobs no head or version names. */
    gc: () =>
      run(["projects", "versions", "blobs"], "readwrite", async (t) => {
        const used = new Set();
        for (const r of [...(await t.all("projects")), ...(await t.all("versions"))]) for (const k of headKeys(r.head)) used.add(k);
        for (const key of await t.keys("blobs")) if (!used.has(key)) await t.delete("blobs", key);
      }),
    getKV: (key) => run(["kv"], "readonly", (t) => t.get("kv", key)),
    setKV: (key, value) => run(["kv"], "readwrite", (t) => (value == null ? t.delete("kv", key) : t.put("kv", value, key))),
    /** Empties every store and tells other windows to release the database. */
    async clearAll() {
      await run(Object.keys(STORES), "readwrite", async (t) => {
        for (const s of Object.keys(STORES)) await t.clear(s);
      });
      tell({ type: "reset" });
    },
    close() {
      channel?.close();
      db.close();
    },
  };
  return api;
}

/** Deletes the rumb-projects database; resolves even if another tab briefly blocks deletion. */
export function deleteProjects(name = "rumb-projects") {
  if (!globalThis.indexedDB) return Promise.resolve();
  return new Promise((resolve) => {
    let settled = false;
    const finish = () => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve();
    };
    const timer = setTimeout(finish, 1500);
    try {
      const req = indexedDB.deleteDatabase(name);
      req.onsuccess = finish;
      req.onerror = finish;
      req.onblocked = finish;
    } catch {
      finish();
    }
  });
}
