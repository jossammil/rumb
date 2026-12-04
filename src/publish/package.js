// A web map package (Project ▸ Publish ▸ Web map package): the map as a
// folder of static files that any web server can host, drawn by a small
// viewer (src/viewer/viewer.js) with no DuckDB and nothing of rumb's site.
// This module turns the map's style (map.js printStyle) into map.json and
// the data files beside it. Pure: tests/publish.test.js.

/** What map.json says it is; the viewer refuses other formats and newer versions. */
export const PACKAGE_FORMAT = "rumb-map";
export const PACKAGE_VERSION = 1;
/** Packages larger than this get a warning before they are saved. */
export const LARGE_PACKAGE = 100 * 1024 * 1024;
/** GeoJSON larger than this goes to a file of its own; smaller stays in map.json. */
const INLINE_LIMIT = 4096;
/** Sources that are working marks in rumb, not part of the map. */
const WORKING = new Set(["cmp", "selection", "sketch", "locate"]);

/** A file name from an id: letters, digits, dots, dashes and underscores. */
export const fileName = (id) =>
  String(id)
    .replace(/[^A-Za-z0-9._-]+/g, "-")
    .replace(/^[-.]+|-+$/g, "")
    .slice(0, 60) || "layer";

/** A data file's path for a source: layers by their id, the backdrop under basemap-. */
function dataPath(sourceId, used) {
  const base = sourceId.startsWith("lyr-") ? "layer-" + fileName(sourceId.slice(4)) : "basemap-" + fileName(sourceId);
  let name = base,
    n = 2;
  while (used.has(name)) name = base + "-" + n++;
  used.add(name);
  return "data/" + name + ".geojson";
}

const hidden = (layer) => layer.layout?.visibility === "none";

/**
 * The package's map.json and data files from the map as it is drawn.
 * - style: map.js printStyle() (no camera, no working marks)
 * - layers: the stack top first, [{ id, name, visible, popup, tiled }] where
 *   tiled is { sourceLayer, states: { featureId: { color, out, unreliable } } }
 *   for national tiles, whose colours a style cannot hold
 * - images: raster layer id → { path, coordinates } for pictures that replace
 *   its tiles; a raster with none is left out
 * - base: rumb's own address, for tiles the package links to rather than holds
 * → { map, files: [{ path, text }], left: [layer names left out] }
 */
