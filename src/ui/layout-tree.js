// The workstation's layout as a tree, with no DOM (ported from Pocket R's
// ui/layout-tree.js). A split divides its space between two children (`a`
// gets `ratio`, `b` the rest), side by side ("row") or stacked ("col"). A
// pane shows one or more panels as tabs, and can be collapsed to its tab
// strip. Each panel appears at most once; the map always does. A panel that
// is closed comes back in its home dock (left, right or bottom), which is
// made again if it is gone. Pure: unit-tested in tests/layout.test.js.

/**
 * Every panel: its tab label, icon, home dock and the command key that
 * shows it. A panel at home in the centre opens beside the map.
 */
export const PANELS = {
  map: { label: "Map", icon: "map", home: "center" },
  layers: { label: "Layers", icon: "layers", home: "left", key: "L" },
  browser: { label: "Browser", icon: "globe", home: "left" },
  data: { label: "Data", icon: "data", home: "left" },
  style: { label: "Properties", icon: "sliders", home: "right", key: "S" },
  toolbox: { label: "Toolbox", icon: "tool", home: "right" },
  analysis: { label: "Analysis", icon: "cluster", home: "right", key: "A" },
  filter: { label: "Filter", icon: "filter", home: "right", key: "C" },
  identify: { label: "Identify", icon: "inspect", home: "right" },
  compare: { label: "Compare", icon: "chart", home: "right" },
  table: { label: "Table", icon: "table", home: "bottom" },
  sql: { label: "SQL", icon: "code", home: "bottom" },
  log: { label: "Log", icon: "list", home: "bottom" },
  // Optional panels show only when asked for, never in a saved layout on their own.
  r: { label: "R", icon: "code", home: "bottom", optional: true },
  print: { label: "Print layout", icon: "page", home: "center", optional: true },
  story: { label: "Story", icon: "story", home: "left", optional: true },
};
export const PANEL_IDS = Object.keys(PANELS);
/** The map is always in the layout. */
export const CORE = ["map"];
export const closable = (id) => !!PANELS[id] && !CORE.includes(id);
const HOME_ORDER = (home) => PANEL_IDS.filter((id) => PANELS[id].home === home);

const pane = (id, panels, active = panels[0], collapsed = false) => ({
  kind: "pane",
  id,
  panels: [...panels],
  active,
  ...(collapsed ? { collapsed: true } : {}),
});
const split = (id, dir, ratio, a, b) => ({ kind: "split", id, dir, ratio, a, b });

const left = (active = "layers") => pane("left", ["layers", "browser", "data"], active);
const bottom = (active = "table", collapsed = true) => pane("bottom", ["table", "sql", "log"], active, collapsed);
// The right dock: tools above, Identify (the selected feature and analysis results) below.
const right = (panels, ratio = 0.6) => split("s4", "col", ratio, pane("right", panels), pane("inspect", ["identify"]));
const TOOLS = ["style", "toolbox", "analysis", "filter", "compare"];

/**
 * Named layouts. Workstation is the default: layers on the left, the map
 * with SQL and the log folded below it, style and analysis on the right
 * above Identify.
 */
export const PRESETS = {
  workstation: {
    label: "Workstation",
    tree: () => split("s1", "row", 0.2, left(), split("s2", "row", 0.74, split("s3", "col", 0.72, pane("center", ["map"]), bottom()), right(TOOLS))),
  },
  compare: {
    label: "Compare areas",
    tree: () =>
      split("s1", "row", 0.18, left(), split("s2", "row", 0.56, split("s3", "col", 0.72, pane("center", ["map"]), bottom()), right(["compare", "style", "toolbox", "analysis", "filter"], 0.75))),
  },
  data: {
    label: "Data and SQL",
    tree: () => split("s1", "row", 0.26, left("data"), split("s2", "row", 0.76, split("s3", "col", 0.45, pane("center", ["map"]), bottom("sql", false)), right(TOOLS))),
  },
  minimal: { label: "Map only", tree: () => pane("center", ["map"]) },
  print: {
    label: "Print layout",
    tree: () => split("s1", "row", 0.18, left(), split("s2", "row", 0.36, pane("center", ["map"]), pane("print", ["print"]))),
  },
};
export const DEFAULT_PRESET = "workstation";

/** Every pane, in reading order. */
export function panes(node) {
  if (!node) return [];
  return node.kind === "pane" ? [node] : [...panes(node.a), ...panes(node.b)];
}
export function splits(node) {
  if (!node || node.kind === "pane") return [];
  return [node, ...splits(node.a), ...splits(node.b)];
}
export const paneOf = (tree, panel) => panes(tree).find((p) => p.panels.includes(panel)) || null;
export const findPane = (tree, id) => panes(tree).find((p) => p.id === id) || null;
/** The panels in the layout, in reading order. */
export const placed = (tree) => panes(tree).flatMap((p) => p.panels);

