// Keyboard shortcuts: which key runs which command, and when a key press is
// ordinary typing. The help sheet (ui/help.js) is made from SHORTCUTS.

/** [command id, keys as shown, what it does] */
export const SHORTCUTS = [
  ["palette", "Ctrl/⌘ K  or  :", "Command palette: run any command, switch layers, find places"],
  ["layout-workstation", "1", "Workstation layout"],
  ["layout-compare", "2", "Compare layout"],
  ["layout-data", "3", "Data layout"],
  ["layout-minimal", "4", "Map only"],
  ["layout-print", "5", "Print layout"],
  ["fullscreen", "Ctrl/⌘ Alt F", "Full screen"],
  ["menubar", "F10", "Menu bar (arrow keys move through it)"],
  ["layers", "L", "Layers"],
  ["add-layer", "N", "Add a layer from the library"],
  ["layer-down", "J", "Current layer: the one below"],
  ["layer-up", "K", "Current layer: the one above"],
  ["style", "S", "Layer properties: symbology, labels, rendering, fields"],
  ["analyze", "A", "Spatial analysis settings"],
  ["run-analysis", "R", "Run the chosen spatial analysis"],
  ["hot-spots", "H", "Find hot and cold spots (Gi*)"],
  ["find", "F  or  /", "Find a feature"],
  ["measure", "M", "Measure distance and area (Enter finishes, Backspace undoes)"],
  ["filter-radius", "C", "Radius filter: click the map for its center"],
  ["filter-buffer", "B", "Buffer the selection"],
  ["filter-draw", "D", "Draw an area to filter by"],
  ["filter-clear", "X", "Clear the filter"],
  ["count-points", "Q", "Count the map's points in each area"],
  ["locate", "G", "Show my location"],
  ["tilt", "V", "Tilt the map (for 3D hexagon columns) or lay it flat"],
  ["fit", "0", "Fit the layer"],
  ["zoom-in", "+", "Zoom in"],
  ["zoom-out", "−", "Zoom out"],
  ["import", "I", "Import data files"],
  ["open", "O", "Open a project file"],
  ["save", "Ctrl/⌘ S", "Save a project file"],
  ["undo", "Ctrl/⌘ Z", "Undo"],
  ["redo", "Shift Ctrl/⌘ Z", "Redo"],
  ["export", "E", "Export the map as PNG"],
  ["share", "U", "Copy a share link"],
  ["export-data", "W", "Export layer data"],
  ["report", "P", "Quick report"],
  ["theme-next", "T", "Next theme"],
  ["help", "?", "About rumb and these shortcuts"],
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

/** The key that triggers a command, for tooltips ("Export (E)"). */
export const keyHint = (id) => SHORTCUTS.find((s) => s[0] === id)?.[1] || "";

/** True when the key press belongs to a text box, so shortcuts stay out of the way. */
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
  const key = e.key || "";
  if ((e.ctrlKey || e.metaKey) && e.altKey) {
    if (!e.shiftKey && key.toLowerCase() === "f") return "fullscreen";
    return null;
  }
  if (e.altKey) return null;
  if (e.ctrlKey || e.metaKey) {
    // Undo and redo: a text box keeps its own.
    if (key.toLowerCase() === "z") return isTyping(e.target) ? null : e.shiftKey ? "redo" : "undo";
    if (key.toLowerCase() === "y" && !e.shiftKey) return isTyping(e.target) ? null : "redo";
    if (e.shiftKey) return null;
    if (key.toLowerCase() === "k") return "palette";
    if (key.toLowerCase() === "s") return "save";
    return null;
  }
  // F10 reaches the menu bar from anywhere, a text box included.
  if (key === "F10") return e.shiftKey ? null : "menubar";
  if (isTyping(e.target)) return null;
  return KEY_OF[key] || KEY_OF[key.toLowerCase()] || null;
}
