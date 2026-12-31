// Exporting a story to a self-contained .story.html file (opens directly from
// file://) or a multi-file folder (.zip). Walks every map scene, captures its
// print-paper style, legend, popups, rasters and optional "Open this in rumb"
// link, deduplicates shared GeoJSON geometry and per-scene style columns
// (looks.js), compresses assets (media.js), and packs with the standalone
// player bundle (vendor/story-*, pack.js).
import { STORY_FORMAT, STORY_VERSION, withoutNotes } from "./core/model.js";
import { encryptPayload } from "./core/crypto.js";
import { base64ToBytes, bytesToBase64, gzipBytes } from "./core/media.js";
import { packFolder, packSingleFile, STORY_FOLDER_BYTES, STORY_NOTE_BYTES } from "./core/pack.js";
import { applyScene, currentView } from "./capture.js";
import { dedupeLooks } from "./looks.js";
import { popupOf, rasterPicture } from "../publish/build.js";
import { fileName } from "../publish/package.js";
import { creditsText, mainView } from "../print/render.js";
import { PAPER_COLORS } from "../print/paper.js";
import { encodeShare, shareState } from "../core/share.js";
import { viewerUrl } from "../core/viewer.js";

const KEEP = new Set(["stories", "layers"]);
const STORY_FILES = ["player.js", "player.css", "THIRD-PARTY.txt"];
const storyBundleUrl = (name) => new URL(__STORY_FOLDER__ + "/" + name, document.baseURI).href;

function absolute(url, base) {
  try {
    return base ? new URL(url, base).href : url;
  } catch {
    return url;
  }
}

function absoluteTiles(url, base) {
  const m = /^pmtiles:\/\/(.*)$/.exec(url);
  if (m) return "pmtiles://" + absolute(m[1], base);
  return /^[a-z][a-z0-9+.-]*:/i.test(url) && !/^https?:/i.test(url) ? url : absolute(url, base);
}

/** Puts the project back as it was before exporting (mirroring rumb-stage.js). */
async function restore(app, before, camera) {
  const patch = {};
  for (const [key, value] of Object.entries(before)) {
    if (!KEEP.has(key) && !Object.is(app.state[key], value)) patch[key] = value;
  }
  if (Object.keys(patch).length) {
    app.analysis.cancel();
    app.store.set(patch);
    await app.loadStack();
    await app.ensureTables();
    await app.ensureDerived();
    app.filter.drawShape();
    app.renderAll();
    app.setView(app.state.view, true);
  }
  app.atlas.map.jumpTo(camera);
}

/** An export's files: with the presenter notes, or (unless `notes`) without a trace of them. */
function packStory(parts, notes) {
  const pack = { ...parts, story: notes ? parts.story : withoutNotes(parts.story) };
  const html = packSingleFile(pack);
  const bytes = new TextEncoder().encode(html).length;
  return { html, folder: packFolder(pack), bytes, noteLarge: bytes > STORY_NOTE_BYTES, suggestFolder: bytes > STORY_FOLDER_BYTES, _pack: pack };
}

/**
 * Exports `story` as both a single self-contained `.story.html` and a folder
 * structure ready to zip. Presenter notes are left out unless `notes`: anyone
 * with the file can read them. `withNotes(on)` packs the same export again.
 * → { name, html, folder, bytes, noteLarge, suggestFolder, sceneCount, layers, left, online, tileOrigins, withNotes }
 */
