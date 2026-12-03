// The status bar's slots: cursor position (click for decimal or DMS), map
// scale (type one to zoom to it), zoom and rotation, the display CRS, the
// last timing, the SQL engine, the network, whether the project is saved,
// and the message count that opens the Log. Slots keep fixed widths so the
// bar does not jitter as values change. The status text itself is set by
// main.js (status()).
import { PASSING_KEYS } from "../core/projects.js";
import { formatPosition } from "../core/settings.js";
import { formatScale, parseScale, scaleAt, zoomForScale } from "../geo/scale.js";
import { $ } from "./dom.js";
import { readout } from "./readouts.js";
import { getSettings, update } from "./themes.js";

/** Changes that leave the project saved: looking around (the view, the selection, an SQL draft). */
const PASSING = PASSING_KEYS;

export function createStatusbar(app) {
  const value = (id) => $(id).querySelector("span");
  const { map } = app.atlas;
  let last = null;
  function position(lngLat) {
    last = lngLat || last;
    value("sb-coords").textContent = lngLat ? formatPosition(lngLat.lat, lngLat.lng, getSettings().coords) : "—";
  }

  const scaleInput = $("sb-scale-input");
  function view() {
    const bearing = Math.round(map.getBearing());
    value("sb-zoom").textContent = map.getZoom().toFixed(1) + (bearing ? " · " + ((bearing + 360) % 360) + "°" : "");
    if (document.activeElement !== scaleInput) scaleInput.value = formatScale(scaleAt(map.getZoom(), map.getCenter().lat));
  }
  scaleInput.addEventListener("keydown", (e) => {
    if (e.key === "Enter") {
      const n = parseScale(scaleInput.value);
      if (!n) return app.notify("Type a scale such as 1:24000, 24,000 or 24k.", { error: true });
      scaleInput.blur();
      map.easeTo({ zoom: zoomForScale(n, map.getCenter().lat) });
    } else if (e.key === "Escape") {
      e.stopPropagation();
      scaleInput.blur();
    }
  });
  scaleInput.addEventListener("focus", () => scaleInput.select());
  scaleInput.addEventListener("blur", view);

  function timing() {
    const t = app.timings;
    const parts = [];
    if (t.lastQuery != null) parts.push("sql " + t.lastQuery + " ms");
    if (t.lastAnalysis != null) parts.push((t.lastMethod || "lisa") + " " + t.lastAnalysis + " ms");
    readout(value("sb-time"), parts.join(" · ") || "—");
  }
  function database(state) {
    readout(value("sb-db"), state);
    $("sb-db").classList.toggle("on", state === "ready");
  }
  // Network state, plus what the offline cache holds ("cached", "offline ready").
  let cache = "",
    ready = false;
  function network(state = cache, isReady = ready) {
    cache = state === "online" ? "" : state;
    ready = isReady;
    value("sb-net").textContent = (navigator.onLine ? "online" : "OFFLINE") + (cache ? " · " + cache : "");
    $("sb-net").classList.toggle("on", ready);
  }

  // Saved: since the project was last saved or opened, has anything changed?
  let savedAt = null,
    edited = false;
  const clock = (d) => d.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
  function showSave() {
    value("sb-save").textContent = !savedAt ? "not saved" : edited ? "edited since " + clock(savedAt) : "saved " + clock(savedAt);
    $("sb-save").classList.toggle("on", !!savedAt && !edited);
  }
  app.store.subscribe((state, keys) => {
    if (!savedAt || edited || [...keys].every((k) => PASSING.has(k))) return;
    edited = true;
    showSave();
  });

  // Messages: how many arrived since the Log was last looked at; red after an error.
  let unread = 0,
    failed = false;
  function messages() {
    value("sb-log").textContent = String(unread);
    $("sb-log").classList.toggle("unread", unread > 0);
    $("sb-log").classList.toggle("failed", failed);
  }

  $("sb-coords").addEventListener("click", () => {
    update({ coords: getSettings().coords === "dms" ? "dd" : "dms" });
    if (last) position(last);
  });
  $("sb-save").addEventListener("click", () => app.runCommand("save"));
  $("sb-log").addEventListener("click", () => app.docks.show("log"));
  map.on("move", view);
  view();
  addEventListener("online", () => network());
  addEventListener("offline", () => network());
  network();
  showSave();
  return {
    position,
    timing,
    database,
    network,
    /** The project was saved or opened now: later changes mark it edited. */
    saved() {
      savedAt = new Date();
      edited = false;
      showSave();
    },
    /** A message went to the Log. */
    message(error) {
      unread++;
      failed ||= error;
      messages();
    },
    /** The Log is on screen: nothing is unread. */
    seen() {
      unread = 0;
      failed = false;
      messages();
    },
  };
}
