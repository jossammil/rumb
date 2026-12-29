// Big files for webR. FS.writeFile() copies a file into R one boxed byte at a
// time: 8 MB takes 0.14 s in Chrome and 2 s in Safari, and 26 MB can hang
// Safari for minutes. A Blob mounted read-only is there at once, whatever its
// size, and R's memory doesn't hold a copy.
import { layerSummaryRows } from "./helpers.js";

export const RUMB_DIR = "/tmp/rumb";
/** Left by rumb_layer() in prelude.R when the layer it wants isn't there. */
const ASKED = RUMB_DIR + "/layers-asked";

/** Turns to do between slices of work, so the page keeps answering. */
const breathe = () => new Promise((resolve) => setTimeout(resolve, 0));

/** Strips internal __rumb_* display properties before handing a feature to R. */
function cleanFeature(f) {
  const properties = {};
  for (const [k, v] of Object.entries(f.properties || {})) if (!k.startsWith("__rumb_")) properties[k] = v;
  return { type: "Feature", ...(f.id != null ? { id: f.id } : {}), geometry: f.geometry, properties };
}

/** A FeatureCollection as a GeoJSON Blob, written a slice of features at a time. */
export async function geojsonBlob(collection, { slice = 12, now = () => performance.now(), pause = breathe } = {}) {
  const features = collection?.features || [];
  const parts = ['{"type":"FeatureCollection","features":['];
  let text = [],
    since = now();
  for (let i = 0; i < features.length; i++) {
    text.push((i ? "," : "") + JSON.stringify(cleanFeature(features[i])));
    if (now() - since < slice) continue;
    parts.push(text.join(""));
    text = [];
    await pause();
    since = now();
  }
  parts.push(text.join(""), "]}");
  return new Blob(parts, { type: "application/geo+json" });
}

/**
 * Puts `blob` in R's file system as `folder`/`name`, read-only, in place of
 * what was mounted at `folder` before.
 */
export async function mountBlob(webR, folder, name, blob) {
  await webR.FS.unmount(folder).catch(() => webR.FS.mkdir(folder));
  await webR.FS.mount("WORKERFS", { packages: [{ blob, metadata: { files: [{ filename: "/" + name, start: 0, end: blob.size }] } }] }, folder);
}

/** The map's layers as files for the helpers in prelude.R, for one R session. */
export class LayerFiles {
  constructor(webR) {
    this.webR = webR;
    this.asked = false;
    this.sent = new Map();
  }

  /**
   * Before a run of `code`: writes the list of `layers` (rumb_layers()), and
   * once this or an earlier run mentions rumb_layer(), puts each layer that is
   * new or has changed in /tmp/rumb/<id>/layer.geojson.
   */
  async sync(layers, code = "") {
    await this.webR.FS.writeFile(RUMB_DIR + "/manifest.json", new TextEncoder().encode(JSON.stringify(layerSummaryRows(layers))));
    this.asked ||= /\brumb_layer\b/.test(code);
    if (!this.asked) return;
    for (const layer of layers) {
      if (this.sent.get(layer.id) === layer.collection) continue;
      await mountBlob(this.webR, RUMB_DIR + "/" + layer.id, "layer.geojson", await geojsonBlob(layer.collection));
      this.sent.set(layer.id, layer.collection);
    }
  }

  /**
   * After a run: code that doesn't mention rumb_layer() may still have reached
   * it (a sourced file, say). Then the next run has the layers.
   */
  async afterRun() {
    if (this.asked) return;
    await this.webR.FS.unlink(ASKED).then(
      () => (this.asked = true),
      () => {},
    );
  }
}