function nextId(tree, prefix) {
  const used = new Set([...panes(tree), ...splits(tree)].map((n) => n.id));
  let n = 1;
  while (used.has(prefix + n)) n++;
  return prefix + n;
}

const clampRatio = (r) => (Number.isFinite(Number(r)) ? Math.min(0.85, Math.max(0.15, Number(r))) : 0.5);

/**
 * Makes any stored or edited tree valid: known panels only, each once, no
 * empty panes, ratios in range, unique ids, and the map somewhere. Panels in
 * `add` that are missing go back to their home dock.
 */
export function normalizeTree(input, { add = CORE } = {}) {
  const seen = new Set();
  const ids = new Set();
  const freshId = (wanted, prefix) => {
    let id = typeof wanted === "string" && /^[a-z][a-z0-9-]{0,23}$/.test(wanted) && !ids.has(wanted) ? wanted : null;
    if (!id) {
      let n = 1;
      while (ids.has(prefix + n)) n++;
      id = prefix + n;
    }
    ids.add(id);
    return id;
  };
  const clean = (node) => {
    if (!node || typeof node !== "object") return null;
    if (node.kind === "pane") {
      const list = [];
      for (const p of Array.isArray(node.panels) ? node.panels : [])
        if (PANELS[p] && !seen.has(p)) {
          seen.add(p);
          list.push(p);
        }
      if (!list.length) return null;
      // A pane holding the map never folds away.
      return pane(freshId(node.id, "p"), list, list.includes(node.active) ? node.active : list[0], node.collapsed === true && !list.includes("map"));
    }
    if (node.kind === "split") {
      const a = clean(node.a),
        b = clean(node.b);
      if (!a || !b) return a || b;
      return split(freshId(node.id, "s"), node.dir === "col" ? "col" : "row", clampRatio(node.ratio), a, b);
    }
    return null;
  };
  let tree = clean(input);
  if (!tree) return PRESETS[DEFAULT_PRESET].tree();
  for (const panel of add) if (PANELS[panel] && !seen.has(panel)) tree = restorePanel(tree, panel);
  return tree;
}

function replace(node, target, replacement) {
  if (node === target) return replacement;
  if (node.kind === "pane") return node;
  return { ...node, a: replace(node.a, target, replacement), b: replace(node.b, target, replacement) };
}

function removeEmpty(node) {
  if (!node) return null;
  if (node.kind === "pane") return node;
  const a = removeEmpty(node.a),
    b = removeEmpty(node.b);
  if (!a || !b) return a || b;
  return { ...node, a, b };
}

function removePanelFrom(tree, panel) {
  const host = paneOf(tree, panel);
  if (!host) return tree;
  const panels = host.panels.filter((p) => p !== panel);
  return removeEmpty(
    replace(tree, host, panels.length ? pane(host.id, panels, host.active === panel ? panels[0] : host.active, host.collapsed) : null),
  );
}

/** The pane that holds a home dock's panels: the one with most of them. */
export function homePane(tree, home) {
  const members = HOME_ORDER(home);
  let best = null,
    score = 0;
  for (const p of panes(tree)) {
    const n = p.panels.filter((id) => members.includes(id)).length;
    if (n > score) {
      best = p;
      score = n;
    }
  }
  return best;
}

/**
 * Puts a panel that is not in the layout back in its home dock, after its
 * neighbors in PANELS order. A dock that is gone is made again: left and
 * right beside everything, bottom below the map.
 */
export function restorePanel(tree, panel) {
  if (!PANELS[panel] || paneOf(tree, panel)) return tree;
  const home = PANELS[panel].home;
  const center = home === "center" && paneOf(tree, "map");
  if (center) {
    return replace(tree, center, split(nextId(tree, "s"), "row", 0.4, center, pane(nextId(tree, "p"), [panel])));
  }
  const host = homePane(tree, home);
  if (host) {
    const order = HOME_ORDER(home);
    const list = [...host.panels];
    const before = order.slice(0, order.indexOf(panel)).reverse().find((p) => list.includes(p));
    list.splice(before ? list.indexOf(before) + 1 : 0, 0, panel);
    return replace(tree, host, pane(host.id, list, host.active, host.collapsed));
  }
  const fresh = pane(nextId(tree, "p"), [panel]);
  if (home === "left") return split(nextId(tree, "s"), "row", 0.2, fresh, tree);
  if (home === "center") return split(nextId(tree, "s"), "row", 0.7, fresh, tree);
  if (home === "bottom") {
    const center = paneOf(tree, "map");
    return replace(tree, center, split(nextId(tree, "s"), "col", 0.72, center, fresh));
  }
  return split(nextId(tree, "s"), "row", 0.76, tree, fresh);
}

