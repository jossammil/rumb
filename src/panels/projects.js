// Project ▸ Projects on this device… and Version history…: the projects
// autosave keeps (core/autosave.js), opened, renamed, copied and trashed for
// 30 days, with how much the browser holds and a way to ask it to keep them;
// and the open project's versions, any of which can be restored.
import { plural } from "../catalog/format.js";
import { copyName, HISTORY_LIMIT, TRASH_DAYS } from "../core/projects.js";
import { $, h, report } from "../ui/dom.js";

const when = (t) => new Date(t).toLocaleString([], { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
const layerCount = (head) => plural(head?.state?.stack?.length || 1, "layer");
const megabytes = (n) => (n / 1048576 >= 10 ? Math.round(n / 1048576) : (n / 1048576).toFixed(1)) + " MB";

async function autosave(app) {
  const a = await app.autosaveReady;
  if (!a) throw new Error("This browser is not keeping projects here (its storage is off, as in some private windows).");
  return a;
}

export async function openProjects(app) {
  const a = await autosave(app);
  const regionName = (id) => app.catalog.index.regions.find((r) => r.id === id)?.name || id;
  const list = h("ul", { class: "project-list", id: "projects-list" });
  const trash = h("ul", { class: "project-list trash", id: "projects-trash" });
  const usage = h("p", { class: "subtle", id: "projects-usage" });
  const persist = h("button", { class: "secondary", id: "projects-persist", text: "Keep my projects on this device" });
  const reset = h("button", {
    class: "secondary danger",
    id: "projects-reset",
    text: "Reset rumb…",
    onclick: () => import("./reset.js").then((m) => m.openReset(app), report),
  });
  const act = (fn) => (ev) => {
    ev.stopPropagation();
    Promise.resolve()
      .then(fn)
      .then(render, (e) => {
        report(e);
        render();
      });
  };

  function row(p) {
    const open = p.id === a.project?.id;
    const name = h("button", {
      class: "project-name",
      "data-open": p.id,
      text: p.name,
      title: open ? "The open project" : "Open " + p.name,
      onclick: act(async () => {
        await app.perform(null, () => a.open(p.id));
        if (p.region === app.catalog.region.id) $("dialog").close();
      }),
    });
    const rename = () => {
      const input = h("input", { type: "text", value: p.name, "aria-label": "Project name", class: "project-rename" });
      const finish = act(async () => {
        const next = input.value.trim();
        if (next && next !== p.name) await a.rename(p.id, next);
      });
      input.addEventListener("keydown", (e) => {
        if (e.key === "Enter") finish(e);
        if (e.key === "Escape") {
          e.preventDefault();
          e.stopPropagation();
          render();
        }
      });
      input.addEventListener("blur", finish);
      name.replaceWith(input);
      input.select();
    };
    return h(
      "li",
      { class: open ? "open" : null, "data-project": p.id },
      h(
        "div",
        { class: "project-main" },
        name,
        h("span", { class: "subtle", text: [open && "open", regionName(p.region), layerCount(p.head), "changed " + when(p.updatedAt)].filter(Boolean).join(" · ") }),
      ),
      h(
        "div",
        { class: "project-actions" },
        h("button", { class: "iconbtn-text", "data-rename": p.id, text: "Rename", onclick: (e) => (e.stopPropagation(), rename()) }),
        h("button", {
          class: "iconbtn-text",
          "data-duplicate": p.id,
          text: "Duplicate",
          onclick: act(async () => {
            const names = (await a.store.list()).map((x) => x.name);
            await a.store.duplicate(p.id, copyName(p.name, names));
          }),
        }),
        h("button", {
          class: "iconbtn-text",
          "data-trash": p.id,
          text: "Delete",
          onclick: act(async () => {
            await a.store.trash(p.id);
            // The open project in the trash: carry on in a new one.
            if (open) await app.perform(null, () => a.newProject());
            app.notify("“" + p.name + "” is in the trash for " + TRASH_DAYS + " days.");
          }),
        }),
      ),
    );
  }
  function trashed(p) {
    const left = Math.max(0, Math.ceil(TRASH_DAYS - (Date.now() - p.deletedAt) / 86400000));
    return h(
      "li",
      { "data-project": p.id },
      h("div", { class: "project-main" }, h("span", { text: p.name }), h("span", { class: "subtle", text: regionName(p.region) + " · deleted for good in " + plural(left, "day") })),
      h(
        "div",
        { class: "project-actions" },
        h("button", { class: "iconbtn-text", "data-restore": p.id, text: "Restore", onclick: act(() => a.store.untrash(p.id)) }),
        h("button", {
          class: "iconbtn-text danger",
          "data-forget": p.id,
          text: "Delete now",
          onclick: act(async () => {
            if (confirm("Delete “" + p.name + "” and its versions from this device? This cannot be undone.")) await a.store.remove(p.id);
          }),
        }),
      ),
    );
  }
  async function render() {
    const all = await a.store.list();
    const live = all.filter((p) => !p.deletedAt),
      gone = all.filter((p) => p.deletedAt);
    list.replaceChildren(...(live.length ? live.map(row) : [h("li", { class: "subtle", text: "No projects yet. Change anything and it is kept here." })]));
    trash.replaceChildren(...gone.map(trashed));
    trash.previousElementSibling.hidden = trash.hidden = !gone.length;
    const est = await navigator.storage?.estimate?.().catch(() => null);
    const kept = await navigator.storage?.persisted?.().catch(() => false);
    usage.textContent =
      (est ? "Projects and the offline map use " + megabytes(est.usage || 0) + " of this browser's storage. " : "") +
      (kept ? "The browser keeps them even when space runs low." : "Without permission, the browser may clear them when space runs low.");
    persist.hidden = !navigator.storage?.persist || kept;
  }
  persist.onclick = act(async () => {
    const ok = await navigator.storage.persist();
    app.notify(ok ? "This browser will keep your projects." : "The browser did not allow it. It may ask again after you use rumb more, or after you install it.");
  });
  const stop = a.listen((m) => m.type !== "local" && $("dialog").open && document.body.contains(list) && render().catch(() => {}));
  $("dialog").addEventListener("close", stop, { once: true });

  $("dialog-content").replaceChildren(
    h(
      "div",
      { class: "dialog-body projects" },
      h("h2", { text: "Projects on this device" }),
      h("p", { class: "subtle", text: "rumb keeps your work in this browser as you go. Save a project file (.rumb) to move it to another device or share it." }),
      h("div", { class: "dialog-actions start" }, h("button", { class: "primary", id: "projects-new", text: "New project", onclick: act(async () => {
        await app.perform(null, () => a.newProject());
        $("dialog").close();
      }) })),
      list,
      h("h3", { text: "Trash" }),
      trash,
      usage,
      h("div", { class: "dialog-actions start" }, persist, reset),
    ),
  );
  await render();
  $("dialog").showModal();
}

export async function openVersions(app) {
  const a = await autosave(app);
  if (!a.project) {
    app.notify("This project has no versions yet: change something and it is kept.");
    return;
  }
  await a.save();
  const versions = await a.store.versions(a.project.id);
  const list = h(
    "ul",
    { class: "project-list", id: "versions-list" },
    versions.map((v, i) =>
      h(
        "li",
        { "data-version": v.id },
        h("div", { class: "project-main" }, h("span", { text: when(v.createdAt) + (i === 0 ? " (latest)" : "") }), h("span", { class: "subtle", text: [v.label, layerCount(v.head)].filter(Boolean).join(" · ") })),
        h("div", { class: "project-actions" }, h("button", {
          class: "iconbtn-text",
          "data-version-restore": v.id,
          text: "Restore",
          onclick: () =>
            app.perform(null, async () => {
              await a.restoreVersion(v.id);
              $("dialog").close();
            }),
        })),
      ),
    ),
  );
  $("dialog-content").replaceChildren(
    h(
      "div",
      { class: "dialog-body projects" },
      h("h2", { text: "Version history: " + a.project.name }),
      h("p", { class: "subtle", text: "A version is kept before a layer is added or removed, and every few minutes while you work (the latest " + HISTORY_LIMIT + "). Restoring one keeps a version of the project as it is now." }),
      list,
    ),
  );
  $("dialog").showModal();
}
