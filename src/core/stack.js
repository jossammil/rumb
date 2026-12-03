// The layer stack: which layers the map draws, in which order (bottom to top),
// and whether each is shown. The current layer (state.active) is the one the
// properties, inspector and analysis act on; it is always in the stack, and
// can be hidden like any other. Layers may sit in groups (state.groups:
// { id, name, open, visible }); an entry's `group` names its group, and a
// group's layers are always next to each other in the stack. A hidden group
// hides its layers. Every function returns new arrays and leaves its input alone.

/** A stack entry with its defaults. */
export const stackEntry = (id, extra = {}) => ({ id, visible: true, ...extra });

/** Adds a layer on top, or leaves the stack as it is when the layer is there. */
export const withLayer = (stack, id, extra) =>
  stack.some((e) => e.id === id) ? stack : [...stack, stackEntry(id, extra)];

export const withoutLayer = (stack, id) => stack.filter((e) => e.id !== id);

/**
 * Moves a layer up (+1, toward the top) or down (-1). Inside a group it
 * swaps with its neighbor; at the group's edge it steps out of the group; a
 * layer outside groups steps over a whole group.
 */
export function moveLayer(stack, id, delta) {
  const i = stack.findIndex((e) => e.id === id),
    j = i + delta;
  if (i < 0) return stack;
  const e = stack[i],
    n = stack[j];
  // At the group's edge (or the stack's), a grouped layer steps out of the group.
  if (e.group && n?.group !== e.group) {
    const { group, ...rest } = e;
    return stack.map((x) => (x === e ? rest : x));
  }
  if (!n) return stack;
  if (!e.group && n.group) {
    // Past the whole group: its far end in the direction of travel.
    let k = j;
    while (stack[k + delta]?.group === n.group) k += delta;
    // Taking the layer out shifts the far end down by one when it lay below; either way it lands at k.
    const without = stack.filter((x) => x !== e);
    without.splice(k, 0, e);
    return without;
  }
  const next = [...stack];
  [next[i], next[j]] = [next[j], next[i]];
  return next;
}

export const setVisible = (stack, id, visible) =>
  stack.map((e) => (e.id === id ? { ...e, visible } : e));

export const updateEntry = (stack, id, patch) =>
  stack.map((e) => (e.id === id ? { ...e, ...patch } : e));

/**
 * A saved stack made safe: well-formed entries, no duplicates, only known
 * layers (when `known(id)` is given), the current layer always present, and
 * groups (when `groups` is given) that exist and keep their layers together.
 */
export function normalizeStack(stack, active, known = () => true, groups = null) {
  const seen = new Set();
  const ids = groups && new Set(groups.map((g) => g.id));
  const out = [];
  for (const e of Array.isArray(stack) ? stack : []) {
    const id = typeof e === "string" ? e : e?.id;
    if (typeof id !== "string" || seen.has(id) || !known(id)) continue;
    seen.add(id);
    const entry = stackEntry(id, typeof e === "object" ? { ...e, id, visible: e.visible !== false } : {});
    if (entry.group !== undefined && !(ids ? ids.has(entry.group) : typeof entry.group === "string")) delete entry.group;
    out.push(entry);
  }
  if (!seen.has(active)) out.push(stackEntry(active));
  return together(out);
}

/** Each group's layers moved next to its topmost one, keeping their order. */
export function together(stack) {
  const top = new Map();
  stack.forEach((e, i) => e.group && top.set(e.group, i));
  const out = [];
  stack.forEach((e, i) => {
    if (e.group && top.get(e.group) !== i) return;
    if (e.group) out.push(...stack.filter((x) => x.group === e.group));
    else out.push(e);
  });
  return out;
}

/** Groups made safe: unique ids, a name, open and visible flags. At most 40. */
export function normalizeGroups(groups) {
  const seen = new Set();
  const out = [];
  for (const g of Array.isArray(groups) ? groups.slice(0, 40) : []) {
    if (!g || typeof g.id !== "string" || seen.has(g.id)) continue;
    seen.add(g.id);
    out.push({ id: g.id, name: String(g.name || "Group").slice(0, 80), open: g.open !== false, visible: g.visible !== false });
  }
  return out;
}

/** A new group's id, unused by `groups`. */
export function groupId(groups) {
  let n = groups.length + 1;
  while (groups.some((g) => g.id === "g" + n)) n++;
  return "g" + n;
}

/**
 * Puts layers in a new group, where the topmost of them sits.
 * Returns { stack, groups, id }.
 */
export function groupLayers(stack, groups, ids, name = "Group") {
  const id = groupId(groups);
  const pick = new Set(ids);
  return {
    id,
    groups: [...groups, { id, name, open: true, visible: true }],
    stack: together(stack.map((e) => (pick.has(e.id) ? { ...e, group: id } : e))),
  };
}

