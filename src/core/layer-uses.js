// What in a project uses a layer, and the project without it (Layers panel,
// Delete from project). Pure: tests/core.test.js.

const plain = (text) => String(text || "").toLowerCase();

/**
 * What still uses a layer that is off the map, as text: "2 scenes in the
 * story “Access”", "the print layout “Handout”", "the layer “Joined”". A
 * query layer uses the boundary view or editable table its SQL names.
 */
export function layerUses(state, layer) {
  const uses = [];
  const { id } = layer;
  for (const story of state.stories || []) {
    const n = (story.scenes || []).filter((s) => (s.stage?.snapshot?.stack || []).some((e) => e?.id === id)).length;
    if (n) uses.push(n + (n === 1 ? " scene" : " scenes") + " in the story “" + story.title + "”");
  }
  for (const l of state.layouts || [])
    if ((l.items || []).some((i) => i.scene?.layers?.includes(id) || i.layers?.includes(id))) uses.push("the print layout “" + l.name + "”");
  const table = layer.editable?.table || (layer.geo ? id : null);
  if (table)
    for (const l of state.layers || [])
      if (l.id !== id && (plain(l.sql).match(/[\w.-]+/g) || []).includes(plain(table))) uses.push("the layer “" + l.name + "”");
  return uses;
}

/** The store patch that takes a layer, its view settings and its comparison out of the project. */
export function withoutProjectLayer(state, id) {
  const without = (obj) => Object.fromEntries(Object.entries(obj || {}).filter(([k]) => k !== id));
  return {
    layers: state.layers.filter((l) => l.id !== id),
    layerViews: without(state.layerViews),
    comparisons: without(state.comparisons),
  };
}
