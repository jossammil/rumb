// Every action rumb can take, by name. Buttons, single-letter keys
// (core/keys.js), the menu bar (MENUS), the command palette and the help
// sheet all use this list, so a command has one label and one key everywhere.

/** { id, label, short?, group } in palette order; `short` names it in menus. Handlers are bound in main.js. */
export const COMMANDS = [
  { id: "palette", label: "Command palette", group: "Help" },
  { id: "view-map", label: "Go to the map", group: "View" },
  { id: "view-compare", label: "Go to Compare areas", short: "Compare areas", group: "View" },
  { id: "view-data", label: "Go to the data library", group: "View" },
  { id: "view-sql", label: "Go to the SQL editor", group: "View" },
  { id: "layout-workstation", label: "Workstation layout", group: "View" },
  { id: "layout-compare", label: "Compare layout", group: "View" },
  { id: "layout-data", label: "Data layout", group: "View" },
  { id: "layout-minimal", label: "Map only", group: "View" },
  { id: "bookmark-add", label: "Bookmark this view", group: "View" },
  { id: "bookmarks", label: "Bookmarks…", group: "View" },
  { id: "tool-pan", label: "Pan tool: drag the map, clicks pick nothing", short: "Pan", group: "Tools" },
  { id: "tool-identify", label: "Identify tool: click a feature for its values", short: "Identify", group: "Tools" },
  { id: "tool-select", label: "Select tool: click features or drag a box", short: "Select features", group: "Tools" },
  { id: "layers", label: "Show layers", short: "Layers panel", group: "Map" },
  { id: "add-layer", label: "Add a layer from the library…", group: "Map" },
  { id: "browser", label: "Show the Browser (library and web services)", short: "Browser panel", group: "Web" },
  { id: "add-service", label: "Add a web service (ArcGIS, WMS, WMTS, OGC API, XYZ)…", short: "Add a web service…", group: "Web" },
  { id: "layer-down", label: "Make the layer below current", group: "Map" },
  { id: "layer-up", label: "Make the layer above current", group: "Map" },
  { id: "roads-position", label: "Draw roads above or below areas", group: "Map" },
  { id: "style", label: "Show layer properties (symbology, labels, fields)", short: "Layer properties", group: "Map" },
  { id: "analyze", label: "Show spatial analysis", short: "Spatial analysis panel", group: "Map" },
  { id: "find", label: "Find a feature", group: "Map" },
  { id: "attribute-table", label: "Open the attribute table of the current layer", short: "Attribute table", group: "Map" },
  { id: "regions", label: "Change state…", group: "Map" },
  { id: "fit", label: "Zoom to the layer", group: "Map" },
  { id: "zoom-full", label: "Zoom to the whole region", group: "Map" },
  { id: "zoom-in", label: "Zoom in", group: "Map" },
  { id: "zoom-out", label: "Zoom out", group: "Map" },
  { id: "select-all", label: "Select every feature of the layer", group: "Select" },
  { id: "clear-selection", label: "Clear the selection", group: "Select" },
  { id: "zoom-selection", label: "Zoom to the selection", group: "Select" },
  { id: "graticule", label: "Show or hide the 1° grid", short: "1° grid", group: "Map" },
  { id: "measure", label: "Measure distance and area", short: "Measure", group: "Tools" },
  { id: "count-points", label: "Count the map's points in each area (or stop)", short: "Count points in each area", group: "Analysis" },
  { id: "smooth-rate", label: "Smooth a rate (empirical Bayes, window rates, limits)…", group: "Analysis" },
  { id: "access", label: "Access to facilities (nearest, within, E2SFCA)…", group: "Analysis" },
  { id: "flows", label: "Add flows from an origin–destination table…", group: "Analysis" },
  { id: "density", label: "Density surface of a point layer (kernel density)…", group: "Analysis" },
  { id: "filter-radius", label: "Filter by distance from a point (radius)", group: "Filter" },
  { id: "filter-buffer", label: "Filter by distance from the selection (buffer)", group: "Filter" },
  { id: "filter-draw", label: "Filter by a drawn area", group: "Filter" },
  { id: "filter-clear", label: "Clear the filter", group: "Filter" },
  { id: "locate", label: "Show my location", group: "Tools" },
  { id: "tilt", label: "Tilt the map (or lay it flat)", short: "Tilt the map", group: "View" },
  { id: "run-analysis", label: "Run the chosen spatial analysis", group: "Analysis" },
  { id: "hot-spots", label: "Find hot and cold spots (Getis–Ord Gi*)", group: "Analysis" },
  { id: "export-stats", label: "Export analysis statistics as CSV", group: "Analysis" },
  { id: "import", label: "Import data files", group: "File" },
  { id: "new-project", label: "New project", group: "File" },
  { id: "projects", label: "Projects on this device…", group: "File" },
  { id: "versions", label: "Version history of this project…", short: "Version history…", group: "File" },
  { id: "open", label: "Open a project file (.rumb)", short: "Open a project file…", group: "File" },
  { id: "save", label: "Save a project file (.rumb)", short: "Save a project file", group: "File" },
  { id: "undo", label: "Undo", group: "Edit" },
  { id: "redo", label: "Redo", group: "Edit" },
  { id: "export", label: "Export the map as PNG", group: "File" },
  { id: "share", label: "Copy a share link", group: "File" },
  { id: "export-data", label: "Export layer data (CSV, GeoJSON, GeoParquet)…", group: "File" },
  { id: "report", label: "Printable report (PDF)…", group: "File" },
  { id: "offline", label: "Download for offline use", group: "File" },
  { id: "theme-next", label: "Next theme", group: "Appearance" },
  { id: "appearance", label: "Appearance…", group: "Appearance" },
  { id: "coords", label: "Switch coordinates (decimal / DMS)", short: "Decimal or DMS coordinates", group: "Appearance" },
  { id: "help", label: "Keyboard shortcuts and about", group: "Help" },
  { id: "menubar", label: "Go to the menu bar", group: "Help" },
];

