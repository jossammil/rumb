// Adding rasters: GeoTIFF files from an import, and cloud-optimized GeoTIFFs
// by URL. The raster worker opens each one and describes it (size, bands,
// coordinate system, extent, band statistics); a file that does not say
// where it is asks for its coordinate system. Loaded with the first raster.
import { plural } from "../catalog/format.js";
import { rasterId, rasterLayer } from "./layers.js";

// Files over this size are kept with the project but fill the browser's storage.
const LARGE = 500 * 2 ** 20;
const stem = (name) => String(name).replace(/\.[^.]+$/, "");
const onGlobe = ([w, s, e, n]) => w >= -181 && e <= 181 && s >= -91 && n <= 91 && e > w && n > s;

/** Adds a described raster as a layer (or focuses it when the project has it) and shows it. */
function addRaster(app, layer, { fit = true } = {}) {
  if (app.state.layers.some((l) => l.id === layer.id)) {
    app.focusLayer(layer.id, { fit: false });
    app.notify(layer.name + " is already in this project.");
    return false;
  }
  app.store.set({ layers: [...app.state.layers, layer] });
  app.focusLayer(layer.id);
  if (fit) app.atlas.fitBounds(layer.raster.bbox);
  return true;
}

/**
 * Opens GeoTIFF files as raster layers. `chooseCRS(file, why, test)` asks for
 * a coordinate system when a file has none. Returns { added, errors }.
 */
export async function importRasters(app, files, { chooseCRS } = {}) {
  const client = await app.rasters();
  const added = [],
    errors = [];
  for (const file of files) {
    const id = rasterId([file.name, file.size, file.lastModified].join("|"));
    app.status("Reading " + file.name + "…", "running");
    try {
      let info = null,
        crs = null;
      try {
        info = await client.open(id, { file });
      } catch (err) {
        if (err.code !== "crs" || !chooseCRS) throw err;
        const why = err.epsg
          ? "It says EPSG:" + err.epsg + ", a coordinate system rumb does not know. Choose one it does, if the file is in it."
          : "The file does not say which coordinate system its pixels are in.";
        const code = await chooseCRS(file.name, why, async (choice) => {
          const n = Number(String(choice).replace(/^\D+/, ""));
          try {
            const tried = await client.open(id, { file, crs: n });
            if (!onGlobe(tried.bbox)) return "With " + choice + " this raster lands off the map. Try another system.";
            info = tried;
            crs = n;
            return null;
          } catch (e) {
            return e.message;
          }
        });
        if (!code) continue;
      }
      if (!onGlobe(info.bbox)) throw new Error("its coordinates land off the map.");
      const layer = rasterLayer(stem(file.name), { file: file.name }, { ...info, size: file.size, ...(crs && { crs }) }, id);
      app.rasterFiles.set(id, file);
      if (addRaster(app, layer)) added.push(layer);
      if (file.size > LARGE) app.notify(file.name + " is large (" + Math.round(file.size / 2 ** 20) + " MB). It is kept with the project on this device, which fills the browser's storage.");
    } catch (err) {
      client.close(id);
      errors.push(file.name + ": " + err.message);
    }
  }
  if (added.length) app.notify("Added " + plural(added.length, "raster") + ". " + (added.length === 1 ? "It stays" : "They stay") + " on this device.");
  return { added, errors };
}

/** Adds a cloud-optimized GeoTIFF from a URL (read by range requests; the server must allow them from a browser). */
export async function addRasterURL(app, url, name) {
  const client = await app.rasters();
  const id = rasterId(url);
  app.status("Reading " + url + "…", "running");
  let info;
  try {
    info = await client.open(id, { url });
  } catch (err) {
    client.close(id);
    if (err.code === "crs") throw err;
    throw new Error(
      /fetch|network|cors|load failed/i.test(err.message)
        ? "The server did not let the browser read " + url + ". rumb has no proxy: download the file and import it instead."
        : err.message,
    );
  }
  if (!onGlobe(info.bbox)) throw new Error("This raster's coordinates land off the map.");
  const layer = rasterLayer(name || stem(decodeURIComponent(new URL(url).pathname.split("/").pop() || "raster")), { url }, info, id);
  if (addRaster(app, layer)) app.notify("Added " + layer.name + ". Its pixels are read from " + new URL(url).host + " as the map needs them, and are not kept offline.");
  return layer;
}
