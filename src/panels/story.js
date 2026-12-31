// The Story panel: a story's scenes in order (each a view of the map with
// its layers and looks, or a title card), with text for the audience and
// notes for the presenter, how each is reached and when it moves on. Add
// the map as it is now as a scene, update a scene from the map, go to a
// scene to change it, drag scenes into order. Stories live in the project
// (state.stories, story/core/model.js); a scene's map is kept by
// story/capture.js. Loaded the first time the panel shows.
import {
  addScene,
  ADVANCES,
  AUDIO_MAX,
  createStory,
  duplicateScene,
  freshId,
  HTML_MAX,
  IMAGE_MAX,
  isAudioSource,
  isImageSource,
  isVideoSource,
  LAYOUTS,
  LIMITS,
  makeScene,
  moveScene,
  removeScene,
  sceneLabel,
  TRANSITIONS,
  updateScene,
  updateStory,
  VIDEO_MAX,
} from "../story/core/model.js";
import { ANNOTATION_COLORS, ANNOTATION_KINDS, ANNOTATION_STYLES, MAX_ANNOTATIONS } from "../story/core/annotations.js";
import {
  CAPTIONS_MAX,
  deleteCue,
  formatTimestamp,
  formatVtt,
  mergeCueWithNext,
  parseSubtitles,
  parseTimestamp,
  splitCue,
  updateCue,
} from "../story/core/captions.js";
import { extractExcalidrawFrames, svgToDataUrl } from "../story/core/sketch.js";
import { parseDelimited, tableFromObjects } from "../story/core/table.js";
import { applyScene, captureScene, knownLayer, missingLayers } from "../story/capture.js";
import { number, plural } from "../catalog/format.js";
import { $, fill, h, icon, options, report, saveBlob, toast } from "../ui/dom.js";
import { openMenu } from "../ui/menu.js";

/** What the inspector calls a scene that is not a map, after its number. */
const kindNote = (stage) =>
  stage.type === "title"
    ? " · title card"
    : stage.type === "text"
      ? stage.stat
        ? " · big number"
        : " · slide"
      : stage.type === "video"
        ? " · video"
        : stage.type === "table"
          ? " · table" + (stage.source ? " from " + stage.source : "")
          : stage.type === "sketch"
            ? " · sketch" + (stage.source ? " from " + stage.source : "")
            : stage.type === "html"
              ? " · HTML output" + (stage.source ? " from " + stage.source : "")
              : stage.type === "image"
                ? " · picture" + (stage.source ? " from " + stage.source : "")
                : "";
const TEXT_LABEL = {
  title: "Subtitle and text",
  text: "Slide text",
  image: "Text beside the picture",
  sketch: "Text beside the sketch",
  table: "Text beside the table",
  html: "Text beside the output",
  video: "Text beside the video",
  map: "Text beside the map",
};

