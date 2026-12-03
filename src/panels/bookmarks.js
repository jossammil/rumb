// Bookmarks…: the project's named views, to go to, rename or delete, and a
// button that bookmarks the view on screen (core/bookmarks.js).
import { addBookmark, removeBookmark, renameBookmark } from "../core/bookmarks.js";
import { $, h, icon } from "../ui/dom.js";

/** The map's view now, as a bookmark stores it. */
export function currentView(app) {
  const { map } = app.atlas;
  return { center: map.getCenter().toArray(), zoom: map.getZoom(), bearing: map.getBearing(), pitch: map.getPitch() };
}

export function goToBookmark(app, b) {
  if (app.state.view !== "map" && app.state.view !== "compare") app.setView("map");
  app.atlas.map.flyTo({ center: b.center, zoom: b.zoom, bearing: b.bearing, pitch: b.pitch });
}

/** Bookmarks the view on screen; returns the new bookmark. */
export function bookmarkView(app, name) {
  const list = addBookmark(app.state.bookmarks, currentView(app), name);
  app.store.set({ bookmarks: list });
  return list.at(-1);
}

export function openBookmarks(app) {
  const body = h("div", { class: "dialog-body bookmarks" });
  const set = (list) => {
    app.store.set({ bookmarks: list });
    render();
  };
  function render() {
    const list = app.state.bookmarks;
    body.replaceChildren(
      h("h2", { text: "Bookmarks" }),
      h("p", { text: "Named views of the map. They are saved with the project." }),
      list.length
        ? h(
            "ol",
            { class: "bookmark-list" },
            list.map((b) =>
              h(
                "li",
                null,
                h("input", {
                  value: b.name,
                  "aria-label": "Name of " + b.name,
                  onchange: (e) => set(renameBookmark(app.state.bookmarks, b.id, e.target.value)),
                }),
                h("button", {
                  class: "small-btn",
                  text: "Go",
                  onclick: () => {
                    $("dialog").close();
                    goToBookmark(app, b);
                  },
                }),
                h("button", { class: "iconbtn", "aria-label": "Delete " + b.name, title: "Delete", onclick: () => set(removeBookmark(app.state.bookmarks, b.id)) }, icon("close", 16)),
              ),
            ),
          )
        : h("p", { class: "subtle", text: "No bookmarks yet." }),
      h(
        "div",
        { class: "actions" },
        h("button", {
          class: "primary",
          id: "bookmark-add",
          text: "Bookmark this view",
          onclick: () => {
            bookmarkView(app);
            render();
            body.querySelector(".bookmark-list li:last-child input")?.select();
          },
        }),
      ),
    );
  }
  render();
  $("dialog-content").replaceChildren(body);
  $("dialog").showModal();
}
