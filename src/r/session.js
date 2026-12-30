// Lazily loaded webR session for rumb's in-app R console.
// Imports `webr` dynamically only when R starts, gets R.wasm from the place
// source.js picks, syncs loaded vector map layers into /tmp/rumb/,
// captures stdout/stderr and canvas plots, and ingests rumb_add_layer() and
// rumb_add_plot() outputs back into rumb.
import PRELUDE from "./prelude.R";
import { layerSummaryRows, rString, stripAnsi } from "./helpers.js";
import { pickSource, webrSources } from "./source.js";
import { isUsableLayer } from "../core/bridge.js";

const RUMB_DIR = "/tmp/rumb";
const START_TIMEOUT = 120000;
const encoder = new TextEncoder();
const decoder = new TextDecoder();

/** Strips internal __rumb_* display properties before handing GeoJSON to R. */
function cleanFeatureCollection(collection) {
  return {
    type: "FeatureCollection",
    features: (collection?.features || []).map((f) => {
      const props = {};
      for (const [k, v] of Object.entries(f.properties || {})) {
        if (!k.startsWith("__rumb_")) props[k] = v;
      }
      return {
        type: "Feature",
        ...(f.id != null ? { id: f.id } : {}),
        geometry: f.geometry,
        properties: props,
      };
    }),
  };
}

/** Converts an ImageBitmap (from webR canvas graphics) into a PNG data URL. */
function bitmapToDataUrl(bitmap) {
  const canvas = document.createElement("canvas");
  canvas.width = bitmap.width || 720;
  canvas.height = bitmap.height || 480;
  const ctx = canvas.getContext("2d");
  ctx.fillStyle = "#ffffff";
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.drawImage(bitmap, 0, 0);
  try {
    bitmap.close?.();
  } catch {}
  return canvas.toDataURL("image/png");
}

export class RumbRSession {
  /**
   * callbacks: { status(s), output(stream, text), plot(dataUrl), addLayer(spec), addPlot(title, dataUrl) }
   */
  constructor(app, callbacks = {}) {
    this.app = app;
    this.cb = callbacks;
    this.status = "idle";
    this.webR = null;
    this.shelter = null;
    this.initPromise = null;
    this.lock = Promise.resolve();
    this.epoch = 0;
    this.sfLoaded = false;
    this.version = "";
    this.lastPlotUrl = null;
    this.syncedRefs = new Map();
  }

  setStatus(s) {
    this.status = s;
    this.cb.status?.(s);
  }

  exclusive(task) {
    const res = this.lock.then(task, task);
    this.lock = res.catch(() => {});
    return res;
  }

  async start() {
    if (this.initPromise) return this.initPromise;
    if (this.webR && (this.status === "ready" || this.status === "running")) return this;
    const epoch = this.epoch;
    this.setStatus("loading");
    this.initPromise = (async () => {
      let timer;
      try {
        const { WebR, ChannelType } = await import("webr");
        if (epoch !== this.epoch) throw new Error("R startup was reset.");
        const localFolder = typeof __WEBR_FOLDER__ === "string" ? __WEBR_FOLDER__ : "";
        const ver = typeof __WEBR_VERSION__ === "string" && __WEBR_VERSION__ ? __WEBR_VERSION__ : "0.6.1";
        const baseUrl = await pickSource(
          webrSources({ folder: localFolder, version: ver, page: document.baseURI, controlled: !!navigator.serviceWorker?.controller }),
        );
        const canSab = typeof SharedArrayBuffer !== "undefined" && globalThis.crossOriginIsolated === true;
        const webR = new WebR({
          baseUrl,
          channelType: canSab ? ChannelType.SharedArrayBuffer : ChannelType.PostMessage,
          interactive: false,
          RArgs: ["--quiet"],
        });
        this.webR = webR;
        await Promise.race([
          webR.init(),
          new Promise((_, reject) => {
            timer = setTimeout(() => reject(new Error("R took too long to start. Try again.")), START_TIMEOUT);
          }),
        ]);
        if (epoch !== this.epoch) throw new Error("R startup was reset.");
        try {
          await webR.FS.mkdir(RUMB_DIR);
        } catch {}
        await webR.evalRVoid(PRELUDE);
        await webR.evalRVoid(
          'options(max.print = 1000, warn = 1L); if (exists("shim_install", envir = asNamespace("webr"))) webr::shim_install()',
        );
        this.shelter = await new webR.Shelter();
        this.version = await webR.evalRString("R.version.string");
        this.setStatus("ready");
        return this;
      } catch (err) {
        if (epoch === this.epoch) {
          this.closeInternal();
          this.setStatus("error");
        }
        throw err;
      } finally {
        clearTimeout(timer);
        if (epoch === this.epoch) this.initPromise = null;
      }
    })();
    return this.initPromise;
  }

