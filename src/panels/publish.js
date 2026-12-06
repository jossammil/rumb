// Project ▸ Publish a map: a viewer link (rumb with only the map, its legend,
// layers and popups; core/viewer.js) and the code to embed it in another
// page. Like a share link, the map travels after the #, so nothing is
// uploaded; layers that stay on this device go in a web map package instead
// (src/publish/: a folder of files with its own small viewer, saved as a zip).
import { EMBED_SIZE, embedCode, viewerUrl } from "../core/viewer.js";
import { number, plural } from "../catalog/format.js";
import { $, fill, h, report, saveBlob } from "../ui/dom.js";

export function createPublish(app) {
  // The dialog's choices last while the app is open; the default title follows
  // the current map until the reader edits it.
  const choice = { legend: true, layers: true, width: 800, height: 600, title: "", customTitle: false };

  async function open() {
    const share = await app.loadShare();
    const { text, trimmed, local } = await share.current();
    if (!choice.customTitle) choice.title = $("map-title").textContent.trim() || "Map";

    const link = h("input", { id: "publish-link", type: "text", readonly: true, "aria-label": "Viewer link" });
    const code = h("textarea", { id: "publish-embed", readonly: true, rows: 3, "aria-label": "Embed code" });
    const preview = h("a", { id: "publish-preview", target: "_blank", rel: "noopener", text: "Open the viewer ↗" });
    const region = app.catalog.region.id === app.catalog.index.default ? undefined : app.catalog.region.id;
    const update = () => {
      const url = viewerUrl(location.href, text, { ...choice, region });
      link.value = url;
      preview.href = url;
      code.value = embedCode(url, choice);
    };
    const copy = (field, what) => async () => {
      field.select();
      try {
        await navigator.clipboard.writeText(field.value);
        app.notify(what + " copied.");
      } catch {
        document.execCommand?.("copy");
      }
    };
    const check = (key, label) =>
      h(
        "label",
        { class: "check" },
        h("input", {
          type: "checkbox",
          id: "publish-" + key,
          checked: choice[key],
          onchange: (e) => {
            choice[key] = e.target.checked;
            update();
          },
        }),
        " " + label,
      );
    const size = (key, label) =>
      h(
        "label",
        null,
        label + " ",
        h("input", {
          type: "number",
          id: "publish-" + key,
          min: EMBED_SIZE.min,
          max: EMBED_SIZE.max,
          step: 10,
          value: choice[key],
          oninput: (e) => {
            const n = Number(e.target.value);
            if (n >= EMBED_SIZE.min && n <= EMBED_SIZE.max) choice[key] = n;
            update();
          },
        }),
        " px",
      );
    update();

    $("dialog-content").replaceChildren(
      h(
        "div",
        { class: "dialog-body share publish" },
        h("h2", { text: "Publish this map" }),
        h("p", { text: "A viewer shows the map alone: its title, legend, layers and popups, with nothing to edit." }),
        h("h3", { text: "Viewer link" }),
        link,
        h(
          "div",
          { class: "publish-row" },
          h("button", { class: "small-btn", id: "publish-copy-link", text: "Copy link", onclick: copy(link, "Viewer link") }),
          preview,
        ),
        h("div", { class: "publish-options" }, check("legend", "Show the legend"), check("layers", "Show the layer list")),
        h("h3", { text: "Embed in a page" }),
        h(
          "div",
          { class: "publish-options" },
          size("width", "Width"),
          size("height", "Height"),
          h(
            "label",
            { class: "publish-title" },
            "Title ",
            h("input", {
              type: "text",
              id: "publish-title",
              value: choice.title,
              "aria-describedby": "publish-title-note",
              oninput: (e) => {
                choice.title = e.target.value;
                choice.customTitle = choice.title.trim() !== "";
                update();
              },
            }),
          ),
        ),
        h("p", { class: "subtle", id: "publish-title-note", text: "The title is what screen readers announce for the embedded map." }),
        code,
        h("button", { class: "small-btn", id: "publish-copy-embed", text: "Copy code", onclick: copy(code, "Embed code") }),
        h("p", {
          class: "subtle",
          text: "The map travels in the part of the link after #, which browsers never send to a server, and the viewer loads rumb from this site. Nothing is uploaded.",
        }),
        local &&
          h("p", {
            class: "warn",
            id: "publish-local",
            text: "Imported files, edited layers and SQL stay on this device and are not in the link. A web map package carries them.",
          }),
        trimmed.length > 0 && h("p", { class: "subtle", text: "Shortened to fit: part of the " + trimmed.join(" and ") + " was left out." }),
        h("h3", { text: "Web map package" }),
        h("p", {
          text: "The map as a folder of files that any web server can host, GitHub Pages for one, with its own small viewer: every layer's features, imported and edited ones too, its legend and popups.",
        }),
        packageArea(),
      ),
    );
    $("dialog").showModal();
    link.select();
  }

  /** The package part of the dialog: make it, see its size and what it holds, save it. */
  function packageArea() {
    const area = h("div", { id: "publish-package" });
    const failed = (e) => {
      report(e);
      fill(area, h("p", { class: "warn", text: "The package could not be made: " + e.message }), makeButton());
    };
    const makeButton = () => h("button", { class: "small-btn", id: "publish-make", text: "Make a package…", onclick: () => make().catch(failed) });
    async function make() {
      const status = h("p", { class: "subtle", role: "status", text: "Making the package…" });
      fill(area, status);
      const { makePackage, zipPackage } = await import("../publish/build.js");
      const pkg = await makePackage(app, { progress: (text) => (status.textContent = text) });
      const mb = pkg.bytes / 1e6;
      fill(
        area,
        h("p", {
          id: "publish-size",
          text: (mb < 0.1 ? "Under 0.1" : number(mb, 1)) + " MB in " + plural(pkg.entries.length, "file") + ", before zipping. Layers: " + (pkg.layers.join(", ") || "none") + ".",
        }),
        pkg.large && h("p", { class: "warn", id: "publish-large", text: "This is a large package. GitHub refuses files over 100 MB, and some hosts limit a site's size; the layers with the most features take the most room." }),
        pkg.left.length > 0 && h("p", { class: "subtle", id: "publish-left", text: "Left out: " + pkg.left.join(", ") + "." }),
        pkg.links.length > 0 && h("p", { class: "subtle", text: "Loaded from other sites when the map opens: " + pkg.links.join(", ") + "." }),
        h(
          "div",
          { class: "publish-row" },
          h("button", {
            class: "small-btn",
            id: "publish-save",
            text: "Save " + pkg.name + ".zip",
            onclick: async (e) => {
              e.target.disabled = true;
              try {
                saveBlob(await zipPackage(pkg), pkg.name + ".zip");
              } catch (err) {
                report(err);
                app.notify("The package could not be saved: " + err.message, true);
              } finally {
                e.target.disabled = false;
              }
            },
          }),
          h("button", { class: "plain-btn", text: "Make it again", onclick: () => make().catch(failed) }),
        ),
        h("p", { class: "subtle", text: "README.txt in the zip says how to put it on the web." }),
      );
    }
    fill(area, makeButton());
    return area;
  }

  return { open };
}
