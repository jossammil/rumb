// Per-scene geometry and look deduplication for exported stories.
// Multi-scene stories over the same layer ship ONE copy of the GeoJSON
// geometry, with per-scene style columns (__c1, __c2, ...) attached to the
// shared features and each scene's MapLibre expressions rewritten to match.
// Pure: tests/story.test.js.

export const RUMB_STYLE_PROPS = ["__rumb_color", "__rumb_size", "__rumb_out", "__rumb_unreliable"];
const STYLE_SET = new Set(RUMB_STYLE_PROPS);
const PREFIX = {
  __rumb_color: "__c",
  __rumb_size: "__s",
  __rumb_out: "__o",
  __rumb_unreliable: "__u",
};
const WORKING = new Set(["cmp", "selection", "sketch", "locate"]);
const LEGACY_FILTER_OPS = new Set(["==", "!=", "<", "<=", ">", ">=", "in", "!in", "has", "!has"]);

/** Rewrites MapLibre expressions/filters so __rumb_* property lookups point to deduplicated columns. */
export function rewriteExpressions(value, propMap) {
  if (!propMap || !Object.keys(propMap).length || value == null || typeof value !== "object") return value;
  if (Array.isArray(value)) {
    if (value.length === 2 && (value[0] === "get" || value[0] === "has") && typeof value[1] === "string" && propMap[value[1]]) {
      return [value[0], propMap[value[1]]];
    }
    if (value.length >= 2 && typeof value[0] === "string" && LEGACY_FILTER_OPS.has(value[0]) && typeof value[1] === "string" && propMap[value[1]]) {
      return [value[0], propMap[value[1]], ...value.slice(2).map((v) => rewriteExpressions(v, propMap))];
    }
    return value.map((v) => rewriteExpressions(v, propMap));
  }
  const out = {};
  for (const [k, v] of Object.entries(value)) out[k] = rewriteExpressions(v, propMap);
  return out;
}

function valuesEqual(a, b) {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
  return true;
}

function stripStyleProps(feature) {
  const props = {};
  if (feature.properties) {
    for (const [k, v] of Object.entries(feature.properties)) {
      if (!STYLE_SET.has(k)) props[k] = v;
    }
  }
  const out = { type: "Feature", geometry: feature.geometry ?? null, properties: props };
  if (feature.id !== undefined) out.id = feature.id;
  return out;
}

/**
 * Deduplicates GeoJSON geometries and non-GeoJSON sources across captured map scenes.
 * - sceneCaptures: [{ sceneId, style, layers, legend, credits, view, rumbUrl? }]
 * → {
 *     sharedGeojson: Map<sourceId, FeatureCollection>,
 *     sharedSources: Record<sourceId, SourceDef>,
 *     scenes: [{ sceneId, styleLayers, sourceRefs, layers, legend, credits, view, rumbUrl? }]
 *   }
 */
