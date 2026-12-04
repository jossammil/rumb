// Colours for print on paper: the map in Workstation light's map colours
// (styles/tokens.css, :root[data-theme="workstation-light"]), so a layout
// prints light whatever theme is on screen, and the ink for its text and
// lines. tests/print.test.js checks they match the tokens.
export const PAPER_COLORS = {
  water: "#d3e3ee",
  land: "#f6f5f1",
  river: "#a7c5da",
  boundary: "#8b919a",
  outline: "#ffffff",
  label: "#3b4048",
  region: "#80868f",
  halo: "#ffffff",
  town: "#3b4048",
  neighbor: "#1a66c9",
  selected: "#e8590c",
  pointStroke: "#ffffff",
  accent: "#1a66c9",
  info: "#1a66c9",
  road: "#b9a47e",
  roadMinor: "#d9cfbb",
};

/** Page colours: the paper, its ink, quieter ink and thin rules. */
export const INK = { paper: "#ffffff", ink: "#1d2125", muted: "#5b616a", rule: "#8b919a" };

/** The CSS custom property each paper colour comes from. */
export const PAPER_TOKENS = {
  water: "--map-water",
  land: "--map-land",
  river: "--map-river",
  boundary: "--map-boundary",
  outline: "--map-outline",
  label: "--map-label",
  region: "--map-region-label",
  halo: "--map-halo",
  town: "--map-town",
  neighbor: "--map-neighbor",
  selected: "--map-selected",
  pointStroke: "--map-point-stroke",
  accent: "--accent",
  info: "--sem-info",
  road: "--map-road",
  roadMinor: "--map-road-minor",
};
