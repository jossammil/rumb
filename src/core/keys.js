// Keyboard shortcuts: Ctrl / Ctrl+Alt combinations (like denr, working from
// anywhere in the app) plus single-letter map keys when not typing. Uses
// event.code for letter/digit/punctuation chords so macOS Option dead keys
// never break Ctrl+Alt shortcuts. The help sheet (ui/help.js) reads SHORTCUTS.

/** [command id, keys as shown, what it does] */
export const SHORTCUTS = [
  ["palette", "Ctrl/⌘ K  or  Ctrl+Shift+P  or  :", "Command palette: run any command, switch layers, find places"],
  ["next-pane", "Ctrl+`", "Focus the next pane"],
  ["prev-pane", "Ctrl+Shift+`", "Focus the previous pane"],
  ["next-tab", "Ctrl+Alt+→", "Next tab in the focused pane"],
  ["prev-tab", "Ctrl+Alt+←", "Previous tab in the focused pane"],
  ["layout-workstation", "Ctrl+1  or  1", "Workstation layout"],
  ["layout-compare", "Ctrl+2  or  2", "Compare layout"],
  ["layout-data", "Ctrl+3  or  3", "Data layout"],
  ["layout-minimal", "Ctrl+4  or  4", "Map only"],
  ["layout-print", "Ctrl+5  or  5", "Print layout"],
  ["fullscreen", "Ctrl+Alt+F", "Full screen"],
  ["toggle-overlays", "Ctrl+Alt+O", "Hide or show all map overlays"],
  ["menubar", "F10", "Menu bar (arrow keys move through it)"],
  ["layers", "Ctrl+Alt+L  or  L", "Layers panel"],
  ["add-layer", "Ctrl+Alt+N  or  N", "Add a layer from the library"],
  ["layer-down", "Ctrl+Alt+↓  or  J", "Current layer: the one below"],
  ["layer-up", "Ctrl+Alt+↑  or  K", "Current layer: the one above"],
  ["style", "Ctrl+Alt+S  or  S", "Layer properties: symbology, labels, rendering, fields"],
  ["analyze", "Ctrl+Alt+A  or  A", "Spatial analysis settings"],
  ["inspector", "Ctrl+Alt+I", "Inspector panel"],
  ["attribute-table", "Ctrl+Alt+T", "Attribute table"],
  ["view-sql", "Ctrl+Alt+Q", "SQL editor"],
  ["browser", "Ctrl+Alt+B", "Browser panel (library and web services)"],
  ["toolbox", "Ctrl+Alt+X", "Processing toolbox"],
  ["connect-denr", "Ctrl+Alt+D", "Connect to DENR (two-way R workspace bridge)"],
  ["print-layout", "Ctrl+Alt+P", "Print layout"],
  ["run-analysis", "Ctrl+Alt+R  or  R", "Run the chosen spatial analysis"],
  ["hot-spots", "Ctrl+Alt+H  or  H", "Find hot and cold spots (Gi*)"],
  ["find", "Ctrl+Shift+F  or  F  or  /", "Find a feature"],
  ["measure", "Ctrl+Alt+M  or  M", "Measure distance and area (Enter finishes, Backspace undoes)"],
  ["filter-radius", "C", "Radius filter: click the map for its center"],
  ["filter-buffer", "B", "Buffer the selection"],
  ["filter-draw", "D", "Draw an area to filter by"],
  ["filter-clear", "X", "Clear the filter"],
  ["count-points", "Q", "Count the map's points in each area"],
  ["locate", "Ctrl+Alt+G  or  G", "Show my location"],
  ["tilt", "Ctrl+Alt+V  or  V", "Tilt the map (for 3D hexagon columns) or lay it flat"],
  ["fit", "Ctrl+0  or  0", "Fit the layer"],
  ["zoom-in", "+", "Zoom in"],
  ["zoom-out", "−", "Zoom out"],
  ["import", "I", "Import data files"],
  ["open", "O", "Open a project file"],
  ["save", "Ctrl/⌘ S", "Save a project file"],
  ["undo", "Ctrl/⌘ Z", "Undo"],
  ["redo", "Shift Ctrl/⌘ Z", "Redo"],
  ["export", "Ctrl+Alt+E  or  E", "Export the map as PNG"],
  ["share", "Ctrl+Alt+U  or  U", "Copy a share link"],
  ["export-data", "W", "Export layer data"],
  ["report", "P", "Quick report"],
  ["appearance", "Ctrl+,", "Appearance and map overlays"],
  ["theme-next", "T", "Next theme"],
  ["help", "Ctrl+Alt+K  or  ?", "About rumb and these shortcuts"],
  ["escape", "Esc", "Close a panel or dialog; back to the map"],
];

