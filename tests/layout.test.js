import assert from "node:assert/strict";
import test from "node:test";
import {
  activate,
  closePane,
  closePanel,
  findPane,
  movePanel,
  normalizeLayout,
  normalizeTree,
  PANEL_IDS,
  paneOf,
  panes,
  placed,
  preset,
  PRESETS,
  restorePanel,
  setCollapsed,
  PANELS,
  setRatio,
  splitPane,
  splits,
  visiblePanels,
} from "../src/ui/layout-tree.js";

const sorted = (list) => [...list].sort();
/** Panels every layout has unless closed (optional ones show only when asked for). */
const REGULAR = PANEL_IDS.filter((id) => !PANELS[id].optional);

test("every preset is valid and places the map", () => {
  for (const name of Object.keys(PRESETS)) {
    const tree = preset(name);
    assert.deepEqual(normalizeTree(tree), tree, name + " is already normal");
    assert.ok(paneOf(tree, "map"), name + " has the map");
    const ids = placed(tree);
    assert.equal(new Set(ids).size, ids.length, name + " places each panel once");
  }
  assert.deepEqual(sorted(placed(preset("workstation"))), sorted(REGULAR));
  assert.deepEqual(sorted(placed(preset("print"))), ["browser", "data", "layers", "map", "print"]);
});

test("optional panels stay out of saved layouts until asked for, and open beside the map", () => {
  const saved = normalizeLayout({ tree: preset("workstation"), known: REGULAR });
  assert.equal(paneOf(saved.tree, "print"), null);
  assert.deepEqual(saved.known, PANEL_IDS);
  const older = normalizeLayout({ tree: preset("workstation"), known: [] });
  assert.equal(paneOf(older.tree, "print"), null);
  const tree = restorePanel(preset("workstation"), "print");
  const host = paneOf(tree, "print");
  assert.deepEqual(host.panels, ["print"]);
  const parent = splits(tree).find((s) => s.b === host);
  assert.equal(parent.dir, "row");
  assert.deepEqual(parent.a.panels, ["map"]);
});

test("the workstation folds SQL and the log below the map", () => {
  const tree = preset("workstation");
  assert.equal(paneOf(tree, "sql").collapsed, true);
  assert.deepEqual(visiblePanels(tree), ["layers", "map", "style", "identify"]);
});

test("normalizeTree drops unknown and repeated panels, empty panes and bad ratios", () => {
  const tree = normalizeTree({
    kind: "split",
    id: "s1",
    dir: "sideways",
    ratio: 7,
    a: { kind: "pane", id: "p1", panels: ["layers", "nope", "layers"], active: "nope" },
    b: { kind: "split", id: "s1", dir: "col", ratio: 0.5, a: { kind: "pane", id: "p2", panels: [] }, b: { kind: "pane", id: "p1", panels: ["style"] } },
  });
  // The map was added back, to the left of everything stored.
  assert.deepEqual(tree.a.panels, ["map"]);
  const stored = tree.b;
  assert.equal(stored.dir, "row");
  assert.equal(stored.ratio, 0.85);
  assert.deepEqual(stored.a.panels, ["layers"]);
  assert.equal(stored.a.active, "layers");
  // The empty pane went, its split collapsed into the other child, and the duplicate id was renamed.
  assert.deepEqual(stored.b.panels, ["style"]);
  const ids = panes(tree).map((p) => p.id);
  assert.equal(new Set(ids).size, ids.length);
  assert.ok(paneOf(tree, "map"));
  assert.deepEqual(normalizeTree(null), preset("workstation"));
});

test("a pane with the map never folds", () => {
  const tree = preset("workstation");
  assert.equal(setCollapsed(tree, paneOf(tree, "map").id, true), tree);
  const folded = normalizeTree({ kind: "pane", id: "x", panels: ["map", "sql"], collapsed: true });
  assert.equal(folded.collapsed, undefined);
});

test("activating a panel unfolds its pane and brings a closed one home", () => {
  let tree = preset("workstation");
  tree = activate(tree, "log");
  assert.equal(paneOf(tree, "log").active, "log");
  assert.equal(paneOf(tree, "log").collapsed, undefined);
  tree = closePanel(tree, "analysis");
  assert.equal(paneOf(tree, "analysis"), null);
  tree = activate(tree, "analysis");
  // Back on the right, after the toolbox (its neighbor in PANELS order).
  assert.deepEqual(paneOf(tree, "analysis").panels.slice(0, 3), ["style", "toolbox", "analysis"]);
  // Identify sits in its own pane below the tools.
  assert.equal(paneOf(tree, "identify").id, "inspect");
});

test("closing the map does nothing; closing a dock's last panel removes the dock", () => {
  let tree = preset("workstation");
  assert.equal(closePanel(tree, "map"), tree);
  tree = closePanel(closePanel(closePanel(tree, "layers"), "browser"), "data");
  assert.equal(findPane(tree, "left"), null);
  // Showing Layers again makes a left dock.
  tree = restorePanel(tree, "layers");
  assert.equal(tree.kind, "split");
  assert.deepEqual(tree.a.panels, ["layers"]);
  assert.equal(tree.ratio, 0.2);
});

test("bottom panels come back below the map, right panels to the right", () => {
  let tree = preset("minimal");
  tree = restorePanel(tree, "sql");
  assert.equal(tree.dir, "col");
  assert.deepEqual(tree.a.panels, ["map"]);
  tree = restorePanel(tree, "style");
  assert.equal(tree.dir, "row");
  assert.deepEqual(tree.b.panels, ["style"]);
  tree = restorePanel(tree, "filter");
  assert.deepEqual(paneOf(tree, "filter").panels, ["style", "filter"]);
});

test("moving and splitting panels", () => {
  let tree = preset("workstation");
  tree = movePanel(tree, "sql", "left");
  assert.deepEqual(paneOf(tree, "sql").panels, ["layers", "browser", "data", "sql"]);
  assert.equal(paneOf(tree, "sql").active, "sql");
  tree = movePanel(tree, "sql", "left", 0);
  assert.deepEqual(paneOf(tree, "sql").panels, ["sql", "layers", "browser", "data"]);
  tree = splitPane(tree, "right", "col", "filter");
  const host = paneOf(tree, "filter");
  assert.deepEqual(host.panels, ["filter"]);
  assert.notEqual(host.id, "right");
  // Splitting a pane by its only panel does nothing.
  assert.equal(splitPane(tree, host.id, "row", "filter"), tree);
});

test("closing a pane gives its panels to a neighbor; the map's pane stays", () => {
  let tree = preset("workstation");
  assert.equal(closePane(tree, paneOf(tree, "map").id), tree);
  tree = closePane(tree, "right");
  assert.equal(findPane(tree, "right"), null);
  assert.ok(paneOf(tree, "style"));
  assert.deepEqual(sorted(placed(tree)), sorted(REGULAR));
});

test("ratios are clamped", () => {
  const tree = setRatio(preset("workstation"), "s1", 0.01);
  assert.equal(tree.ratio, 0.15);
});

test("a stored layout gains panels added since, but keeps closed ones closed", () => {
  const tree = closePanel(preset("workstation"), "filter");
  const kept = normalizeLayout({ tree, known: PANEL_IDS });
  assert.equal(paneOf(kept.tree, "filter"), null);
  const older = normalizeLayout({ tree, known: PANEL_IDS.filter((id) => id !== "filter") });
  assert.ok(paneOf(older.tree, "filter"), "a panel new to this layout is added");
  assert.deepEqual(older.known, PANEL_IDS);
  assert.deepEqual(normalizeLayout(undefined).tree, preset("workstation"));
});
