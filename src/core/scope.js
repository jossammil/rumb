// What a layer can be used for. A tile layer (the national tract map) is for
// viewing: its features have no geometry in the app, so the methods that need
// shapes, distances or the whole layer in memory are off on it, and each says
// why. Pure.

/** The reason shown wherever a tile layer turns something off. */
export const TILE_REASON =
  "This layer is drawn from tiles, for viewing. Statistics, filters, search and Compare run on the counties nationwide, or on one state.";

/** Commands a tile layer turns off (ids from core/commands.js). */
export const SCOPED_COMMANDS = new Set([
  "view-compare",
  "find",
  "filter-radius",
  "filter-buffer",
  "filter-draw",
  "run-analysis",
  "hot-spots",
  "count-points",
  "smooth-rate",
  "access",
  "select-all",
]);

/** The reason for a raster layer from a web service. */
export const RASTER_REASON =
  "This layer is pictures drawn by a web service: it has no features of its own to analyze, filter or search. Make a layer with features the current one.";
/** The reason for a GeoTIFF layer. */
export const GEOTIFF_REASON =
  "This layer is a raster: it has pixels, not features. Click it to read its values; Raster ▸ Zonal statistics and Sample raster values carry them to a layer with features.";

/** { viewOnly, reason, raster } for a layer view (the focus layer). */
export function layerScope(layer) {
  if (layer?.web?.raster) return { viewOnly: true, reason: RASTER_REASON, raster: true };
  if (layer?.raster) return { viewOnly: true, reason: GEOTIFF_REASON, raster: true };
  const viewOnly = !!layer?.meta?.tiled;
  return { viewOnly, reason: viewOnly ? TILE_REASON : null };
}

/** Whether a command can run while `layer` is the focus. */
export const commandAllowed = (id, layer) => !SCOPED_COMMANDS.has(id) || !layerScope(layer).viewOnly;