/** Removes a group; its layers stay on the map, out of any group. */
export function ungroup(stack, groups, id) {
  return {
    groups: groups.filter((g) => g.id !== id),
    stack: stack.map((e) => {
      if (e.group !== id) return e;
      const { group, ...rest } = e;
      return rest;
    }),
  };
}

export const updateGroup = (groups, id, patch) => groups.map((g) => (g.id === id ? { ...g, ...patch } : g));

/** Whether a layer is drawn: shown itself and in a shown group (or none). */
export function isShown(entry, groups = []) {
  if (!entry?.visible) return false;
  return !entry.group || groups.find((g) => g.id === entry.group)?.visible !== false;
}

/**
 * The layer tree as the Layers panel lists it, top first: layers and groups,
 * each group with its layers (top first). Empty groups come first.
 * [{ kind: "group", group, layers: [entry] } | { kind: "layer", entry }]
 */
export function treeRows(stack, groups = []) {
  const rows = [],
    placed = new Set();
  for (const e of [...stack].reverse()) {
    const g = e.group && groups.find((x) => x.id === e.group);
    if (!g) rows.push({ kind: "layer", entry: e });
    else if (!placed.has(g.id)) {
      placed.add(g.id);
      rows.push({ kind: "group", group: g, layers: [...stack].reverse().filter((x) => x.group === g.id) });
    }
  }
  const empty = groups.filter((g) => !placed.has(g.id)).map((group) => ({ kind: "group", group, layers: [] }));
  return [...empty, ...rows];
}

/**
 * Moves a layer next to another in the tree (a drag): `where` is "above" or
 * "below" the target layer, and the layer joins the target's group. With a
 * group as the target ({ group }), it goes to the top of that group; beside
 * one ({ beside }), above or below the whole group, outside it.
 */
export function dropLayer(stack, id, target, where = "above") {
  const moving = stack.find((e) => e.id === id);
  if (!moving || target.id === id) return stack;
  const rest = stack.filter((e) => e.id !== id);
  let i, group;
  if (target.beside) {
    const span = rest.map((e, k) => (e.group === target.beside ? k : -1)).filter((k) => k >= 0);
    if (!span.length) return stack;
    i = where === "above" ? span.at(-1) + 1 : span[0];
  } else if (target.group) {
    group = target.group;
    const members = rest.map((e, k) => (e.group === group ? k : -1)).filter((k) => k >= 0);
    i = members.length ? members.at(-1) + 1 : rest.length;
  } else {
    const t = rest.findIndex((e) => e.id === target.id);
    if (t < 0) return stack;
    group = rest[t].group;
    // The stack runs bottom to top: "above" in the tree is after in the stack.
    i = where === "above" ? t + 1 : t;
  }
  const { group: _, ...plain } = moving;
  const entry = group ? { ...plain, group } : plain;
  return together([...rest.slice(0, i), entry, ...rest.slice(i)]);
}

/**
 * Moves a group's layers next to a layer or group in the tree (a drag):
 * `where` is "above" or "below". A target inside another group stands for
 * that whole group.
 */
export function dropGroup(stack, id, target, where = "above") {
  const block = stack.filter((e) => e.group === id);
  if (!block.length) return stack;
  const rest = stack.filter((e) => e.group !== id);
  const into = target.group || rest.find((e) => e.id === target.id)?.group;
  if (into === id || (!into && !rest.some((e) => e.id === target.id))) return stack;
  const span = rest.map((e, k) => ((into ? e.group === into : e.id === target.id) ? k : -1)).filter((k) => k >= 0);
  const i = where === "above" ? span.at(-1) + 1 : span[0];
  return [...rest.slice(0, i), ...block, ...rest.slice(i)];
}

/**
 * Moves a whole group one step up (+1) or down (-1) in the tree, past the
 * next layer or group.
 */
export function moveGroup(stack, id, delta) {
  const rows = treeRows(stack, [...new Set(stack.map((e) => e.group).filter(Boolean))].map((g) => ({ id: g, visible: true })))
    .filter((r) => r.kind === "layer" || r.layers.length)
    .reverse(); // bottom first
  const i = rows.findIndex((r) => r.kind === "group" && r.group.id === id),
    j = i + delta;
  if (i < 0 || j < 0 || j >= rows.length) return stack;
  [rows[i], rows[j]] = [rows[j], rows[i]];
  return rows.flatMap((r) => (r.kind === "layer" ? [r.entry] : [...r.layers].reverse()));
}

/** Ids of the layers to draw, bottom to top. */
export const drawnIds = (stack, groups = []) => stack.filter((e) => isShown(e, groups)).map((e) => e.id);