  closeInternal() {
    try {
      this.shelter?.purge?.();
    } catch {}
    try {
      this.webR?.close?.();
    } catch {}
    this.shelter = null;
    this.webR = null;
    this.sfLoaded = false;
    this.syncedRefs.clear();
  }

  async restart() {
    this.epoch++;
    this.initPromise = null;
    this.closeInternal();
    this.setStatus("idle");
    return this.start();
  }

  /** Syncs usable vector layers from rumb into webR's virtual FS under /tmp/rumb/. */
  async syncLayers() {
    if (!this.webR) return [];
    const usable = (this.app.state.layers || []).filter((l) => isUsableLayer(l));
    // Also include the reference layer if loaded in workspace and not in state.layers.
    const refView = this.app.ws?.display ? this.app.ws.referenceView?.() : null;
    if (refView && isUsableLayer(refView) && !usable.some((l) => l.id === refView.id)) {
      usable.unshift(refView);
    }
    const rows = layerSummaryRows(usable);
    await this.webR.FS.writeFile(RUMB_DIR + "/manifest.json", encoder.encode(JSON.stringify(rows)));
    for (const layer of usable) {
      if (this.syncedRefs.get(layer.id) === layer.collection) continue;
      const gj = cleanFeatureCollection(layer.collection);
      await this.webR.FS.writeFile(RUMB_DIR + "/" + layer.id + ".geojson", encoder.encode(JSON.stringify(gj)));
      this.syncedRefs.set(layer.id, layer.collection);
    }
    return rows;
  }

  /** Installs and attaches `sf` + `jsonlite` from the webR package repository. */
  async loadSf() {
    await this.start();
    return this.exclusive(async () => {
      this.setStatus("installing");
      try {
        await this.runInner('webr::install(c("jsonlite", "sf")); library(sf); packageVersion("sf")');
        this.sfLoaded = true;
      } finally {
        if (this.webR) this.setStatus("ready");
      }
    });
  }

  /** Runs R code in the session, capturing stdout, stderr, plots, and map/story outputs. */
  async run(code) {
    await this.start();
    return this.exclusive(async () => {
      this.setStatus("running");
      try {
        await this.syncLayers();
        return await this.runInner(code);
      } finally {
        if (this.webR) this.setStatus("ready");
      }
    });
  }

  async runInner(code) {
    const out = await this.shelter.captureR(code, {
      withAutoprint: true,
      captureStreams: true,
      captureConditions: false,
      captureGraphics: { width: 720, height: 480 },
    });
    const stdout = [];
    const stderr = [];
    for (const line of out.output || []) {
      const text = stripAnsi(line.data ?? "");
      if (line.type === "stderr") {
        stderr.push(text);
        this.cb.output?.("stderr", text);
      } else {
        stdout.push(text);
        this.cb.output?.("stdout", text);
      }
    }
    const plots = [];
    for (const img of out.images || []) {
      const url = bitmapToDataUrl(img);
      this.lastPlotUrl = url;
      plots.push(url);
      this.cb.plot?.(url);
    }
    await this.collectOutputs();
    return { stdout: stdout.join("\n"), stderr: stderr.join("\n"), plots };
  }

  async readFsText(path) {
    try {
      const bytes = await this.webR.FS.readFile(path);
      return decoder.decode(bytes);
    } catch {
      return null;
    }
  }

  async unlinkSafe(path) {
    try {
      await this.webR.FS.unlink(path);
    } catch {}
  }

  /** Checks for layers or plots queued by rumb_add_layer() / rumb_add_plot(). */
  async collectOutputs() {
    const metaRaw = await this.readFsText(RUMB_DIR + "/out_meta.json");
    if (metaRaw) {
      await this.unlinkSafe(RUMB_DIR + "/out_meta.json");
      try {
        const meta = JSON.parse(metaRaw);
        const dataRaw = await this.readFsText(meta.file);
        await this.unlinkSafe(meta.file);
        if (dataRaw) {
          const parsed = JSON.parse(dataRaw);
          await this.cb.addLayer?.({ ...meta, data: parsed });
        }
      } catch (err) {
        this.cb.output?.("stderr", "Could not import R output into rumb: " + (err?.message || String(err)));
      }
    }
    const plotRaw = await this.readFsText(RUMB_DIR + "/out_plot.json");
    if (plotRaw) {
      await this.unlinkSafe(RUMB_DIR + "/out_plot.json");
      try {
        const meta = JSON.parse(plotRaw);
        if (this.lastPlotUrl) {
          await this.cb.addPlot?.(meta.title || "R plot", this.lastPlotUrl);
        } else {
          this.cb.output?.("stderr", "No R plot has been drawn yet to send to the story.");
        }
      } catch (err) {
        this.cb.output?.("stderr", "Could not add R plot to story: " + (err?.message || String(err)));
      }
    }
  }
}