/**
 * The menu bar, by command id. "-" is a separator; "@panels", "@layouts"
 * and "@bookmarks" are filled in by the menu bar (the panels with their
 * checks, the layout presets, the project's bookmarks). A menu with no items is hidden until a later phase fills it.
 */
export const MENUS = [
  {
    id: "project",
    label: "Project",
    items: ["new-project", "projects", "versions", "-", "import", "open", "save", "-", "export", "export-data", "report", "share", "-", "regions", "offline"],
  },
  { id: "edit", label: "Edit", items: ["undo", "redo"] },
  {
    id: "view",
    label: "View",
    items: [
      "@panels",
      "-",
      "@layouts",
      "-",
      "@bookmarks",
      "-",
      "tool-pan",
      "tool-identify",
      "tool-select",
      "measure",
      "-",
      "zoom-in",
      "zoom-out",
      "zoom-full",
      "fit",
      "find",
      "locate",
      "-",
      "tilt",
      "graticule",
      "coords",
      "-",
      "appearance",
      "theme-next",
    ],
  },
  { id: "layer", label: "Layer", items: ["add-layer", "add-service", "import", "-", "layers", "style", "attribute-table", "-", "layer-up", "layer-down", "roads-position"] },
  { id: "select", label: "Select", items: ["tool-select", "select-all", "clear-selection", "zoom-selection"] },
  { id: "vector", label: "Vector", items: ["filter-radius", "filter-buffer", "filter-draw", "filter-clear", "-", "count-points"] },
  { id: "raster", label: "Raster", items: [] },
  {
    id: "analysis",
    label: "Analysis",
    items: ["analyze", "run-analysis", "hot-spots", "export-stats", "-", "smooth-rate", "density", "access", "flows", "-", "view-compare"],
  },
  { id: "web", label: "Web", items: ["browser", "add-service"] },
  { id: "help", label: "Help", items: ["palette", "help"] },
];

/** Binds handlers by command id and returns runCommand(id). Unknown ids are ignored. */
export function bindCommands(handlers) {
  return (id) => {
    const run = handlers[id];
    return run ? run() : undefined;
  };
}