export async function exportStory(app, story, { progress = () => {}, notes = false } = {}) {
  if (!story?.scenes?.length) throw new Error("Add at least one scene before exporting.");
  const release = app.autosave?.hold() || (() => {});
  const before = { ...app.state };
  const camera = currentView(app.atlas.map);
  const base = new URL(".", document.baseURI).href;
  const canLinkRumb = /^https?:$/.test(location.protocol);
  const region = app.catalog.region.id === app.catalog.index.default ? undefined : app.catalog.region.id;

  const mapScenes = story.scenes.filter((s) => s.stage.type === "map");
  const captures = [];
  const rasterAssets = new Map();
  const leftSet = new Set();
  const onlineSet = new Set();
  const allLayerNames = new Set();
  let styleBase = null;

  try {
    let n = 0;
    for (const scene of story.scenes) {
      if (scene.stage.type !== "map") continue;
      n++;
      progress(`Capturing scene ${n} of ${mapScenes.length}…`);
      await applyScene(app, scene, { kind: "jump", ms: 0 });

      const style = app.atlas.printStyle(PAPER_COLORS);
      if (!styleBase) {
        const { sources: _s, layers: _l, terrain: _t, ...rest } = style;
        styleBase = rest;
      }
      const legend = app.style.legendSpecs();
      const credits = creditsText(app, legend);
      const entries = [...app.state.stack]
        .reverse()
        .map((e) => ({ e, l: app.layerById(e.id) }))
        .filter(({ l }) => l);

      // Convert local cog:// rasters to PNG image assets (deduped by layer id + url),
      // and absolutize external tile URLs.
      const cleanSources = {};
      for (const [id, source] of Object.entries(style.sources || {})) {
        const isCog = (source.tiles || []).some((t) => /^cog:\/\//.test(t)) || /^cog:\/\//.test(source.url || "");
        if (isCog) {
          const layerId = id.startsWith("lyr-") ? id.slice(4) : null;
          const layer = layerId ? app.layerById(layerId) : null;
          if (!layer?.raster) continue;
          const cacheKey = layerId + "|" + (source.tiles?.[0] || source.url || "");
          let cached = rasterAssets.get(cacheKey);
          if (!cached) {
            progress("Drawing " + layer.name + " as a picture…");
            const pic = await rasterPicture(app, source).catch(() => null);
            if (!pic) continue;
            const bytes = new Uint8Array(await pic.blob.arrayBuffer());
            const assetId = "img-" + fileName(layerId) + (rasterAssets.size ? "-" + (rasterAssets.size + 1) : "");
            cached = {
              id: assetId,
              encoding: "base64",
              mime: "image/png",
              ext: ".png",
              bytes,
              text: bytesToBase64(bytes),
              coordinates: pic.coordinates,
            };
            rasterAssets.set(cacheKey, cached);
          }
          cleanSources[id] = { type: "image", asset: cached.id, coordinates: cached.coordinates };
          continue;
        }
        if (source.type === "geojson" && typeof source.data === "string") {
          cleanSources[id] = { ...source, data: absolute(source.data, base) };
          continue;
        }
        const copy = { ...source };
        if (copy.url) copy.url = absoluteTiles(copy.url, base);
        if (copy.tiles) copy.tiles = copy.tiles.map((t) => absoluteTiles(t, base));
        cleanSources[id] = copy;
      }

      const styleLayers = (style.layers || []).filter((layer) => !layer.source || cleanSources[layer.source]);
      const sceneLayers = [];
      for (const { e, l } of entries) {
        const ids = styleLayers.filter((sl) => sl.source === "lyr-" + e.id).map((sl) => sl.id);
        if (!ids.length) {
          leftSet.add(l.name);
          continue;
        }
        allLayerNames.add(l.name);
        const src = cleanSources["lyr-" + e.id];
        const urls = [src?.url, ...(src?.tiles || [])].filter((u) => typeof u === "string" && /^(pmtiles:\/\/)?https?:/.test(u));
        if (urls.length) onlineSet.add(l.name);
        const tiled = app.atlas.tileStates(e.id);
        sceneLayers.push({
          id: e.id,
          name: l.name,
          visible: e.visible !== false,
          mapLayers: ids,
          popup: popupOf(app, l, e),
          tiled: tiled ? { source: "lyr-" + e.id, ...tiled } : null,
        });
      }
      if (app.atlas.deckList().length) leftSet.add("hexagons, heatmaps and arcs (drawn by deck.gl)");

      // "Open this in rumb" viewer link when every layer in the scene is shareable.
      let rumbUrl = null;
      if (canLinkRumb && entries.length) {
        const isShared = (id) =>
          id === app.ws.ref.id || !!app.ws.meta(id) || app.state.layers.some((l) => l.id === id && (l.generated || l.web || l.geo));
        const allShareable = app.state.stack.every((e) => isShared(e.id)) && isShared(app.state.active);
        if (allShareable) {
          try {
            const data = shareState(app.state, { camera: app.atlas.camera(), isShared, reference: app.ws.ref.id });
            const { text } = await encodeShare(data);
            rumbUrl = viewerUrl(location.href, text, { region });
          } catch {
            // Skip link if share encoding fails.
          }
        }
      }

      const shownIds = new Set(sceneLayers.map((l) => l.id));
      captures.push({
        sceneId: scene.id,
        style: { ...style, sources: cleanSources, layers: styleLayers },
        layers: sceneLayers,
        legend: legend.filter((s) => shownIds.has(s.id)),
        credits,
        view: scene.stage.view || mainView(app.atlas).view,
        rumbUrl,
      });
    }
  } finally {
    await restore(app, before, camera);
    release();
  }

  progress("Deduplicating map geometry and styles…");
  const deduped = dedupeLooks(captures);
  const bySceneId = new Map(deduped.scenes.map((s) => [s.sceneId, s]));

  progress("Compressing map data…");
  const assets = [];
  for (const [id, collection] of deduped.sharedGeojson.entries()) {
    const gz = await gzipBytes(JSON.stringify(collection));
    assets.push({
      id,
      encoding: "gzip+base64",
      mime: "application/geo+json",
      ext: ".geojson.gz",
      bytes: gz,
      text: bytesToBase64(gz),
    });
  }
  for (const r of rasterAssets.values()) {
    assets.push({
      id: r.id,
      encoding: r.encoding,
      mime: r.mime,
      ext: r.ext,
      bytes: r.bytes,
      text: r.text,
    });
  }

  // Extract uploaded video data URLs into binary assets so folder (.zip) stores them in media/.
  const videoAssets = new Map();
  const narrationAssets = new Map();
  for (const s of story.scenes) {
    if (s.stage.type === "video" && s.stage.src) {
      const m = /^data:(video\/(mp4|webm|quicktime))(?:;[^,]*)?;base64,([A-Za-z0-9+/=]+)$/.exec(s.stage.src);
      if (m) {
        const assetId = "vid-" + fileName(s.id);
        const mime = m[1];
        const ext = m[2] === "webm" ? ".webm" : m[2] === "quicktime" ? ".mov" : ".mp4";
        const text = m[3];
        const bytes = base64ToBytes(text);
        assets.push({ id: assetId, encoding: "base64", mime, ext, bytes, text });
        videoAssets.set(s.id, assetId);
      }
    }
    if (s.narration?.src) {
      const m = /^data:((?:audio|video)\/([a-z0-9.+-]+))(?:;[^,]*)?;base64,([A-Za-z0-9+/=]+)$/i.exec(s.narration.src);
      if (m) {
        const assetId = "nar-" + fileName(s.id);
        const mime = m[1];
        const sub = m[2].toLowerCase();
        const ext = sub.includes("webm") ? ".webm" : sub.includes("ogg") ? ".ogg" : sub.includes("wav") ? ".wav" : sub.includes("mpeg") ? ".mp3" : sub.includes("m4a") ? ".m4a" : ".mp4";
        const text = m[3];
        const bytes = base64ToBytes(text);
        assets.push({ id: assetId, encoding: "base64", mime, ext, bytes, text });
        narrationAssets.set(s.id, assetId);
      }
    }
  }

  // Collect external origins for the strict CSP header.
  const tileOrigins = [
    ...new Set(
      Object.values(deduped.sharedSources)
        .flatMap((s) => [s.url, ...(s.tiles || []), typeof s.data === "string" ? s.data : null])
        .filter((u) => typeof u === "string" && /^(pmtiles:\/\/)?https?:/.test(u))
        .map((u) => {
          try {
            return new URL(u.replace(/^pmtiles:\/\//, "")).origin;
          } catch {
            return null;
          }
        })
        .filter(Boolean),
    ),
  ].sort();

  const made = "rumb " + app.version + ", " + new Date().toISOString().slice(0, 10);
  const exportedStory = {
    format: STORY_FORMAT,
    version: STORY_VERSION,
    made,
    id: story.id,
    title: story.title,
    subtitle: story.subtitle,
    author: story.author,
    layout: story.layout || "tour",
    styleBase: styleBase || { version: 8 },
    sources: deduped.sharedSources,
    scenes: story.scenes.map((s) => {
      const { thumb: _t, ...rest } = s;
      const withNar = narrationAssets.has(s.id)
        ? { ...rest, narration: { kind: s.narration.kind, asset: narrationAssets.get(s.id), ...(s.narration.duration != null ? { duration: s.narration.duration } : {}) } }
        : rest;
      if (s.stage.type === "video" && videoAssets.has(s.id)) {
        const { src: _src, ...stageRest } = s.stage;
        return { ...withNar, stage: { ...stageRest, asset: videoAssets.get(s.id) } };
      }
      if (s.stage.type !== "map") {
        return withNar;
      }
      const cap = bySceneId.get(s.id);
      return {
        ...withNar,
        stage: {
          type: "map",
          view: cap.view,
          locked: !!s.stage.locked,
          ...(cap.rumbUrl ? { rumbUrl: cap.rumbUrl } : {}),
          styleLayers: cap.styleLayers,
          sourceRefs: cap.sourceRefs,
          layers: cap.layers,
          legend: cap.legend,
          credits: cap.credits,
        },
      };
    }),
  };

  progress("Adding the standalone player…");
  const [playerJs, playerCss, thirdParty] = await Promise.all(
    STORY_FILES.map(async (name) => {
      const res = await fetch(storyBundleUrl(name));
      if (!res.ok) throw new Error("The story player is not on this device (" + name + "). Connect to the internet and try again.");
      return res.text();
    }),
  );

  progress("Assembling the story file…");
  const parts = { title: story.title, playerJs, playerCss, story: exportedStory, assets, tileOrigins, thirdParty, made };
  const name = fileName((story.title || "story").toLowerCase()) || "story";
  const about = {
    name,
    sceneCount: story.scenes.length,
    layers: [...allLayerNames],
    left: [...leftSet],
    online: [...onlineSet],
    tileOrigins,
  };
  const withNotes = (on) => ({ ...about, ...packStory(parts, on), withNotes });
  return withNotes(notes);
}

/**
 * Encrypts an already-exported story with `passphrase` (PBKDF2-SHA256 + AES-GCM)
 * and packs a password-protected `.story.html` string with zero plaintext story data.
 */
export async function protectStoryHtml(exported, passphrase, options = {}) {
  const pack = exported?._pack;
  if (!pack) throw new Error("Export the story first before protecting it.");
  const serialAssets = (pack.assets || []).map((a) => ({
    id: a.id,
    encoding: a.encoding || "base64",
    mime: a.mime || "application/octet-stream",
    text: a.text || "",
  }));
  const encrypted = await encryptPayload({ story: pack.story, assets: serialAssets }, passphrase, options);
  return packSingleFile({
    title: pack.title,
    playerJs: pack.playerJs,
    playerCss: pack.playerCss,
    encrypted,
    tileOrigins: pack.tileOrigins,
    thirdParty: pack.thirdParty,
  });
}

/** Zips `exported.folder.entries` into one folder named after the story. */
export async function zipStoryFolder(exported) {
  const { BlobReader, BlobWriter, TextReader, Uint8ArrayReader, ZipWriter } = await import("@zip.js/zip.js/lib/zip-core-native.js");
  const writer = new ZipWriter(new BlobWriter("application/zip"), { useWebWorkers: false });
  for (const f of exported.folder.entries) {
    const reader =
      f.text != null ? new TextReader(f.text) : f.bytes ? new Uint8ArrayReader(f.bytes) : new BlobReader(f.blob);
    await writer.add(exported.name + "/" + f.path, reader);
  }
  return writer.close();
}
