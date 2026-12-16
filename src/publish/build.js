// Making a web map package in the browser (Project ▸ Publish): the map's
// style in paper colours, each layer's features, rasters as pictures, the
// legend and popups (src/publish/package.js), with the package viewer
// (vendor/viewer-*, built from src/viewer/) and a README, zipped by zip.js.
import { fileName, LARGE_PACKAGE, packageBytes, packageMap, packageReadme, pictureGrid } from "./package.js";
import { creditsText, mainView } from "../print/render.js";
import { PAPER_COLORS } from "../print/paper.js";
import { $ } from "../ui/dom.js";

const VIEWER_FILES = ["index.html", "viewer.js", "viewer.css", "THIRD-PARTY.txt"];
const viewerUrl = (name) => new URL(__VIEWER_FOLDER__ + "/" + name, document.baseURI).href;

/** What a layer's popup needs in the package: its title field, subtitle, fields and their formats. */
export function popupOf(app, l, entry) {
  if (l.raster || l.web?.raster) return null;
  const meta = l.meta || (l.id === app.ws.ref.id || l.referenceFields ? app.ws.ref : null);
  // Only the fields the features have, so map.json does not carry a whole catalog.
  const present = new Set(Object.keys(l.collection?.features?.[0]?.properties || {}));
  const fields = Object.fromEntries(Object.entries(meta?.fields || {}).filter(([k]) => present.has(k)));
  return {
    labelField: app.searchFields(l).labelField || null,
    subtitle: [l.name, l.meta?.vintage].filter(Boolean).join(" · "),
    meta: { popupFields: meta?.popupFields || [], fields },
    config: entry.fields || null,
  };
}

/** One picture of a raster layer's extent from its own tiles, as PNG: { blob, coordinates }. */
export async function rasterPicture(app, source) {
  const grid = pictureGrid(source.bounds, { maxZoom: source.maxzoom ?? 22 });
  const canvas = document.createElement("canvas");
  canvas.width = grid.width;
  canvas.height = grid.height;
  const ctx = canvas.getContext("2d");
  const client = await app.rasters();
  for (const t of grid.tiles) {
    const url = source.tiles[0].replace("{z}", grid.z).replace("{x}", t.x).replace("{y}", t.y);
    const tile = await client.tile({ url }, null, app.rasterLookup).catch(() => null);
    if (!tile?.data) continue;
    const bitmap = await createImageBitmap(new Blob([tile.data], { type: "image/png" }));
    ctx.drawImage(bitmap, t.x * 256 - grid.x0, t.y * 256 - grid.y0);
    bitmap.close?.();
  }
  const blob = await new Promise((resolve, reject) => canvas.toBlob((b) => (b ? resolve(b) : reject(new Error("The raster picture could not be made."))), "image/png"));
  return { blob, coordinates: grid.coordinates };
}

/**
 * Gathers a package of the map as it is now.
 * → { name, entries: [{ path, text } | { path, blob }], bytes, large, layers, left, links }
 */
export async function makePackage(app, { progress = () => {} } = {}) {
  const { state } = app;
  progress("Reading the map…");
  const style = app.atlas.printStyle(PAPER_COLORS);
  const legend = app.style.legendSpecs();
  const entries = [...state.stack].reverse().map((e) => ({ e, l: app.layerById(e.id) })).filter(({ l }) => l);

  // Rasters made in this browser travel as pictures.
  const images = {},
    pictures = [];
  for (const { e, l } of entries) {
    const source = style.sources["lyr-" + e.id];
    if (!l.raster || !source?.tiles?.[0]?.startsWith("cog://")) continue;
    progress("Drawing " + l.name + " as a picture…");
    const picture = await rasterPicture(app, source).catch(() => null);
    if (!picture) continue;
    const path = "images/" + fileName(e.id) + ".png";
    images[e.id] = { path, coordinates: picture.coordinates };
    pictures.push({ path, blob: picture.blob });
  }

  const title = $("map-title").textContent.trim() || "Map";
  const made = "rumb " + app.version + ", " + new Date().toISOString().slice(0, 10);
  const { map, files, left } = packageMap({
    style,
    layers: entries.map(({ e, l }) => ({
      id: e.id,
      name: l.name,
      visible: e.visible !== false,
      popup: popupOf(app, l, e),
      tiled: app.atlas.tileStates(e.id),
    })),
    images,
    base: new URL(".", document.baseURI).href,
    view: mainView(app.atlas).view,
    title,
    subtitle: $("map-subtitle").textContent.trim(),
    credits: creditsText(app, legend),
    legend,
    made,
  });
  // deck.gl's looks (hexagons, heatmaps, arcs) are drawn outside the style.
  if (app.atlas.deckList().length) left.push("hexagons, heatmaps and arcs (drawn by deck.gl)");
  const links = [
    ...new Set(
      Object.values(map.style.sources)
        .flatMap((s) => [s.url, ...(s.tiles || [])])
        .filter((u) => u && /^(pmtiles:\/\/)?https?:/.test(u))
        .map((u) => new URL(u.replace(/^pmtiles:\/\//, "")).origin),
    ),
  ];

  progress("Adding the viewer…");
  const viewer = await Promise.all(
    VIEWER_FILES.map(async (name) => {
      const response = await fetch(viewerUrl(name));
      if (!response.ok) throw new Error("The package viewer is not on this device (" + name + "). Connect to the internet and try again.");
      return { path: name, blob: await response.blob() };
    }),
  );
  const mapText = JSON.stringify(map);
  const readme = packageReadme({ title, made, layers: map.layers.map((l) => l.name), links, left });
  const out = [...viewer, { path: "map.json", text: mapText }, ...files, ...pictures, { path: "README.txt", text: readme }];
  const bytes = packageBytes(
    out.filter((f) => f.text != null).map((f) => f.text),
    out.filter((f) => f.blob).map((f) => f.blob),
  );
  return { name: fileName(title.toLowerCase()) || "map", entries: out, bytes, large: bytes > LARGE_PACKAGE, layers: map.layers.map((l) => l.name), left, links };
}

/** The package as a .zip, its files in one folder named after the map. */
export async function zipPackage(pkg) {
  const { BlobReader, BlobWriter, TextReader, ZipWriter } = await import("@zip.js/zip.js/lib/zip-core-native.js");
  const writer = new ZipWriter(new BlobWriter("application/zip"), { useWebWorkers: false });
  for (const f of pkg.entries) await writer.add(pkg.name + "/" + f.path, f.text != null ? new TextReader(f.text) : new BlobReader(f.blob));
  return writer.close();
}
