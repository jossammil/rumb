// Project ▸ Publish a map: a viewer link (rumb with only the map, its legend,
// layers and popups; core/viewer.js) and the code to embed it in another
// page. Like a share link, the map travels after the #, so nothing is
// uploaded; layers that stay on this device go in a web map package instead.
import { EMBED_SIZE, embedCode, viewerUrl } from "../core/viewer.js";
import { $, h } from "../ui/dom.js";

export function createPublish(app) {
  // The dialog's choices last while the app is open.
  const choice = { legend: true, layers: true, width: 800, height: 600, title: "" };

  async function open() {
    const share = await app.loadShare();
    const { text, trimmed, local } = await share.current();
    if (!choice.title) choice.title = $("map-title").textContent.trim() || "Map";

    const link = h("input", { id: "publish-link", type: "text", readonly: true, "aria-label": "Viewer link" });
    const code = h("textarea", { id: "publish-embed", readonly: true, rows: 3, "aria-label": "Embed code" });
    const preview = h("a", { id: "publish-preview", target: "_blank", rel: "noopener", text: "Open the viewer ↗" });
    const update = () => {
      const url = viewerUrl(location.href, text, choice);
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
      ),
    );
    $("dialog").showModal();
    link.select();
  }

  return { open };
}