export function packageMap({ style, layers, images = {}, base, view, title = "", subtitle = "", credits = "", legend = [], made = "" }) {
  const files = [],
    used = new Set(),
    left = [];
  const sources = {};
  // The raster tiles rumb makes in its worker (cog://) travel as pictures, or not at all.
  const replaced = new Map();
  for (const [id, source] of Object.entries(style.sources || {})) {
    if (WORKING.has(id)) continue;
    const local = (source.tiles || []).some((t) => /^cog:\/\//.test(t)) || /^cog:\/\//.test(source.url || "");
    if (local) {
      const layerId = id.startsWith("lyr-") ? id.slice(4) : null;
      const image = layerId && source.type === "raster" ? images[layerId] : null;
      if (!image) continue;
      sources[id] = { type: "image", url: image.path, coordinates: image.coordinates };
      replaced.set(id, layerId);
      continue;
    }
    if (source.type === "geojson" && source.data && typeof source.data === "object") {
      const text = JSON.stringify(source.data);
      if (text.length > INLINE_LIMIT) {
        const path = dataPath(id, used);
        files.push({ path, text });
        sources[id] = { ...source, data: path };
        continue;
      }
    }
    if (source.type === "geojson" && typeof source.data === "string") {
      sources[id] = { ...source, data: absolute(source.data, base) };
      continue;
    }
    // Tiles by address: PMTiles and web services stay where they are, made absolute.
    sources[id] = { ...source };
    if (source.url) sources[id].url = absoluteTiles(source.url, base);
    if (source.tiles) sources[id].tiles = source.tiles.map((t) => absoluteTiles(t, base));
  }
  const styleLayers = (style.layers || []).filter((layer) => {
    if (!layer.source) return true;
    if (!sources[layer.source]) return false;
    // A hidden graticule is a setting, not part of the map.
    return !(layer.source === "graticule" && hidden(layer));
  });
  // Sources nothing draws any more go too.
  const drawn = new Set(styleLayers.map((l) => l.source).filter(Boolean));
  for (const id of Object.keys(sources)) if (!drawn.has(id)) delete sources[id];
  const outFiles = files.filter((f) => Object.values(sources).some((s) => s.data === f.path));

  const { terrain, ...rest } = style;
  const mapLayers = (id) => styleLayers.filter((l) => l.source === "lyr-" + id).map((l) => l.id);
  const outLayers = [];
  for (const layer of layers) {
    const ids = mapLayers(layer.id);
    if (!ids.length) {
      left.push(layer.name);
      continue;
    }
    outLayers.push({
      id: layer.id,
      name: layer.name,
      visible: layer.visible !== false,
      mapLayers: ids,
      popup: layer.popup || null,
      tiled: layer.tiled ? { source: "lyr-" + layer.id, ...layer.tiled } : null,
      picture: replaced.has("lyr-" + layer.id) || undefined,
    });
  }
  const shownIds = new Set(outLayers.map((l) => l.id));
  const map = {
    format: PACKAGE_FORMAT,
    version: PACKAGE_VERSION,
    title,
    subtitle,
    credits,
    made,
    view,
    style: { ...rest, sources, layers: styleLayers },
    layers: outLayers,
    legend: legend.filter((s) => shownIds.has(s.id)),
  };
  return { map, files: outFiles, left };
}

/** An address made absolute against rumb's (a package is served from somewhere else). */
function absolute(url, base) {
  try {
    return base ? new URL(url, base).href : url;
  } catch {
    return url;
  }
}

/** The same for a tile source; "pmtiles://<url>" keeps its scheme. */
function absoluteTiles(url, base) {
  const m = /^pmtiles:\/\/(.*)$/.exec(url);
  if (m) return "pmtiles://" + absolute(m[1], base);
  return /^[a-z][a-z0-9+.-]*:/i.test(url) && !/^https?:/i.test(url) ? url : absolute(url, base);
}

/** Rasters travel as one picture each, at most this many pixels a side. */
export const PICTURE_MAX = 4096;
const TILE = 256;
const mercX = (lon, z) => ((lon + 180) / 360) * TILE * 2 ** z;
const mercY = (lat, z) => {
  const r = (Math.max(-85.0511, Math.min(85.0511, lat)) * Math.PI) / 180;
  return ((1 - Math.log(Math.tan(r) + 1 / Math.cos(r)) / Math.PI) / 2) * TILE * 2 ** z;
};
const lonAt = (x, z) => (x / (TILE * 2 ** z)) * 360 - 180;
const latAt = (y, z) => (Math.atan(Math.sinh(Math.PI * (1 - (2 * y) / (TILE * 2 ** z)))) * 180) / Math.PI;

/**
 * The Web Mercator tiles that make one picture of a raster's extent
 * [west, south, east, north]: the deepest zoom up to maxZoom whose picture is
 * at most maxPx a side, the tiles to fetch, where the picture sits in their
 * pixels, and its corners for a MapLibre image source (top left, top right,
 * bottom right, bottom left).
 * → { z, width, height, x0, y0, tiles: [{ x, y }], coordinates }
 */
export function pictureGrid([w, s, e, n], { maxPx = PICTURE_MAX, maxZoom = 22 } = {}) {
  let z = Math.max(0, Math.floor(maxZoom));
  const size = (z) => [mercX(e, z) - mercX(w, z), mercY(s, z) - mercY(n, z)];
  while (z > 0 && Math.max(...size(z)) > maxPx) z--;
  const x0 = Math.floor(mercX(w, z)),
    y0 = Math.floor(mercY(n, z)),
    x1 = Math.ceil(mercX(e, z)),
    y1 = Math.ceil(mercY(s, z));
  const tiles = [];
  for (let ty = Math.floor(y0 / TILE); ty <= Math.floor((y1 - 1) / TILE); ty++)
    for (let tx = Math.floor(x0 / TILE); tx <= Math.floor((x1 - 1) / TILE); tx++) tiles.push({ x: tx, y: ty });
  const [left, right, top, bottom] = [lonAt(x0, z), lonAt(x1, z), latAt(y0, z), latAt(y1, z)];
  return {
    z,
    width: x1 - x0,
    height: y1 - y0,
    x0,
    y0,
    tiles,
    coordinates: [
      [left, top],
      [right, top],
      [right, bottom],
      [left, bottom],
    ],
  };
}

/** The size of a package before zipping: its files' bytes, map.json included. */
export const packageBytes = (texts, binaries = []) =>
  texts.reduce((n, t) => n + new TextEncoder().encode(t).length, 0) + binaries.reduce((n, b) => n + (b.byteLength ?? b.size ?? 0), 0);

/** README.txt: what the folder is and how to put it on the web. */
export function packageReadme({ title, made, layers, links = [], left = [] }) {
  const lines = [
    title || "Map",
    "=".repeat(Math.max(3, (title || "Map").length)),
    "",
    "A web map made with rumb" + (made ? " (" + made + ")" : "") + ". Open index.html through a web",
    "server to see it: browsers do not load map.json from a file:// address.",
    "",
    "Put it on the web",
    "- GitHub Pages: add these files to a repository, then Settings > Pages >",
    "  deploy from the branch. The map is at https://<you>.github.io/<repository>/.",
    "- Any static host (Netlify, Cloudflare Pages, S3, a university web space):",
    "  upload the folder as it is.",
    "- On your own computer: run `python3 -m http.server` in this folder and open",
    "  http://localhost:8000/.",
    "",
    "Embed it in another page",
    '  <iframe src="https://<where it is>/index.html" width="800" height="600" title="' + (title || "Map") + '" style="border:0"></iframe>',
    "",
    "What is in it",
    "- index.html, viewer.js, viewer.css: the viewer (MapLibre GL JS and PMTiles;",
    "  licences in THIRD-PARTY.txt).",
    "- map.json: the map's style, layers, legend and popups.",
    "- data/: each layer's features as GeoJSON, and the backdrop.",
    "- images/: rasters as pictures (PNG) over their extent.",
    "",
    "Layers: " + (layers.length ? layers.join(", ") : "none") + ".",
  ];
  if (links.length) lines.push("", "Loaded from other sites when the map opens:", ...links.map((l) => "- " + l));
  if (left.length) lines.push("", "Left out (rumb draws them in a way a package cannot hold): " + left.join(", ") + ".");
  return lines.join("\n") + "\n";
}
