// Lazily loaded in-app R console dock panel (webR + sf).
// Lets users run R directly against loaded rumb map layers, push sf or
// joined data.frame results straight onto the map via app.bridge.putLayer(),
// and send R plots to the active Story via app.bridge.addStoryScene().
import { RumbRSession } from "../r/session.js";
import { CommandHistory, rString, safeRName, wantsHistory } from "../r/helpers.js";
import { bridgeFields, guessJoinKey, isUsableLayer } from "../core/bridge.js";
import { $, h, icon, report, saveBlob, toast } from "../ui/dom.js";

const HISTORY_KEY = "rumb.rConsole.history";
const MAX_ENTRIES = 60;

const STATUS_LABEL = {
  idle: "R idle",
  loading: "Starting R…",
  installing: "Installing sf…",
  ready: "R ready",
  running: "Running…",
  error: "R error",
};

export function createRConsolePanel(app) {
  const mount = $("r-panel");
  let rendered = false;
  let savedHistory = [];
  try {
    savedHistory = JSON.parse(localStorage.getItem(HISTORY_KEY) || "[]");
  } catch {}
  const history = new CommandHistory(savedHistory);

  const statusBadge = h("span", { class: "rc-status", id: "rc-status", "data-state": "idle", text: STATUS_LABEL.idle });
  const startBtn = h("button", {
    class: "small-btn",
    id: "rc-start",
    type: "button",
    text: "Start R",
    onclick: () => startR(),
  });
  const sfBtn = h("button", {
    class: "plain-btn",
    id: "rc-load-sf",
    type: "button",
    title: "Install and attach the sf package from webR's repository",
    text: "Load sf",
    onclick: () => loadSf(),
  });
  const clearBtn = h("button", {
    class: "plain-btn",
    id: "rc-clear",
    type: "button",
    text: "Clear",
    onclick: () => {
      outputEl.replaceChildren();
    },
  });
  const layerSelect = h("select", {
    class: "rc-layer-pick",
    id: "rc-layer-pick",
    "aria-label": "Insert R snippet for a loaded map layer",
    onchange: (e) => {
      const id = e.target.value;
      if (!id) return;
      e.target.value = "";
      const layer = usableLayers().find((l) => l.id === id);
      if (!layer) return;
      const varName = safeRName(layer.name || layer.id);
      insertCode(`${varName} <- rumb_layer(${rString(layer.id)})`);
    },
  });

  const outputEl = h("div", { class: "rc-output", id: "rc-output", role: "log", "aria-live": "polite" });
  const inputEl = h("textarea", {
    class: "rc-input",
    id: "rc-input",
    rows: 2,
    spellcheck: "false",
    placeholder: 'Run R against map layers… e.g. rumb_layers() or x <- rumb_layer("counties")',
    onkeydown: (e) => {
      if (e.isComposing) return;
      if (e.key === "Enter" && !e.shiftKey) {
        e.preventDefault();
        submit();
      } else if ((e.key === "ArrowUp" || e.key === "ArrowDown") && !e.altKey && !e.ctrlKey && !e.metaKey && !e.shiftKey) {
        const dir = e.key === "ArrowUp" ? -1 : 1;
        if (!wantsHistory(dir, inputEl.value, inputEl.selectionStart, inputEl.selectionEnd)) return;
        const recalled = history.step(dir, inputEl.value);
        if (recalled !== null) {
          e.preventDefault();
          inputEl.value = recalled;
          inputEl.setSelectionRange(recalled.length, recalled.length);
        }
      }
    },
    oninput: () => history.reset(),
  });
  const runBtn = h("button", {
    class: "primary rc-run",
    id: "rc-run",
    type: "button",
    text: "Run",
    onclick: () => submit(),
  });

  let currentBlock = null;

  function ensureBlock(label = "") {
    if (!currentBlock) {
      currentBlock = h("div", { class: "rc-entry" });
      if (label) currentBlock.append(h("pre", { class: "rc-cmd", text: "> " + label }));
      outputEl.append(currentBlock);
      while (outputEl.children.length > MAX_ENTRIES) outputEl.firstElementChild?.remove();
    }
    return currentBlock;
  }

  function scrollBottom() {
    outputEl.scrollTop = outputEl.scrollHeight;
  }

  function appendLine(stream, text) {
    if (!text) return;
    const block = ensureBlock();
    block.append(h("pre", { class: stream === "stderr" ? "rc-err" : "rc-out", text }));
    scrollBottom();
  }

  function appendPlot(dataUrl) {
    const block = ensureBlock();
    const img = h("img", { class: "rc-plot-img", src: dataUrl, alt: "R plot" });
    const actions = h(
      "div",
      { class: "rc-plot-actions" },
      h("button", {
        class: "small-btn",
        type: "button",
        text: "Send to Story",
        onclick: () => sendPlotToStory("R plot", dataUrl),
      }),
      h("button", {
        class: "plain-btn",
        type: "button",
        text: "Download PNG",
        onclick: async () => {
          const blob = await (await fetch(dataUrl)).blob();
          saveBlob(blob, "rumb-r-plot.png");
        },
      }),
    );
    block.append(h("figure", { class: "rc-plot" }, img, actions));
    scrollBottom();
  }

  function sendPlotToStory(title, dataUrl) {
    try {
      const stories = app.state.stories || [];
      const activeStory = stories[0]?.id || "";
      const res = app.bridge.addStoryScene({
        type: "image",
        story: activeStory,
        title: title || "R plot",
        src: dataUrl,
        source: "R console",
        storyTitle: "R analysis",
      });
      toast(res.message);
      appendLine("stdout", res.message);
    } catch (err) {
      report(err);
      appendLine("stderr", err?.message || String(err));
    }
  }

  async function ingestLayer(spec) {
    try {
      if (spec.kind === "geojson") {
        const res = await app.bridge.putLayer({
          kind: "geometry",
          name: spec.name || "R result",
          data: spec.data,
          object: safeRName(spec.name || "r_result"),
        });
        toast(res.message);
        appendLine("stdout", res.message);
        return;
      }
      if (spec.kind === "table") {
        const targets = app.bridge.targets();
        const targetId = spec.target || targets.preferred;
        const targetInfo = targets.list.find((t) => t.id === targetId) || targets.list[0];
        if (!targetInfo) throw new Error("No target map layer available to join this table.");
        const rows = Array.isArray(spec.data) ? spec.data : [];
        const rowFields = rows[0] ? Object.keys(rows[0]) : [];
        const sourceKey = spec.key || guessJoinKey(rowFields);
        const mapKey = targetInfo.defaultKey || guessJoinKey(targetInfo.fields);
        const numericField = rowFields.find((k) => k !== sourceKey && typeof rows[0]?.[k] === "number") || "";
        const res = await app.bridge.putLayer({
          kind: "table",
          name: spec.name || "R table",
          data: rows,
          target: targetInfo.id,
          key: sourceKey,
          mapKey,
          field: numericField,
          numeric: !!numericField,
          object: safeRName(spec.name || "r_table"),
        });
        toast(res.message);
        appendLine("stdout", res.message);
      }
    } catch (err) {
      report(err);
      appendLine("stderr", err?.message || String(err));
    }
  }

  const session = new RumbRSession(app, {
    status(s) {
      statusBadge.dataset.state = s;
      statusBadge.textContent = STATUS_LABEL[s] || s;
      const busy = s === "loading" || s === "installing" || s === "running";
      runBtn.disabled = busy;
      sfBtn.disabled = busy;
      startBtn.textContent = s === "idle" || s === "error" ? "Start R" : "Restart";
      startBtn.disabled = s === "loading" || s === "installing";
    },
    output(stream, text) {
      appendLine(stream, text);
    },
    plot(url) {
      appendPlot(url);
    },
    addLayer(spec) {
      return ingestLayer(spec);
    },
    addPlot(title, url) {
      return sendPlotToStory(title, url);
    },
  });

  function usableLayers() {
    const list = (app.state.layers || []).filter((l) => isUsableLayer(l));
    const refView = app.ws?.display ? app.ws.referenceView?.() : null;
    if (refView && isUsableLayer(refView) && !list.some((l) => l.id === refView.id)) {
      list.unshift(refView);
    }
    return list;
  }

  function refreshLayers() {
    const layers = usableLayers();
    layerSelect.replaceChildren(
      h("option", { value: "", text: layers.length ? "Insert layer…" : "No vector layers" }),
      ...layers.map((l) => h("option", { value: l.id, text: l.name + " (" + l.collection.features.length + ")" })),
    );
  }

  function insertCode(snippet) {
    inputEl.value = snippet;
    inputEl.focus();
    inputEl.setSelectionRange(snippet.length, snippet.length);
  }

  async function startR() {
    currentBlock = null;
    try {
      if (session.webR) {
        appendLine("stdout", "Restarting R…");
        await session.restart();
      } else {
        appendLine("stdout", "Starting webR…");
        await session.start();
      }
      appendLine("stdout", session.version + " — helpers: rumb_layers(), rumb_layer(), rumb_add_layer(), rumb_add_plot()");
    } catch (err) {
      report(err);
      appendLine("stderr", err?.message || String(err));
    } finally {
      currentBlock = null;
    }
  }

  async function loadSf() {
    currentBlock = null;
    ensureBlock("library(sf)");
    try {
      await session.loadSf();
      appendLine("stdout", "sf is ready.");
    } catch (err) {
      report(err);
      appendLine("stderr", err?.message || String(err));
    } finally {
      currentBlock = null;
    }
  }

  async function submit() {
    const code = inputEl.value.trim();
    if (!code) return;
    history.push(code);
    try {
      localStorage.setItem(HISTORY_KEY, JSON.stringify(history.entries));
    } catch {}
    inputEl.value = "";
    currentBlock = null;
    ensureBlock(code);
    try {
      await session.run(code);
    } catch (err) {
      report(err);
      appendLine("stderr", err?.message || String(err));
    } finally {
      currentBlock = null;
      scrollBottom();
    }
  }

  const examples = h(
    "div",
    { class: "rc-examples" },
    ...[
      ["rumb_layers()", "List layers"],
      ['df <- rumb_layer(as_sf = FALSE); head(df)', "Read table"],
      ['x <- rumb_layer(); sf::st_crs(x)', "Read as sf"],
      ['hist(rnorm(200), col = "#2563eb", main = "Sample plot")', "Quick plot"],
    ].map(([code, label]) =>
      h("button", {
        class: "rc-chip",
        type: "button",
        title: code,
        text: label,
        onclick: () => insertCode(code),
      }),
    ),
  );

  function render() {
    if (!rendered) {
      rendered = true;
      mount.replaceChildren(
        h(
          "div",
          { class: "rc-toolbar" },
          statusBadge,
          startBtn,
          sfBtn,
          layerSelect,
          h("span", { class: "rc-spacer" }),
          clearBtn,
        ),
        examples,
        outputEl,
        h("div", { class: "rc-prompt" }, h("span", { class: "rc-caret", "aria-hidden": "true", text: ">" }), inputEl, runBtn),
      );
      outputEl.append(
        h(
          "div",
          { class: "rc-welcome" },
          h("p", {
            text: "In-app R console powered by webR + sf. R starts only when you click Start R or run your first command.",
          }),
          h("p", {
            class: "subtle",
            text: "Helpers: rumb_layers(), rumb_layer(name, as_sf = TRUE), rumb_add_layer(x, name), rumb_add_plot(title).",
          }),
        ),
      );
    }
    refreshLayers();
  }

  app.store.subscribe((_state, changed) => {
    if (rendered && (changed.has("layers") || changed.has("stack"))) refreshLayers();
  });

  return {
    render,
    session,
    run: (code) => {
      insertCode(code);
      return submit();
    },
  };
}