/** Single keys, active while focus is not in a text box. */
export const KEY_OF = {
  ":": "palette",
  1: "layout-workstation",
  2: "layout-compare",
  3: "layout-data",
  4: "layout-minimal",
  5: "layout-print",
  l: "layers",
  n: "add-layer",
  j: "layer-down",
  k: "layer-up",
  s: "style",
  a: "analyze",
  r: "run-analysis",
  h: "hot-spots",
  f: "find",
  m: "measure",
  c: "filter-radius",
  b: "filter-buffer",
  d: "filter-draw",
  x: "filter-clear",
  q: "count-points",
  g: "locate",
  v: "tilt",
  "/": "find",
  0: "fit",
  "+": "zoom-in",
  "=": "zoom-in",
  "-": "zoom-out",
  i: "import",
  o: "open",
  e: "export",
  u: "share",
  w: "export-data",
  p: "report",
  t: "theme-next",
  "?": "help",
};

/**
 * Ctrl+Alt+<key> chords: work from anywhere (including text boxes), never
 * clash with Safari ⌘ shortcuts or Windows/Linux Ctrl+T/N/W/R/L.
 */
export const CTRL_ALT_OF = {
  f: "fullscreen",
  o: "toggle-overlays",
  l: "layers",
  s: "style",
  a: "analyze",
  i: "inspector",
  t: "attribute-table",
  q: "view-sql",
  b: "browser",
  x: "toolbox",
  d: "connect-denr",
  p: "print-layout",
  n: "add-layer",
  r: "run-analysis",
  h: "hot-spots",
  m: "measure",
  g: "locate",
  e: "export",
  u: "share",
  v: "tilt",
  k: "help",
  ArrowRight: "next-tab",
  ArrowLeft: "prev-tab",
  ArrowUp: "layer-up",
  ArrowDown: "layer-down",
};

/** Ctrl+<key> (not ⌘, so browser ⌘1–5 and ⌘0 stay free on macOS). */
export const CTRL_ONLY_OF = {
  1: "layout-workstation",
  2: "layout-compare",
  3: "layout-data",
  4: "layout-minimal",
  5: "layout-print",
  0: "fit",
  "`": "next-pane",
  ",": "appearance",
};

/** Ctrl+Shift+<key> chords (work from anywhere). */
export const CTRL_SHIFT_OF = {
  "`": "prev-pane",
  p: "palette",
  f: "find",
};

const CODE_KEYS = {
  Minus: "-",
  Equal: "=",
  Comma: ",",
  Period: ".",
  Slash: "/",
  Backslash: "\\",
  Semicolon: ";",
  Quote: "'",
  Backquote: "`",
  BracketLeft: "[",
  BracketRight: "]",
};

/** Key name normalized from event.code when present (avoids macOS Option dead keys). */
export function eventKey(e) {
  const code = e.code || "";
  if (/^Key[A-Z]$/.test(code)) return code.slice(3).toLowerCase();
  if (/^Digit\d$/.test(code)) return code.slice(5);
  if (CODE_KEYS[code]) return CODE_KEYS[code];
  const k = e.key || "";
  return k.length === 1 ? k.toLowerCase() : k;
}

/** The primary key shown for a command, for menus and tooltips. */
export const keyHint = (id) => SHORTCUTS.find((s) => s[0] === id)?.[1]?.split("  or  ")[0] || "";

/** True when the key press belongs to a text box, so single-letter shortcuts stay out of the way. */
export function isTyping(target) {
  if (!target) return false;
  if (target.isContentEditable) return true;
  const tag = target.tagName;
  if (tag === "TEXTAREA" || tag === "SELECT") return true;
  if (tag === "INPUT")
    return !["checkbox", "radio", "button", "submit", "range", "color", "file"].includes(target.type);
  return false;
}

/** The command a key press asks for, or null. */
export function shortcutFor(e) {
  if (e.repeat) return null;
  const raw = e.key || "";
  const key = eventKey(e);
  // Ctrl+Alt chords (and ⌘+Alt+F for fullscreen compatibility).
  if ((e.ctrlKey || e.metaKey) && e.altKey) {
    if (e.shiftKey) return null;
    if (e.ctrlKey && !e.metaKey) return CTRL_ALT_OF[key] || null;
    if (key === "f") return "fullscreen";
    return null;
  }
  // Alt+Shift+K opens shortcuts help, matching denr.
  if (e.altKey) {
    if (e.shiftKey && !e.ctrlKey && !e.metaKey && key === "k") return "help";
    return null;
  }
  if (e.ctrlKey || e.metaKey) {
    // Undo and redo: a text box keeps its own.
    if (key === "z") return isTyping(e.target) ? null : e.shiftKey ? "redo" : "undo";
    if (key === "y" && !e.shiftKey) return isTyping(e.target) ? null : "redo";
    if (e.shiftKey) {
      if (e.ctrlKey && !e.metaKey) return CTRL_SHIFT_OF[key] || null;
      return null;
    }
    if (key === "k") return "palette";
    if (key === "s") return "save";
    if (e.ctrlKey && !e.metaKey) return CTRL_ONLY_OF[key] || null;
    return null;
  }
  // F10 reaches the menu bar from anywhere, a text box included.
  if (raw === "F10") return e.shiftKey ? null : "menubar";
  if (isTyping(e.target)) return null;
  return KEY_OF[raw] || KEY_OF[raw.toLowerCase()] || null;
}