export function dedupeLooks(sceneCaptures) {
  const sharedGeojson = new Map();
  const sharedSources = {};
  // baseSourceId -> [{ canonicalId, staticJson, collection, columns: Map<prop, [{ col, values }]>, nextCol }]
  const geoVariants = new Map();
  // baseSourceId -> [{ canonicalId, json }]
  const otherVariants = new Map();

  const scenes = [];

  for (const capture of sceneCaptures) {
    const style = capture.style || { sources: {}, layers: [] };
    const rawSources = style.sources || {};
    const rawLayers = (style.layers || []).filter((l) => {
      if (!l.source) return true;
      if (WORKING.has(l.source) || !rawSources[l.source]) return false;
      return !(l.source === "graticule" && l.layout?.visibility === "none");
    });
    const usedSources = new Set(rawLayers.map((l) => l.source).filter(Boolean));
    const sourceRewrite = new Map();

    for (const sourceId of usedSources) {
      const source = rawSources[sourceId];
      if (!source) continue;

      if (source.type === "geojson" && source.data && typeof source.data === "object" && Array.isArray(source.data.features)) {
        const features = source.data.features;
        const staticFeatures = features.map(stripStyleProps);
        const staticJson = JSON.stringify(staticFeatures);

        let variants = geoVariants.get(sourceId);
        if (!variants) {
          variants = [];
          geoVariants.set(sourceId, variants);
        }
        let variant = variants.find((v) => v.staticJson === staticJson);
        if (!variant) {
          const canonicalId = variants.length === 0 ? sourceId : `${sourceId}~${variants.length + 1}`;
          const collection = { type: "FeatureCollection", features: staticFeatures };
          variant = {
            canonicalId,
            staticJson,
            collection,
            columns: new Map(),
            nextCol: { __rumb_color: 0, __rumb_size: 0, __rumb_out: 0, __rumb_unreliable: 0 },
          };
          variants.push(variant);
          sharedGeojson.set(canonicalId, collection);
          const { data: _data, ...opts } = source;
          sharedSources[canonicalId] = { ...opts, type: "geojson", asset: canonicalId };
        }

        const propMap = {};
        for (const prop of RUMB_STYLE_PROPS) {
          let hasAny = false;
          const values = new Array(features.length);
          for (let i = 0; i < features.length; i++) {
            const v = features[i].properties?.[prop];
            values[i] = v;
            if (v !== undefined) hasAny = true;
          }
          if (!hasAny) continue;

          let cols = variant.columns.get(prop);
          if (!cols) {
            cols = [];
            variant.columns.set(prop, cols);
          }
          let match = cols.find((c) => valuesEqual(c.values, values));
          if (!match) {
            const col = PREFIX[prop] + ++variant.nextCol[prop];
            for (let i = 0; i < values.length; i++) {
              if (values[i] !== undefined) variant.collection.features[i].properties[col] = values[i];
            }
            match = { col, values };
            cols.push(match);
          }
          propMap[prop] = match.col;
        }
        sourceRewrite.set(sourceId, { canonicalId: variant.canonicalId, propMap });
      } else {
        const json = JSON.stringify(source);
        let variants = otherVariants.get(sourceId);
        if (!variants) {
          variants = [];
          otherVariants.set(sourceId, variants);
        }
        let variant = variants.find((v) => v.json === json);
        if (!variant) {
          const canonicalId = variants.length === 0 ? sourceId : `${sourceId}~${variants.length + 1}`;
          variant = { canonicalId, json };
          variants.push(variant);
          sharedSources[canonicalId] = JSON.parse(json);
        }
        sourceRewrite.set(sourceId, { canonicalId: variant.canonicalId, propMap: null });
      }
    }

    const styleLayers = rawLayers.map((layer) => {
      if (!layer.source) return layer;
      const rw = sourceRewrite.get(layer.source);
      if (!rw) return layer;
      const next = { ...layer, source: rw.canonicalId };
      if (rw.propMap && Object.keys(rw.propMap).length) {
        if (next.paint) next.paint = rewriteExpressions(next.paint, rw.propMap);
        if (next.layout) next.layout = rewriteExpressions(next.layout, rw.propMap);
        if (next.filter) next.filter = rewriteExpressions(next.filter, rw.propMap);
      }
      return next;
    });

    const sourceRefs = [...new Set(styleLayers.map((l) => l.source).filter(Boolean))];
    const layers = (capture.layers || []).map((l) => {
      const rw = l.tiled?.source ? sourceRewrite.get(l.tiled.source) : null;
      return rw ? { ...l, tiled: { ...l.tiled, source: rw.canonicalId } } : l;
    });

    scenes.push({
      sceneId: capture.sceneId,
      styleLayers,
      sourceRefs,
      layers,
      legend: capture.legend || [],
      credits: capture.credits || "",
      view: capture.view,
      ...(capture.rumbUrl ? { rumbUrl: capture.rumbUrl } : {}),
    });
  }

  return { sharedGeojson, sharedSources, scenes };
}