export function createStoryPanel(app) {
  const mount = $("story-panel");
  let storyId = null,
    sceneId = null,
    activeRec = null,
    cueEditorOpen = false,
    // Our own edits re-render on purpose (or not at all, while typing); undo and opening a project re-render here.
    own = false;

  const stories = () => app.state.stories || [];
  const story = () => stories().find((s) => s.id === storyId) || stories()[0] || null;
  const sceneOf = (st = story()) => st?.scenes.find((s) => s.id === sceneId) || st?.scenes[0] || null;

  /** Puts a changed story in the project: one undo step, unless `typing`. */
  function commit(next, { typing = false, rerender = !typing } = {}) {
    if (!typing) app.autosave?.checkpoint();
    storyId = next.id;
    own = true;
    try {
      const list = stories();
      app.store.set({ stories: list.some((s) => s.id === next.id) ? list.map((s) => (s.id === next.id ? next : s)) : [...list, next] });
    } finally {
      own = false;
    }
    if (rerender) render();
  }
  app.store.subscribe((state, changed) => {
    if (changed.has("stories") && !own) render();
  });

  /** The map's title, for a new story's or scene's name. */
  const mapTitle = () => $("map-title")?.textContent.trim() || app.layer()?.name || "";

  /** A new story named after the map; it joins the project with its first change (commit). */
  function freshStory() {
    sceneId = null;
    return createStory(stories(), { title: mapTitle(), subtitle: $("map-subtitle")?.textContent.trim() || "" }).story;
  }

  /** Adds the map as it is now as a scene after the selected one (a new story when there is none). */
  function addFromMap() {
    const st = story() || freshStory();
    const scene = makeScene(st, { title: mapTitle(), ...captureScene(app) });
    commit(addScene(st, scene, st.scenes.length ? sceneOf(st)?.id : null), { rerender: false });
    sceneId = scene.id;
    render();
    app.notify("Added scene " + (story().scenes.findIndex((s) => s.id === scene.id) + 1) + " to “" + story().title + "”.");
    return scene;
  }

  function addTitle() {
    const st = story() || freshStory();
    const scene = makeScene(st, { title: st.title, narrative: st.subtitle, stage: { type: "title" }, transition: { kind: "fade" } });
    commit(addScene(st, scene, st.scenes.length ? sceneOf(st)?.id : null), { rerender: false });
    sceneId = scene.id;
    render();
  }

  function addTextSlide() {
    const st = story() || freshStory();
    const scene = makeScene(st, { title: "New slide", narrative: "", stage: { type: "text", align: "left" }, transition: { kind: "fade" } });
    commit(addScene(st, scene, st.scenes.length ? sceneOf(st)?.id : null), { rerender: false });
    sceneId = scene.id;
    render();
  }

  function addStatSlide() {
    const st = story() || freshStory();
    const scene = makeScene(st, { title: "", narrative: "", stage: { type: "text", align: "center", stat: { value: "1 in 4", label: "" } }, transition: { kind: "fade" } });
    commit(addScene(st, scene, st.scenes.length ? sceneOf(st)?.id : null), { rerender: false });
    sceneId = scene.id;
    render();
    const box = mount.querySelector("#story-stat-value");
    box?.focus();
    box?.select();
  }

  function pickMedia(kind) {
    const input = h("input", {
      type: "file",
      accept: kind === "video" ? "video/mp4,video/webm,video/quicktime" : "image/png,image/jpeg,image/webp,image/svg+xml",
    });
    input.onchange = () => {
      const file = input.files?.[0];
      if (!file) return;
      const limit = kind === "video" ? VIDEO_MAX : IMAGE_MAX;
      if (file.size > limit * 0.75) {
        app.notify(`That ${kind} is too large (max ~${Math.round((limit * 0.75) / 1024 / 1024)} MB).`, true);
        return;
      }
      const reader = new FileReader();
      reader.onload = () => {
        const src = String(reader.result || "");
        if (kind === "image" && !isImageSource(src)) return app.notify("Choose a PNG, JPEG, WebP or SVG image.", true);
        if (kind === "video" && !isVideoSource(src)) return app.notify("Choose an MP4 or WebM video clip.", true);
        const st = story() || freshStory();
        const name = file.name.replace(/\.[^.]+$/, "");
        const stage = kind === "video" ? { type: "video", src, alt: name, muted: false, loop: false, autoplay: false } : { type: "image", src, alt: name, source: "" };
        const scene = makeScene(st, { title: name, narrative: "", stage, transition: { kind: "fade" } });
        commit(addScene(st, scene, st.scenes.length ? sceneOf(st)?.id : null), { rerender: false });
        sceneId = scene.id;
        render();
      };
      reader.readAsDataURL(file);
    };
    input.click();
  }

  function pickTable() {
    const input = h("input", { type: "file", accept: ".csv,.tsv,text/csv,text/tab-separated-values,text/plain" });
    input.onchange = async () => {
      const file = input.files?.[0];
      if (!file) return;
      const text = await file.text();
      const parsed = parseDelimited(text);
      if (!parsed.columns.length) return app.notify("Could not read any columns from that table.", true);
      const st = story() || freshStory();
      const name = file.name.replace(/\.[^.]+$/, "");
      const scene = makeScene(st, {
        title: name,
        narrative: "",
        stage: { type: "table", columns: parsed.columns, rows: parsed.rows, caption: name, source: "CSV" },
        transition: { kind: "fade" },
      });
      commit(addScene(st, scene, st.scenes.length ? sceneOf(st)?.id : null), { rerender: false });
      sceneId = scene.id;
      render();
      app.notify(`Added table “${name}” (${parsed.rows.length} rows).`);
    };
    input.click();
  }

  function addTableFromLayer() {
    const layer = app.layer();
    const features = layer?.collection?.features;
    if (!features?.length) return app.notify("No loaded vector layer features to snapshot into a table.", true);
    const objs = features.slice(0, 500).map((f) => f.properties || {});
    const parsed = tableFromObjects(objs);
    if (!parsed.columns.length) return app.notify("The active layer has no attribute columns.", true);
    const st = story() || freshStory();
    const name = layer.name || "Layer table";
    const scene = makeScene(st, {
      title: name,
      narrative: "",
      stage: { type: "table", columns: parsed.columns, rows: parsed.rows, caption: name, source: "Layer" },
      transition: { kind: "fade" },
    });
    commit(addScene(st, scene, st.scenes.length ? sceneOf(st)?.id : null), { rerender: false });
    sceneId = scene.id;
    render();
    app.notify(`Added table from “${name}” (${parsed.rows.length} rows).`);
  }

  function pickSketch() {
    const input = h("input", { type: "file", accept: ".excalidraw,.json,.svg,image/svg+xml,application/json" });
    input.onchange = async () => {
      const file = input.files?.[0];
      if (!file) return;
      const rawText = await file.text();
      const baseName = file.name.replace(/\.[^.]+$/, "");
      let scenesToAdd = [];
      if (/\.svg$/i.test(file.name) || /^\s*<svg[\s>]/i.test(rawText)) {
        const src = svgToDataUrl(rawText);
        if (src && isImageSource(src)) scenesToAdd = [{ title: baseName, src, source: "SVG" }];
      } else {
        try {
          const parsed = JSON.parse(rawText);
          scenesToAdd = extractExcalidrawFrames(parsed, baseName).map((f) => ({ ...f, source: "Scratchy" }));
        } catch {
          return app.notify("Choose a valid .excalidraw, Scratchy JSON, or .svg file.", true);
        }
      }
      if (!scenesToAdd.length) return app.notify("That sketch file did not contain any drawable elements.", true);
      let st = story() || freshStory();
      let after = st.scenes.length ? sceneOf(st)?.id : null;
      let lastId = null;
      for (const item of scenesToAdd) {
        const sc = makeScene(st, {
          title: item.title,
          narrative: "",
          stage: { type: "sketch", src: item.src, alt: item.title, source: item.source },
          transition: { kind: "fade" },
        });
        st = addScene(st, sc, after);
        after = sc.id;
        lastId = sc.id;
      }
      commit(st, { rerender: false });
      sceneId = lastId;
      render();
      app.notify(scenesToAdd.length > 1 ? `Imported ${scenesToAdd.length} sketch frames as scenes.` : `Added sketch “${scenesToAdd[0].title}”.`);
    };
    input.click();
  }

  function pickHtml() {
    const input = h("input", { type: "file", accept: ".html,.htm,text/html" });
    input.onchange = async () => {
      const file = input.files?.[0];
      if (!file) return;
      const html = await file.text();
      if (!html.trim() || html.length > HTML_MAX) return app.notify("Choose an HTML file up to 2 MB.", true);
      const st = story() || freshStory();
      const name = file.name.replace(/\.[^.]+$/, "");
      const scene = makeScene(st, {
        title: name,
        narrative: "",
        stage: { type: "html", html, alt: name, source: "HTML" },
        transition: { kind: "fade" },
      });
      commit(addScene(st, scene, st.scenes.length ? sceneOf(st)?.id : null), { rerender: false });
      sceneId = scene.id;
      render();
      app.notify(`Added HTML output “${name}”.`);
    };
    input.click();
  }

  async function goTo(scene) {
    if (scene.stage.type !== "map") return;
    app.autosave?.checkpoint();
    const missing = await applyScene(app, scene, { kind: "ease", ms: 900 });
    if (missing.length) app.notify("This scene's map had layers the project no longer has: " + missing.join(", ") + ".");
  }

  function updateFromMap(scene) {
    const st = story();
    commit(updateScene(st, scene.id, captureScene(app)));
    app.notify("Updated “" + sceneLabel(scene, st.scenes.indexOf(scene)) + "” from the map.");
  }

  function remove(scene) {
    const st = story(),
      before = stories();
    const i = st.scenes.indexOf(scene);
    commit(removeScene(st, scene.id), { rerender: false });
    sceneId = st.scenes[i + 1]?.id || st.scenes[i - 1]?.id || null;
    render();
    toast("Deleted " + sceneLabel(scene, i), { action: () => app.store.set({ stories: before }), label: "Undo" });
  }

  function move(scene, to) {
    const st = story();
    if (to < 0 || to >= st.scenes.length || st.scenes[to].id === scene.id) return;
    commit(moveScene(st, scene.id, to), { rerender: false });
    sceneId = scene.id;
    render();
    mount.querySelector(`.story-scene[data-scene="${scene.id}"] .story-scene-pick`)?.focus();
  }

  function removeStory(st) {
    const before = stories();
    app.autosave?.checkpoint();
    own = true;
    try {
      app.store.set({ stories: stories().filter((s) => s.id !== st.id) });
    } finally {
      own = false;
    }
    storyId = null;
    sceneId = null;
    render();
    toast("Deleted the story “" + st.title + "”", { action: () => app.store.set({ stories: before }), label: "Undo" });
  }

  // ---- Drawing ---------------------------------------------------------------------
  function render() {
    const st = story();
    if (!st) return fill(mount, emptyState());
    storyId = st.id;
    const sc = sceneOf(st);
    sceneId = sc?.id || null;
    fill(mount, bar(st), sceneList(st, sc), addRow(st), sc ? inspector(st, sc) : h("p", { class: "subtle story-note", text: "Add the map as it is now as the first scene." }), storyDetails(st));
  }

  function emptyState() {
    return h(
      "div",
      { class: "story-empty", id: "story-empty" },
      h("h3", { text: "Tell a story with the map" }),
      h("p", {
        class: "subtle",
        text: "A story is a sequence of scenes. Each scene keeps a view of the map with its layers and looks, and text to show beside it. Present it as a tour, scene by scene.",
      }),
      h("button", { class: "primary", id: "story-start", type: "button", text: "Start a story from this map", onclick: () => addFromMap() }),
    );
  }

  function bar(st) {
    const pick = h(
      "select",
      {
        id: "story-pick",
        "aria-label": "Story",
        onchange: (e) => {
          storyId = e.target.value;
          sceneId = null;
          render();
        },
      },
      options(stories().map((s) => [s.id, s.title]), st.id),
    );
    const more = h("button", { class: "iconbtn", id: "story-more", type: "button", "aria-haspopup": "menu", title: "Stories", "aria-label": "Stories" }, icon("more", 16));
    more.onclick = () =>
      openMenu(
        more,
        [
          {
            label: "New story",
            action: () => {
              commit(freshStory());
              $("story-details").open = true;
              $("story-title")?.select();
            },
          },
          { label: "Export story…", disabled: !st.scenes.length, action: () => openExportDialog(st) },
          { label: "Delete this story…", action: () => confirm("Delete the story “" + st.title + "” and its " + st.scenes.length + " scenes?") && removeStory(st) },
        ],
        { label: "Stories" },
      );
    const present = h(
      "button",
      { class: "primary story-present", id: "story-present", type: "button", title: "Present the story from the start (F for full screen, Esc to end)", disabled: !st.scenes.length, onclick: () => app.story.present(st.id).catch(report) },
      icon("present", 16),
      "Present",
    );
    const expBtn = h(
      "button",
      { class: "small-btn", id: "story-export", type: "button", title: "Export this story as a standalone HTML file", disabled: !st.scenes.length, onclick: () => openExportDialog(st) },
      icon("download", 14),
      "Export…",
    );
    return h("div", { class: "story-bar" }, pick, present, expBtn, more);
  }

  function thumbOf(scene, missing) {
    if (scene.stage.type === "title") return h("span", { class: "story-thumb title", "aria-hidden": "true" }, h("span", { text: scene.title || "Title" }));
    if (scene.stage.type === "text") return h("span", { class: "story-thumb title", "aria-hidden": "true" }, h("span", { text: scene.stage.stat?.value || scene.title || "Slide" }));
    if (scene.stage.type === "table") return h("span", { class: "story-thumb title", "aria-hidden": "true" }, h("span", { text: scene.stage.columns?.length ? `${scene.stage.rows.length}×${scene.stage.columns.length}` : "Table" }));
    if (scene.stage.type === "html") return h("span", { class: "story-thumb title", "aria-hidden": "true" }, h("span", { text: "HTML" }));
    if (scene.stage.type === "video") return h("span", { class: "story-thumb", "aria-hidden": "true" }, icon("play", 20));
    if (scene.stage.type === "image" || scene.stage.type === "sketch")
      return h("span", { class: "story-thumb picture", "aria-hidden": "true" }, h("img", { src: scene.stage.src, alt: "", width: 96, height: 60, loading: "lazy" }));
    return h(
      "span",
      { class: "story-thumb", "aria-hidden": "true" },
      scene.thumb ? h("img", { src: scene.thumb, alt: "", width: 96, height: 60, loading: "lazy" }) : icon("map", 22),
      missing.length > 0 && h("span", { class: "story-missing", title: "Layers no longer in the project: " + missing.join(", ") }, icon("eye-off", 12)),
    );
  }

  function sceneList(st, current) {
    const isKnown = knownLayer(app);
    const list = h("ol", { class: "story-scenes", id: "story-scenes", "aria-label": "Scenes" });
    let dragged = null;
    st.scenes.forEach((scene, i) => {
      const missing = scene.stage.type === "map" ? missingLayers(scene.stage.snapshot, isKnown) : [];
      const pickBtn = h(
        "button",
        {
          class: "story-scene-pick",
          type: "button",
          "aria-current": scene.id === current.id ? "true" : null,
          title: "Double-click to go to this scene on the map. Alt+↑ and Alt+↓ move it.",
          onclick: () => {
            sceneId = scene.id;
            render();
            mount.querySelector(`.story-scene[data-scene="${scene.id}"] .story-scene-pick`)?.focus();
          },
          ondblclick: () => goTo(scene).catch(report),
          onkeydown: (e) => {
            const arrow = e.key === "ArrowUp" || e.key === "ArrowDown";
            if (!(arrow || e.key === "Delete") || e.ctrlKey || e.metaKey) return;
            // The list's keys are its own: not the map's, nor an edit session's Delete.
            e.preventDefault();
            e.stopPropagation();
            const to = i + (e.key === "ArrowUp" ? -1 : 1);
            if (e.key === "Delete") remove(scene);
            else if (e.altKey) move(scene, to);
            else if (st.scenes[to]) {
              sceneId = st.scenes[to].id;
              render();
              mount.querySelector(`.story-scene[data-scene="${sceneId}"] .story-scene-pick`)?.focus();
            }
          },
        },
        thumbOf(scene, missing),
        h("span", { class: "story-scene-name" }, h("span", { class: "story-scene-n", text: i + 1 + "" }), h("span", { class: "story-scene-label", text: sceneLabel(scene, i) })),
      );
      const menuBtn = h("button", { class: "iconbtn story-scene-more", type: "button", "aria-haspopup": "menu", "aria-label": "Scene " + (i + 1) + " actions", title: "Scene actions" }, icon("more", 16));
      menuBtn.onclick = () =>
        openMenu(
          menuBtn,
          [
            { label: "Go to this scene on the map", disabled: scene.stage.type !== "map", action: () => goTo(scene).catch(report) },
            { label: "Update from the map", disabled: scene.stage.type !== "map", action: () => updateFromMap(scene) },
            { label: "Present from here", action: () => app.story.present(st.id, scene.id).catch(report) },
            { label: "Duplicate", action: () => commit(duplicateScene(story(), scene.id)) },
            { label: "Move up", disabled: i === 0, action: () => move(scene, i - 1) },
            { label: "Move down", disabled: i === st.scenes.length - 1, action: () => move(scene, i + 1) },
            { label: "Delete", action: () => remove(scene) },
          ],
          { label: "Scene actions" },
        );
      const li = h("li", { class: "story-scene" + (scene.id === current.id ? " current" : ""), dataset: { scene: scene.id }, draggable: "true" }, pickBtn, menuBtn);
      li.addEventListener("dragstart", (e) => {
        dragged = scene;
        e.dataTransfer.effectAllowed = "move";
        e.dataTransfer.setData("text/plain", scene.id);
        li.classList.add("dragging");
      });
      li.addEventListener("dragend", () => li.classList.remove("dragging"));
      li.addEventListener("dragover", (e) => {
        if (!dragged) return;
        e.preventDefault();
        const r = li.getBoundingClientRect();
        li.classList.toggle("drop-before", e.clientY < r.top + r.height / 2);
        li.classList.toggle("drop-after", e.clientY >= r.top + r.height / 2);
      });
      li.addEventListener("dragleave", () => li.classList.remove("drop-before", "drop-after"));
      li.addEventListener("drop", (e) => {
        e.preventDefault();
        if (!dragged || dragged.id === scene.id) return;
        const after = li.classList.contains("drop-after");
        const from = st.scenes.findIndex((s) => s.id === dragged.id);
        let to = i + (after ? 1 : 0);
        if (from < to) to--;
        const d = dragged;
        dragged = null;
        move(d, to);
      });
      list.append(li);
    });
    return list;
  }

  function addRow(st) {
    const moreAdd = h(
      "button",
      { class: "small-btn", id: "story-add-more", type: "button", "aria-haspopup": "menu", title: "Add a text slide, image or video scene" },
      icon("plus", 14),
      "Slide / media",
    );
    moreAdd.onclick = () =>
      openMenu(
        moreAdd,
        [
          { label: "Text slide (Markdown)", action: () => addTextSlide() },
          { label: "Big number slide", action: () => addStatSlide() },
          { label: "Image file (PNG, JPEG, WebP, SVG)…", action: () => pickMedia("image") },
          { label: "Video clip (MP4, WebM)…", action: () => pickMedia("video") },
          { label: "Table (CSV / TSV / Plank)…", action: () => pickTable() },
          { label: "Table from current map layer", action: () => addTableFromLayer() },
          { label: "Sketch (Scratchy / Excalidraw / SVG)…", action: () => pickSketch() },
          { label: "HTML / R output (.html)…", action: () => pickHtml() },
        ],
        { label: "Add scene" },
      );
    return h(
      "div",
      { class: "story-add" },
      h(
        "button",
        { class: "small-btn", id: "story-add-scene", type: "button", title: "Add the map as it is now as a scene after the selected one", onclick: () => addFromMap() },
        icon("plus", 14),
        "Scene from map",
      ),
      h("button", { class: "small-btn", id: "story-add-title", type: "button", title: "Add a title card", onclick: () => addTitle() }, icon("plus", 14), "Title card"),
      moreAdd,
      h("span", { class: "subtle story-count", text: st.scenes.length === 1 ? "1 scene" : st.scenes.length + " scenes" }),
    );
  }

  /** A text box whose typing changes the scene without drawing the panel again. */
  function field(id, label, value, onValue, { rows = 0, max, hint } = {}) {
    const input = rows
      ? h("textarea", { id, rows, maxlength: max, value, spellcheck: "true" })
      : h("input", { id, type: "text", maxlength: max, value, spellcheck: "true" });
    // h() sets a string as an attribute, which a textarea does not show: set the text itself.
    input.value = value || "";
    input.addEventListener("input", () => onValue(input.value));
    // A finished edit is an undo step of its own.
    input.addEventListener("change", () => app.autosave?.checkpoint());
    return h("label", { class: "story-field", for: id }, h("span", { text: label }), input, hint && h("span", { class: "subtle story-hint", text: hint }));
  }

  function inspector(st, sc) {
    const i = st.scenes.indexOf(sc);
    const set = (patch, opts) => commit(updateScene(story(), sc.id, patch), opts);
    const typed = (key) => (value) => {
      set({ [key]: value }, { typing: true });
      if (key === "title") {
        const row = mount.querySelector(`.story-scene[data-scene="${sc.id}"]`);
        const label = row?.querySelector(".story-scene-label"),
          card = row?.querySelector(".story-thumb.title span");
        if (label) label.textContent = sceneLabel({ ...sc, title: value.trim() }, i);
        if (card && !sc.stage.stat) card.textContent = value.trim() || "Title";
      }
    };
    // Read the story again: `sc` is the scene as it was when the panel was drawn.
    const typedStat = (key) => (value) => {
      const { stage } = sceneOf();
      set({ stage: { ...stage, stat: { ...stage.stat, [key]: value } } }, { typing: true });
      const row = mount.querySelector(`.story-scene[data-scene="${sc.id}"]`),
        label = row?.querySelector(".story-scene-label"),
        card = row?.querySelector(".story-thumb.title span");
      if (label) label.textContent = sceneLabel(sceneOf(), i);
      if (card) card.textContent = sceneOf().stage.stat.value || "Slide";
    };
    const ms = h("input", {
      id: "story-ms",
      type: "number",
      min: 0,
      max: LIMITS.ms,
      step: 100,
      value: sc.transition.ms,
      "aria-label": "Transition time in milliseconds",
      disabled: sc.transition.kind === "jump",
      onchange: (e) => set({ transition: { ...sc.transition, ms: Number(e.target.value) } }),
    });
    const secs = h("input", {
      id: "story-seconds",
      type: "number",
      min: 1,
      max: LIMITS.seconds,
      value: sc.advance.seconds,
      "aria-label": "Seconds before moving on",
      hidden: sc.advance.kind !== "timer",
      onchange: (e) => set({ advance: { ...sc.advance, seconds: Number(e.target.value) } }),
    });
    return h(
      "section",
      { class: "story-inspector", id: "story-inspector", "aria-label": "Scene " + (i + 1) },
      h("h3", { class: "story-inspector-head", text: "Scene " + (i + 1) + kindNote(sc.stage) }),
      field("story-scene-title", "Title", sc.title, typed("title"), { max: LIMITS.title }),
      field("story-scene-text", TEXT_LABEL[sc.stage.type] || TEXT_LABEL.map, sc.narrative, typed("narrative"), {
        rows: 6,
        max: LIMITS.text,
        hint: "Markdown: **bold**, *italic*, - lists, [links](https://…), # headings.",
      }),
      (sc.stage.type === "image" || sc.stage.type === "video" || sc.stage.type === "sketch" || sc.stage.type === "html") &&
        field(
          "story-scene-alt",
          sc.stage.type === "video" ? "Video description" : sc.stage.type === "sketch" ? "Sketch description" : sc.stage.type === "html" ? "Output description" : "Picture description",
          sc.stage.alt,
          (value) => set({ stage: { ...sc.stage, alt: value } }, { typing: true }),
          {
            rows: 2,
            max: LIMITS.alt,
            hint: "Screen readers read this in place of the media.",
          },
        ),
      sc.stage.type === "table" &&
        h(
          "div",
          { class: "story-field" },
          h("span", { class: "subtle", text: `Table: ${sc.stage.rows.length} rows × ${sc.stage.columns.length} columns` }),
          field("story-table-caption", "Table caption", sc.stage.caption || "", (value) => set({ stage: { ...sc.stage, caption: value } }, { typing: true }), { max: 240 }),
        ),
      sc.stage.stat && field("story-stat-value", "Number", sc.stage.stat.value, typedStat("value"), { max: LIMITS.statValue, hint: "Such as 24%, 1 in 4 or $41,000. Short ones are drawn largest." }),
      sc.stage.stat && field("story-stat-label", "What it counts", sc.stage.stat.label, typedStat("label"), { rows: 2, max: LIMITS.statLabel }),
      sc.stage.type === "text" &&
        h(
          "div",
          { class: "story-row" },
          h(
            "label",
            { for: "story-slide-align" },
            "Alignment ",
            h(
              "select",
              {
                id: "story-slide-align",
                onchange: (e) => set({ stage: { ...sceneOf().stage, align: e.target.value } }),
              },
              options([["left", "Left"], ["center", "Centered"]], sc.stage.align || "left"),
            ),
          ),
        ),
      sc.stage.type === "video" &&
        h(
          "div",
          { class: "story-row" },
          h("label", { class: "check" }, h("input", { type: "checkbox", checked: !!sc.stage.muted, onchange: (e) => set({ stage: { ...sc.stage, muted: e.target.checked } }) }), " Muted"),
          h("label", { class: "check" }, h("input", { type: "checkbox", checked: !!sc.stage.loop, onchange: (e) => set({ stage: { ...sc.stage, loop: e.target.checked } }) }), " Loop"),
          h("label", { class: "check" }, h("input", { type: "checkbox", checked: !!sc.stage.autoplay, onchange: (e) => set({ stage: { ...sc.stage, autoplay: e.target.checked } }) }), " Autoplay"),
        ),
      annotationsSection(sc, set),
      narrationSection(sc, set),
      field("story-scene-notes", "Presenter notes", sc.notes, typed("notes"), { rows: 3, max: LIMITS.notes, hint: "Only you see these while presenting. Exports leave them out unless you include them." }),
      h(
        "div",
        { class: "story-row" },
        h(
          "label",
          { for: "story-transition" },
          "Arrive by ",
          h(
            "select",
            {
              id: "story-transition",
              onchange: (e) => set({ transition: { kind: e.target.value, ms: TRANSITIONS[e.target.value].ms } }),
            },
            options(Object.entries(TRANSITIONS).map(([k, t]) => [k, t.label]), sc.transition.kind),
          ),
        ),
        ms,
        h("span", { class: "subtle", text: "ms" }),
      ),
      h(
        "div",
        { class: "story-row" },
        h(
          "label",
          { for: "story-advance" },
          "Move on ",
          h(
            "select",
            { id: "story-advance", onchange: (e) => set({ advance: { ...sc.advance, kind: e.target.value } }) },
            options(Object.entries(ADVANCES), sc.advance.kind),
          ),
        ),
        secs,
        !secs.hidden && h("span", { class: "subtle", text: "s" }),
      ),
      sc.stage.type === "map" &&
        h(
          "label",
          { class: "check story-lock", for: "story-scene-locked" },
          h("input", {
            id: "story-scene-locked",
            type: "checkbox",
            checked: !!sc.stage.locked,
            onchange: (e) => set({ stage: { ...sc.stage, locked: e.target.checked } }),
          }),
          " Lock map (prevent panning and zooming)",
        ),
      sc.stage.type === "map" &&
        h(
          "div",
          { class: "story-row story-actions" },
          h("button", { class: "small-btn", id: "story-go", type: "button", title: "Show this scene's map in the workstation, to change it", onclick: () => goTo(sc).catch(report) }, "Go to scene"),
          h("button", { class: "small-btn", id: "story-update", type: "button", title: "Keep the map as it is now for this scene", onclick: () => updateFromMap(sc) }, "Update from map"),
        ),
    );
  }

  function annotationsSection(sc, set) {
    const anns = sc.annotations || [];
    const kindSel = h("select", { id: "story-ann-kind", "aria-label": "Annotation type" }, options(Object.entries(ANNOTATION_KINDS), "callout"));
    const styleSel = h("select", { id: "story-ann-style", "aria-label": "Annotation style" }, options(Object.entries(ANNOTATION_STYLES), "clean"));
    const addAnn = () => {
      if (anns.length >= MAX_ANNOTATIONS) return app.notify("A scene holds up to " + MAX_ANNOTATIONS + " annotations.");
      const id = freshId("ann", anns.map((a) => a.id));
      const isMap = sc.stage.type === "map";
      const center = isMap ? app.atlas.map.getCenter().toArray() : null;
      const next = {
        id,
        kind: kindSel.value,
        style: styleSel.value,
        color: ANNOTATION_COLORS[0],
        text: kindSel.value === "callout" || kindSel.value === "label" ? "Note" : "",
        anchor: isMap ? "map" : "stage",
        x: 0.5,
        y: 0.5,
        ...(center ? { lngLat: center } : {}),
      };
      set({ annotations: [...anns, next] });
    };
    const updateAnn = (id, patch, opts) =>
      set({ annotations: (sceneOf()?.annotations || anns).map((a) => (a.id === id ? { ...a, ...patch } : a)) }, opts);
    const removeAnn = (id) => set({ annotations: anns.filter((a) => a.id !== id) });

    return h(
      "details",
      { class: "story-annotations", id: "story-annotations", open: anns.length > 0 },
      h("summary", { text: anns.length ? `Annotations (${anns.length})` : "Annotations" }),
      h(
        "div",
        { class: "story-row" },
        kindSel,
        styleSel,
        h("button", { class: "small-btn", id: "story-ann-add", type: "button", onclick: addAnn }, icon("plus", 14), "Add"),
      ),
      anns.length > 0 &&
        h(
          "ul",
          { class: "story-ann-list" },
          anns.map((a) => {
            const txt = h("input", {
              type: "text",
              class: "story-ann-text",
              placeholder: "Label text",
              maxlength: 300,
              value: a.text || "",
              "aria-label": "Annotation text",
              oninput: (e) => updateAnn(a.id, { text: e.target.value }, { typing: true }),
              onchange: () => app.autosave?.checkpoint(),
            });
            txt.value = a.text || "";
            return h(
              "li",
              { class: "story-ann-item", dataset: { ann: a.id } },
              h(
                "div",
                { class: "story-row" },
                h(
                  "select",
                  { "aria-label": "Type", onchange: (e) => updateAnn(a.id, { kind: e.target.value }) },
                  options(Object.entries(ANNOTATION_KINDS), a.kind),
                ),
                h(
                  "select",
                  { "aria-label": "Style", onchange: (e) => updateAnn(a.id, { style: e.target.value }) },
                  options(Object.entries(ANNOTATION_STYLES), a.style),
                ),
                h("input", {
                  type: "color",
                  class: "story-ann-color",
                  value: a.color,
                  "aria-label": "Color",
                  onchange: (e) => updateAnn(a.id, { color: e.target.value }),
                }),
                h("button", { class: "iconbtn", type: "button", title: "Remove annotation", "aria-label": "Remove annotation", onclick: () => removeAnn(a.id) }, icon("trash", 14)),
              ),
              txt,
              sc.stage.type === "map" &&
                h(
                  "div",
                  { class: "story-row" },
                  h(
                    "button",
                    {
                      class: "plain-btn",
                      type: "button",
                      title: "Pin this annotation to the current map center",
                      onclick: () => updateAnn(a.id, { anchor: "map", lngLat: app.atlas.map.getCenter().toArray() }),
                    },
                    a.anchor === "map" ? "Re-pin to map center" : "Pin to map center",
                  ),
                ),
            );
          }),
        ),
    );
  }

  function narrationSection(sc, set) {
    const rec = activeRec && activeRec.sceneId === sc.id ? activeRec : null;
    const startRec = async (mode) => {
      if (activeRec) {
        activeRec.handle.cancel();
        clearInterval(activeRec.timer);
        activeRec = null;
      }
      try {
        const [{ startRecording }, { startLiveCaptions }] = await Promise.all([import("../story/record.js"), import("../story/transcribe.js")]);
        const handle = await startRecording({ mode });
        const liveCap = mode === "voice" || mode === "webcam" ? startLiveCaptions() : null;
        const started = Date.now();
        activeRec = { sceneId: sc.id, mode, handle, liveCap, sec: 0, timer: 0 };
        render();
        activeRec.timer = setInterval(() => {
          if (!activeRec) return;
          activeRec.sec = Math.floor((Date.now() - started) / 1000);
          const el = mount.querySelector("#story-rec-status");
          if (el) el.textContent = `Recording ${mode}… ${String(Math.floor(activeRec.sec / 60)).padStart(2, "0")}:${String(activeRec.sec % 60).padStart(2, "0")}`;
        }, 500);
      } catch (err) {
        report(err);
      }
    };
    const stopRec = async () => {
      if (!activeRec) return;
      const current = activeRec;
      clearInterval(current.timer);
      activeRec = null;
      const autoVtt = current.liveCap ? current.liveCap.stop() : "";
      try {
        const res = await current.handle.stop();
        if (res?.dataUrl) {
          const patch = { narration: { kind: res.kind, src: res.dataUrl, duration: res.duration } };
          if (autoVtt && !sc.captions) patch.captions = autoVtt;
          set(patch);
          app.notify(
            "Saved " + current.mode + " narration (" + Math.round(res.duration) + " s)" + (autoVtt && !sc.captions ? " with auto-captions." : "."),
          );
        }
      } catch (err) {
        report(err);
      } finally {
        render();
      }
    };
    const cancelRec = () => {
      if (!activeRec) return;
      clearInterval(activeRec.timer);
      activeRec.liveCap?.stop();
      activeRec.handle.cancel();
      activeRec = null;
      render();
    };
    const uploadAudio = () => {
      const input = h("input", { type: "file", accept: "audio/mp4,audio/mpeg,audio/webm,audio/ogg,audio/wav,.m4a,.mp3,.wav,.ogg,.webm" });
      input.onchange = () => {
        const file = input.files?.[0];
        if (!file) return;
        if (file.size > AUDIO_MAX * 0.75) return app.notify("Audio file is too large (max ~18 MB).", true);
        const reader = new FileReader();
        reader.onload = () => {
          const src = String(reader.result || "");
          if (!isAudioSource(src)) return app.notify("Choose an MP4, M4A, MP3, WebM, Ogg or WAV audio file.", true);
          set({ narration: { kind: "audio", src } });
        };
        reader.readAsDataURL(file);
      };
      input.click();
    };
    const uploadVtt = () => {
      const input = h("input", { type: "file", accept: ".vtt,.srt,text/vtt,text/plain" });
      input.onchange = async () => {
        const file = input.files?.[0];
        if (!file) return;
        const text = await file.text();
        const parsed = parseSubtitles(text);
        const normalized = parsed.length ? formatVtt(parsed) : text;
        set({ captions: normalized.slice(0, CAPTIONS_MAX) });
      };
      input.click();
    };
    const downloadVtt = () => {
      if (!sc.captions) return;
      const vtt = sc.captions.trim().startsWith("WEBVTT") ? sc.captions : formatVtt(parseSubtitles(sc.captions));
      saveBlob(new Blob([vtt], { type: "text/vtt;charset=utf-8" }), (sc.title || sc.id) + ".vtt");
    };

    const cues = parseSubtitles(sc.captions || "");
    const commitCues = (nextCues) => set({ captions: formatVtt(nextCues) });
    const cueEditor =
      cueEditorOpen &&
      h(
        "div",
        { class: "story-cue-editor", id: "story-cue-editor" },
        cues.length
          ? h(
              "ol",
              { class: "story-cue-list" },
              cues.map((cue, idx) => {
                const startIn = h("input", {
                  type: "text",
                  class: "story-cue-time",
                  value: formatTimestamp(cue.start),
                  "aria-label": `Cue ${idx + 1} start`,
                  onchange: (e) => {
                    const t = parseTimestamp(e.target.value);
                    if (Number.isFinite(t)) commitCues(updateCue(cues, idx, { start: t }));
                  },
                });
                const endIn = h("input", {
                  type: "text",
                  class: "story-cue-time",
                  value: formatTimestamp(cue.end),
                  "aria-label": `Cue ${idx + 1} end`,
                  onchange: (e) => {
                    const t = parseTimestamp(e.target.value);
                    if (Number.isFinite(t)) commitCues(updateCue(cues, idx, { end: t }));
                  },
                });
                const txtIn = h("input", {
                  type: "text",
                  class: "story-cue-text",
                  value: cue.text,
                  "aria-label": `Cue ${idx + 1} text`,
                  onchange: (e) => commitCues(updateCue(cues, idx, { text: e.target.value })),
                });
                startIn.value = formatTimestamp(cue.start);
                endIn.value = formatTimestamp(cue.end);
                txtIn.value = cue.text;
                return h(
                  "li",
                  { class: "story-cue-item" },
                  h(
                    "div",
                    { class: "story-row" },
                    startIn,
                    h("span", { class: "subtle", text: "→" }),
                    endIn,
                    h("button", { class: "plain-btn", type: "button", text: "Split", onclick: () => commitCues(splitCue(cues, idx)) }),
                    idx < cues.length - 1 &&
                      h("button", { class: "plain-btn", type: "button", text: "Merge", onclick: () => commitCues(mergeCueWithNext(cues, idx)) }),
                    h("button", { class: "iconbtn", type: "button", title: "Delete cue", "aria-label": "Delete cue", onclick: () => commitCues(deleteCue(cues, idx)) }, icon("trash", 14)),
                  ),
                  txtIn,
                );
              }),
            )
          : h("p", { class: "subtle story-note", text: "No caption cues yet. Click + Add cue or upload a .vtt / .srt file." }),
        h(
          "div",
          { class: "story-row" },
          h("button", {
            class: "small-btn",
            id: "story-cue-add",
            type: "button",
            text: "+ Add cue",
            onclick: () => {
              const lastEnd = cues.length ? cues[cues.length - 1].end : 0;
              commitCues([...cues, { start: lastEnd, end: lastEnd + 3, text: "Caption text" }]);
            },
          }),
        ),
      );

    const preview =
      sc.narration?.src &&
      (sc.narration.kind === "video"
        ? h("video", { class: "story-nar-preview", controls: true, playsinline: true, src: sc.narration.src })
        : h("audio", { class: "story-nar-preview", controls: true, src: sc.narration.src }));

    const captionBox =
      !cueEditorOpen &&
      field("story-scene-captions", "Captions (WebVTT / SRT)", sc.captions || "", (value) => set({ captions: value }, { typing: true }), {
        rows: 4,
        max: CAPTIONS_MAX,
        hint: "Example: 00:00.000 --> 00:04.000 followed by caption text on the next line.",
      });

    return h(
      "details",
      { class: "story-narration", id: "story-narration", open: !!(sc.narration || sc.captions || rec || cueEditorOpen) },
      h("summary", { text: sc.narration ? "Narration & captions (recorded)" : "Narration & captions" }),
      rec
        ? h(
            "div",
            { class: "story-row story-rec-active" },
            h("span", { id: "story-rec-status", class: "story-rec-status", text: `Recording ${rec.mode}… 00:00` }),
            h("button", { class: "primary", id: "story-rec-stop", type: "button", text: "Stop & save", onclick: () => stopRec() }),
            h("button", { class: "plain-btn", type: "button", text: "Cancel", onclick: () => cancelRec() }),
          )
        : h(
            "div",
            { class: "story-row" },
            h("button", { class: "small-btn", id: "story-rec-voice", type: "button", text: "Record voice", onclick: () => startRec("voice") }),
            h("button", { class: "small-btn", id: "story-rec-webcam", type: "button", text: "Webcam", onclick: () => startRec("webcam") }),
            h("button", { class: "small-btn", id: "story-rec-screen", type: "button", text: "Screen", onclick: () => startRec("screen") }),
            h("button", { class: "plain-btn", id: "story-upload-audio", type: "button", text: "Upload audio…", onclick: () => uploadAudio() }),
          ),
      preview,
      (sc.narration?.src || (sc.stage.type === "video" && sc.stage.src)) &&
        h(
          "div",
          { class: "story-row" },
          h("button", {
            class: "small-btn",
            id: "story-whisper-transcribe",
            type: "button",
            text: "Transcribe offline (Whisper)",
            onclick: async (e) => {
              const btn = e.currentTarget;
              const src = sc.narration?.src || sc.stage.src;
              btn.disabled = true;
              const orig = btn.textContent;
              try {
                const { transcribeOffline } = await import("../story/transcribe.js");
                const res = await transcribeOffline(src, {
                  onProgress: (msg, pct) => {
                    btn.textContent = pct != null ? `${msg} (${pct}%)` : msg;
                  },
                });
                if (!res.vtt) {
                  toast("No speech detected in this clip.");
                } else {
                  cueEditorOpen = true;
                  set({ captions: res.vtt });
                  toast(`Transcribed ${res.cues.length} caption cues offline.`);
                }
              } catch (err) {
                report(err);
                app.notify(err?.message || "Offline transcription failed.", true);
              } finally {
                btn.disabled = false;
                btn.textContent = orig;
              }
            },
          }),
          sc.narration &&
            h("button", { class: "plain-btn", id: "story-nar-remove", type: "button", text: "Remove narration", onclick: () => set({ narration: null }) }),
        ),
      captionBox,
      cueEditor,
      h(
        "div",
        { class: "story-row" },
        h("button", { class: "plain-btn", id: "story-upload-vtt", type: "button", text: "Upload .vtt / .srt…", onclick: () => uploadVtt() }),
        h("button", {
          class: "plain-btn",
          id: "story-cue-editor-toggle",
          type: "button",
          text: cueEditorOpen ? "Raw VTT" : `Cue editor${cues.length ? ` (${cues.length})` : ""}`,
          onclick: () => {
            cueEditorOpen = !cueEditorOpen;
            render();
          },
        }),
        sc.captions && h("button", { class: "plain-btn", id: "story-download-vtt", type: "button", text: "Download .vtt", onclick: () => downloadVtt() }),
      ),
    );
  }

  function storyDetails(st) {
    const set = (key) => (value) => {
      own = true;
      try {
        app.store.set({ stories: updateStory(stories(), st.id, { [key]: value }) });
      } finally {
        own = false;
      }
      if (key === "title") {
        const opt = mount.querySelector(`#story-pick option[value="${st.id}"]`);
        if (opt) opt.textContent = value.trim() || "Untitled story";
      }
    };
    return h(
      "details",
      { class: "story-details", id: "story-details" },
      h("summary", { text: "Story title, byline and layout" }),
      field("story-title", "Title", st.title, set("title"), { max: LIMITS.title }),
      field("story-subtitle", "Subtitle", st.subtitle, set("subtitle"), { max: LIMITS.title }),
      field("story-author", "By", st.author, set("author"), { max: LIMITS.title }),
      h(
        "label",
        { class: "story-field", for: "story-layout" },
        h("span", { text: "Default layout" }),
        h(
          "select",
          {
            id: "story-layout",
            onchange: (e) => {
              app.autosave?.checkpoint();
              set("layout")(e.target.value);
            },
          },
          options(Object.entries(LAYOUTS), st.layout || "tour"),
        ),
      ),
    );
  }

  function openExportDialog(targetStory = story()) {
    const st = typeof targetStory === "string" ? stories().find((s) => s.id === targetStory) : targetStory;
    if (!st?.scenes?.length) {
      app.notify("A story needs a scene before it can be exported.");
      return;
    }
    const body = h("div", { class: "dialog-body story-export-dialog", id: "story-export-dialog" });
    $("dialog-content").replaceChildren(body);
    $("dialog").showModal();

    const run = async () => {
      const status = h("p", { class: "subtle", role: "status", text: "Preparing the story…" });
      fill(
        body,
        h("h2", { text: "Export “" + st.title + "”" }),
        h("p", { text: "A single self-contained HTML file that opens directly in any browser, with no web server and no rumb install." }),
        status,
      );
      try {
        const { exportStory, protectStoryHtml, zipStoryFolder } = await import("../story/export.js");
        let exported = await exportStory(app, st, { progress: (msg) => (status.textContent = msg) });
        const mb = exported.bytes / 1e6;
        const noted = st.scenes.filter((s) => s.notes.trim()).length;
        const keepNotes = h("input", {
          type: "checkbox",
          id: "story-export-notes",
          onchange: (e) => (exported = exported.withNotes(e.target.checked)),
        });
        const sizeText =
          (mb < 0.1 ? "Under 0.1" : number(mb, 1)) +
          " MB · " +
          plural(exported.sceneCount, "scene") +
          (exported.layers.length ? " · Layers: " + exported.layers.join(", ") : "") +
          ".";
        const passInput = h("input", {
          type: "password",
          id: "story-export-pass",
          placeholder: "Optional passphrase (AES-GCM encrypted)",
          autocomplete: "new-password",
        });
        const passStatus = h("p", { class: "subtle", id: "story-export-pass-status", hidden: true });
        const handoutMode = h(
          "select",
          { id: "story-handout-mode" },
          h("option", { value: "slides", text: "1 per page (Slides + Notes)" }),
          h("option", { value: "two-up", text: "2 per page (Compact handout)" }),
        );
        const handoutNotes = h("input", { type: "checkbox", id: "story-handout-notes", checked: true });
        const handoutStatus = h("p", { class: "subtle", id: "story-handout-status", hidden: true });
        const getHtml = async () => {
          const pass = passInput.value;
          if (!pass) return exported.html;
          passStatus.hidden = false;
          passStatus.textContent = "Encrypting story with AES-GCM…";
          const html = await protectStoryHtml(exported, pass);
          passStatus.textContent = "Encrypted with passphrase.";
          return html;
        };
        fill(
          body,
          h("h2", { text: "Export “" + st.title + "”" }),
          h("p", { text: "Ready to share. Recipients can open the downloaded file straight from their computer, Teams, SharePoint, Drive or LMS." }),
          h("p", { id: "story-export-size", text: sizeText }),
          exported.suggestFolder
            ? h("p", {
                class: "warn",
                id: "story-export-large",
                text: "This story is over 300 MB. Download the Folder (.zip) instead so browsers and file shares handle it smoothly.",
              })
            : exported.noteLarge
              ? h("p", {
                  class: "warn",
                  id: "story-export-large",
                  text: "This file is over 150 MB, which may exceed email or LMS upload limits. You can also download it as a Folder (.zip).",
                })
              : null,
          exported.left.length > 0 &&
            h("p", { class: "subtle", id: "story-export-left", text: "Left out: " + exported.left.join(", ") + "." }),
          exported.online.length > 0 &&
            h("p", {
              class: "subtle",
              id: "story-export-online",
              text: "Needs a connection to draw: " + exported.online.join(", ") + (exported.tileOrigins.length ? " (" + exported.tileOrigins.join(", ") + ")" : "") + ".",
            }),
          noted > 0 &&
            h(
              "div",
              { class: "story-field" },
              h("label", { class: "story-check" }, keepNotes, h("span", { text: "Include presenter notes (" + plural(noted, "scene") + ")" })),
              h("span", { class: "subtle story-hint", text: "Anyone with the file can read them. Presenting from the file with your notes needs them." }),
            ),
          h(
            "details",
            { class: "story-export-extra", id: "story-export-protect" },
            h("summary", { text: "Protect .story.html with passphrase" }),
            h("label", { class: "story-field", for: "story-export-pass" }, h("span", { text: "Passphrase" }), passInput),
            h("p", { class: "subtle", text: "Encrypts all scenes, map data, notes, and media in the file using PBKDF2-SHA256 + AES-GCM." }),
            passStatus,
          ),
          h(
            "div",
            { class: "story-export-actions" },
            h("button", {
              class: "primary",
              id: "story-export-download",
              type: "button",
              text: "Download " + exported.name + ".story.html",
              onclick: async (e) => {
                e.target.disabled = true;
                try {
                  const html = await getHtml();
                  saveBlob(new Blob([html], { type: "text/html;charset=utf-8" }), exported.name + ".story.html");
                } catch (err) {
                  report(err);
                  app.notify("Could not export story: " + err.message, true);
                } finally {
                  e.target.disabled = false;
                }
              },
            }),
            h("button", {
              class: "small-btn",
              id: "story-export-preview",
              type: "button",
              text: "Preview in new tab",
              onclick: async (e) => {
                e.target.disabled = true;
                try {
                  const html = await getHtml();
                  const url = URL.createObjectURL(new Blob([html], { type: "text/html;charset=utf-8" }));
                  window.open(url, "_blank", "noopener");
                  setTimeout(() => URL.revokeObjectURL(url), 60000);
                } catch (err) {
                  report(err);
                  app.notify("Could not preview story: " + err.message, true);
                } finally {
                  e.target.disabled = false;
                }
              },
            }),
            h("button", {
              class: "small-btn",
              id: "story-export-folder",
              type: "button",
              text: "Download folder (.zip)",
              onclick: async (e) => {
                e.target.disabled = true;
                try {
                  saveBlob(await zipStoryFolder(exported), exported.name + ".zip");
                } catch (err) {
                  report(err);
                  app.notify("The story folder could not be zipped: " + err.message, true);
                } finally {
                  e.target.disabled = false;
                }
              },
            }),
            h("button", { class: "plain-btn", type: "button", text: "Export again", onclick: () => run() }),
          ),
          h(
            "details",
            { class: "story-export-extra", id: "story-export-handout" },
            h("summary", { text: "PDF story handout" }),
            h("label", { class: "story-field", for: "story-handout-mode" }, h("span", { text: "Page layout" }), handoutMode),
            h("label", { class: "story-check" }, handoutNotes, h("span", { text: "Include presenter notes" })),
            handoutStatus,
            h("button", {
              class: "small-btn",
              id: "story-export-pdf",
              type: "button",
              text: "Download PDF handout",
              onclick: async (e) => {
                e.target.disabled = true;
                handoutStatus.hidden = false;
                handoutStatus.textContent = "Preparing PDF handout…";
                try {
                  const { saveStoryHandoutPDF } = await import("../print/story-pdf.js");
                  const res = await saveStoryHandoutPDF(app, st, {
                    mode: handoutMode.value,
                    includeNotes: handoutNotes.checked,
                    onProgress: (msg) => (handoutStatus.textContent = msg),
                  });
                  handoutStatus.textContent = `Saved ${res.pageCount}-page PDF handout.` + (res.warnings.length ? " " + res.warnings[0].text : "");
                } catch (err) {
                  report(err);
                  handoutStatus.textContent = "PDF handout failed: " + (err?.message || String(err));
                } finally {
                  e.target.disabled = false;
                }
              },
            }),
          ),
        );
      } catch (err) {
        report(err);
        fill(
          body,
          h("h2", { text: "Export “" + st.title + "”" }),
          h("p", { class: "warn", text: "The story could not be exported: " + (err?.message || String(err)) }),
          h("button", { class: "small-btn", type: "button", text: "Try again", onclick: () => run() }),
        );
      }
    };
    run();
  }

  return {
    render,
    addFromMap,
    openExportDialog,
    /** The story the panel shows, and its selected scene. */
    current: () => ({ story: story(), scene: sceneOf() }),
  };
}
