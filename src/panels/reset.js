// Project ▸ Reset rumb…: clears rumb's autosaved projects, version history,
// imported files and preferences in this browser and reopens the default state
// (Mississippi, default layout and settings). Strictly scoped to rumb's own
// keys, database and caches so sibling apps on the same host (denr, Plank) are
// never touched.
import { clearPrefs } from "../core/storage.js";
import { deleteProjects } from "../data/idb.js";
import { $, h, report } from "../ui/dom.js";

const OFFLINE_CACHE = /^rumb-(shell|data|vendor)-/;
const PENDING_CACHE = "rumb-pending";

/** Directory prefix of a URL pathname ("/rumb/index.html" → "/rumb/"). */
export const scopeDir = (pathname = "/") => pathname.replace(/[^/]*$/, "");

/**
 * Clears rumb's browser storage. Injectable dependencies keep it unit-testable.
 * - Always clears autosave IndexedDB ("rumb-projects"), rumb.* localStorage keys
 *   and the transient "rumb-pending" cache.
 * - When `includeOffline` is true, also deletes rumb's offline Cache Storage
 *   entries and unregisters rumb's own service worker (matched by scope path).
 */
export async function clearBrowserData({
  autosave = null,
  storage = globalThis.localStorage,
  cachesApi = globalThis.caches,
  serviceWorker = globalThis.navigator?.serviceWorker,
  deleteDB = deleteProjects,
  includeOffline = false,
  scopePath = globalThis.location?.pathname || "/",
} = {}) {
  if (autosave?.reset) {
    try {
      await autosave.reset();
    } catch {
      /* Proceed to database deletion even if clearing stores failed. */
    }
  }
  await deleteDB("rumb-projects");
  const clearedPrefs = clearPrefs(storage);
  const deletedCaches = [];
  if (cachesApi?.keys) {
    try {
      for (const name of await cachesApi.keys()) {
        if (name === PENDING_CACHE || (includeOffline && OFFLINE_CACHE.test(name))) {
          await cachesApi.delete(name);
          deletedCaches.push(name);
        }
      }
    } catch {
      /* Cache Storage can be unavailable in restricted contexts. */
    }
  }
  let unregisteredWorkers = 0;
  if (includeOffline && serviceWorker?.getRegistrations) {
    try {
      const target = scopeDir(scopePath);
      for (const reg of await serviceWorker.getRegistrations()) {
        const regPath = new URL(reg.scope).pathname;
        if (regPath === target) {
          if (await reg.unregister()) unregisteredWorkers++;
        }
      }
    } catch {
      /* Ignore service worker errors during reset. */
    }
  }
  return { clearedPrefs, deletedCaches, unregisteredWorkers };
}

export function openReset(app) {
  if (app.viewer) return;
  const offline = h("input", { type: "checkbox", id: "reset-offline" });
  const cancel = h("button", { class: "secondary", type: "button", text: "Cancel", onclick: () => $("dialog").close() });
  const confirmBtn = h("button", {
    class: "secondary danger",
    type: "button",
    id: "reset-confirm",
    text: "Reset rumb",
    onclick: async () => {
      cancel.disabled = confirmBtn.disabled = offline.disabled = true;
      confirmBtn.textContent = "Resetting…";
      try {
        const a = await app.autosaveReady.catch(() => null);
        await clearBrowserData({ autosave: a, includeOffline: offline.checked });
        location.replace(location.pathname);
      } catch (error) {
        cancel.disabled = confirmBtn.disabled = offline.disabled = false;
        confirmBtn.textContent = "Reset rumb";
        report(error);
      }
    },
  });
  $("dialog-content").replaceChildren(
    h(
      "div",
      { class: "dialog-body reset-dialog" },
      h("h2", { text: "Reset rumb" }),
      h("p", { text: "This clears rumb’s saved data in this browser and returns it to its default state:" }),
      h(
        "ul",
        { class: "reset-list" },
        h("li", { text: "All autosaved projects, version history and imported files kept on this device" }),
        h("li", { text: "Saved settings: theme, panel layout, last-opened state and saved web service connections" }),
        h("li", { text: "Reopens on Mississippi in the default Workstation layout" }),
      ),
      h("p", {
        class: "subtle",
        text: "Exported .rumb files on your device are untouched — save a project file first if you want to keep this map. Other apps on this host are not affected.",
      }),
      h("label", { class: "checkbox" }, offline, "Also clear cached offline files (app shell, runtimes and map data)"),
      h("div", { class: "dialog-actions" }, cancel, confirmBtn),
    ),
  );
  const dialog = $("dialog");
  if (!dialog.open) dialog.showModal();
  cancel.focus();
}