/** Shows a panel as its pane's current tab, unfolding the pane; adds it back if it was closed. */
export function activate(tree, panel) {
  if (!PANELS[panel]) return tree;
  const next = restorePanel(tree, panel);
  const host = paneOf(next, panel);
  if (host.active === panel && !host.collapsed) return next;
  return replace(next, host, pane(host.id, host.panels, panel));
}

/** Folds a pane to its tab strip, or unfolds it. The map's pane never folds. */
export function setCollapsed(tree, paneId, collapsed) {
  const host = findPane(tree, paneId);
  if (!host || host.panels.includes("map") || !!host.collapsed === !!collapsed) return tree;
  return replace(tree, host, pane(host.id, host.panels, host.active, collapsed));
}

/**
 * Moves a panel into a pane as a tab at `index` (default: last). Within its
 * own pane this reorders it.
 */
export function movePanel(tree, panel, paneId, index = Infinity) {
  if (!PANELS[panel]) return tree;
  const target = findPane(tree, paneId);
  if (!target) return tree;
  if (target.panels.includes(panel)) {
    if (index === Infinity) return activate(tree, panel);
    const list = target.panels.filter((p) => p !== panel);
    const from = target.panels.indexOf(panel);
    const at = Math.max(0, Math.min(index > from ? index - 1 : index, list.length));
    list.splice(at, 0, panel);
    return replace(tree, target, pane(target.id, list, panel));
  }
  let next = removePanelFrom(tree, panel);
  const host = findPane(next, paneId);
  if (!host) return normalizeTree(next);
  const list = [...host.panels];
  list.splice(Math.max(0, Math.min(index, list.length)), 0, panel);
  next = replace(next, host, pane(host.id, list, panel));
  return normalizeTree(next);
}

/** Splits a pane: the panel moves into a new pane beside ("row") or below ("col") it. */
export function splitPane(tree, paneId, dir, panel) {
  const host = findPane(tree, paneId);
  if (!host || !PANELS[panel]) return tree;
  if (host.panels.length === 1 && host.panels[0] === panel) return tree;
  let next = removePanelFrom(tree, panel);
  const target = findPane(next, paneId);
  if (!target) return normalizeTree(next);
  const fresh = pane(nextId(next, "p"), [panel]);
  next = replace(next, target, split(nextId(next, "s"), dir === "col" ? "col" : "row", 0.5, pane(target.id, target.panels, target.active), fresh));
  return normalizeTree(next);
}

/** Closes a pane: its panels join the nearest pane. The map's pane stays. */
export function closePane(tree, paneId) {
  const host = findPane(tree, paneId);
  if (!host || host.panels.includes("map") || panes(tree).length < 2) return tree;
  let next = removeEmpty(replace(tree, host, null));
  const order = panes(tree),
    index = order.indexOf(host),
    remaining = new Set(panes(next).map((p) => p.id));
  let neighbor = null;
  for (let d = 1; d < order.length && !neighbor; d++)
    for (const i of [index - d, index + d]) if (!neighbor && order[i] && remaining.has(order[i].id)) neighbor = findPane(next, order[i].id);
  neighbor ||= panes(next)[0];
  next = replace(next, neighbor, pane(neighbor.id, [...neighbor.panels, ...host.panels], neighbor.active, neighbor.collapsed));
  return normalizeTree(next);
}

/** Closes a panel (any but the map). Showing it again brings it back to its home dock. */
export function closePanel(tree, panel) {
  if (!closable(panel)) return tree;
  return normalizeTree(removePanelFrom(tree, panel));
}

export function setRatio(tree, splitId, ratio) {
  const target = splits(tree).find((s) => s.id === splitId);
  if (!target) return tree;
  return replace(tree, target, { ...target, ratio: clampRatio(ratio) });
}

/** The panels on screen: each unfolded pane's active tab. */
export const visiblePanels = (tree) => panes(tree).filter((p) => !p.collapsed).map((p) => p.active);

export function preset(name) {
  return normalizeTree((PRESETS[name] || PRESETS[DEFAULT_PRESET]).tree());
}

/**
 * A stored layout ({ tree, known }) made valid. Panels added to rumb since
 * it was saved (not in `known`) join their home docks, optional ones apart;
 * panels the user closed stay closed.
 */
export function normalizeLayout(raw) {
  const stored = raw && typeof raw === "object" ? raw : {};
  if (!stored.tree) return { tree: preset(DEFAULT_PRESET), known: [...PANEL_IDS] };
  const known = Array.isArray(stored.known) ? stored.known.filter((id) => PANELS[id]) : [];
  const added = PANEL_IDS.filter((id) => !known.includes(id) && !PANELS[id].optional);
  return { tree: normalizeTree(stored.tree, { add: [...CORE, ...added] }), known: [...PANEL_IDS] };
}
