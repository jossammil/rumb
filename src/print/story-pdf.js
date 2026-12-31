// Multi-page PDF story handout writer (lazy chunk, shares pdf-lib with
// src/print/pdf.js). Renders map scenes offscreen via src/print/render.js
// (PAPER_COLORS), embeds images/sketches, draws selectable vector text and
// tables using StandardFonts + src/print/text.js, and reports unprintable
// characters as warnings.
import { PDFDocument, rgb, StandardFonts } from "pdf-lib";
import { applyScene, currentView } from "../story/capture.js";
import { planHandoutPages } from "../story/core/handout-layout.js";
import { PT_PER_MM } from "./layout.js";
import { PAPER_COLORS } from "./paper.js";
import { contain, mainView, renderFrame } from "./render.js";
import { printable } from "./text.js";
import { fileName } from "../publish/package.js";
import { saveBlob } from "../ui/dom.js";

const KEEP = new Set(["stories", "layers"]);
const INK = rgb(0.11, 0.13, 0.16);
const MUTED = rgb(0.38, 0.42, 0.47);
const LINE = rgb(0.82, 0.85, 0.88);
const PANEL_BG = rgb(0.96, 0.97, 0.98);
const NOTES_BG = rgb(0.99, 0.98, 0.92);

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

const canvasBytes = async (canvas, type, quality) => {
  const blob = await new Promise((resolve) => canvas.toBlob(resolve, type, quality));
  if (!blob) throw new Error("This browser could not encode a handout frame.");
  return new Uint8Array(await blob.arrayBuffer());
};

async function loadImageEl(src) {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error("Could not load image."));
    img.src = src;
  });
}

function rasterizeImage(img) {
  const c = document.createElement("canvas");
  c.width = img.naturalWidth || 640;
  c.height = img.naturalHeight || 400;
  const ctx = c.getContext("2d");
  ctx.fillStyle = "#ffffff";
  ctx.fillRect(0, 0, c.width, c.height);
  ctx.drawImage(img, 0, 0, c.width, c.height);
  return c;
}

/** Wraps `text` into lines fitting `maxPt` width for `font` at `size`. */
function wrapText(text, font, size, maxPt, maxLines = 40) {
  const lines = [];
  for (const para of String(text || "").split(/\r?\n/)) {
    const words = para.trim().split(/\s+/).filter(Boolean);
    if (!words.length) {
      if (lines.length && lines[lines.length - 1] !== "") lines.push("");
      continue;
    }
    let cur = words[0];
    for (let i = 1; i < words.length; i++) {
      const next = cur + " " + words[i];
      if (font.widthOfTextAtSize(next, size) <= maxPt) cur = next;
      else {
        lines.push(cur);
        if (lines.length >= maxLines) return lines;
        cur = words[i];
      }
    }
    lines.push(cur);
    if (lines.length >= maxLines) return lines;
  }
  return lines;
}

/**
 * Renders `story` to a multi-page PDF handout.
 * → { bytes: Uint8Array, warnings: Array<{ text: string }>, pageCount: number }
 */
export async function renderStoryHandoutPDF(
  app,
  story,
  { mode = "slides", paper = "letter", includeNotes = true, dpi = 140, onProgress = () => {} } = {},
) {
  if (!story?.scenes?.length) throw new Error("Add at least one scene before exporting a PDF handout.");
  const plan = planHandoutPages(story, { mode, paper, includeNotes });
  const doc = await PDFDocument.create();
  const regular = await doc.embedFont(StandardFonts.Helvetica);
  const bold = await doc.embedFont(StandardFonts.HelveticaBold);
  const lost = new Set();
  const enc = (t) => {
    const r = printable(t);
    for (const c of r.lost) lost.add(c);
    return r.text;
  };

  // Capture map scenes first while holding autosave and restoring state afterwards.
  const mapFrames = new Map();
  const mapScenes = story.scenes.filter((s) => s.stage.type === "map");
  if (mapScenes.length) {
    const release = app.autosave?.hold() || (() => {});
    const before = { ...app.state };
    const camera = currentView(app.atlas.map);
    try {
      let n = 0;
      for (const page of plan.pages) {
        for (const slot of page.slots) {
          if (slot.scene.stage.type !== "map") continue;
          n++;
          onProgress(`Rendering map scene ${n} of ${mapScenes.length}…`);
          await applyScene(app, slot.scene, { kind: "jump", ms: 0 });
          const view = slot.scene.stage.view || mainView(app.atlas).view;
          const frame = await renderFrame(app.atlas, {
            view,
            wMm: slot.visual.w,
            hMm: slot.visual.h,
            dpi,
            colors: PAPER_COLORS,
          });
          const embedded = frame.imagery
            ? await doc.embedJpg(await canvasBytes(frame.canvas, "image/jpeg", 0.9))
            : await doc.embedPng(await canvasBytes(frame.canvas, "image/png"));
          mapFrames.set(slot.scene.id, embedded);
        }
      }
    } finally {
      await restore(app, before, camera);
      release();
    }
  }

  onProgress("Assembling PDF handout…");
  const k = PT_PER_MM;
  const W = plan.widthMm * k;
  const H = plan.heightMm * k;

  for (const pagePlan of plan.pages) {
    const page = doc.addPage([W, H]);

    // Header
    page.drawText(enc(pagePlan.storyTitle), {
      x: 14 * k,
      y: H - 18 * k,
      size: 11,
      font: bold,
      color: INK,
    });
    if (pagePlan.storyAuthor) {
      const auth = enc(pagePlan.storyAuthor);
      const aw = regular.widthOfTextAtSize(auth, 8.5);
      page.drawText(auth, { x: W - 14 * k - aw, y: H - 18 * k, size: 8.5, font: regular, color: MUTED });
    }
    page.drawLine({
      start: { x: 14 * k, y: H - 21 * k },
      end: { x: W - 14 * k, y: H - 21 * k },
      thickness: 0.5,
      color: LINE,
    });

    for (const slot of pagePlan.slots) {
      const { visual: v, text: t, scene } = slot;
      const vx = v.x * k;
      const vy = H - (v.y + v.h) * k;
      const vw = v.w * k;
      const vh = v.h * k;

      // Visual stage frame
      page.drawRectangle({ x: vx, y: vy, width: vw, height: vh, color: PANEL_BG, borderColor: LINE, borderWidth: 0.75 });
      const stype = scene.stage.type;

      if (stype === "map" && mapFrames.has(scene.id)) {
        page.drawImage(mapFrames.get(scene.id), { x: vx, y: vy, width: vw, height: vh });
      } else if ((stype === "image" || stype === "sketch") && scene.stage.src) {
        try {
          const img = await loadImageEl(scene.stage.src);
          const embedded = await doc.embedPng(await canvasBytes(rasterizeImage(img), "image/png"));
          const [cx, cy, cw, ch] = contain(img.naturalWidth || 1, img.naturalHeight || 1, v.x + 2, v.y + 2, v.w - 4, v.h - 4);
          page.drawImage(embedded, { x: cx * k, y: H - (cy + ch) * k, width: cw * k, height: ch * k });
        } catch {
          page.drawText(enc("[" + stype + "]"), { x: vx + 10, y: vy + vh / 2, size: 10, font: regular, color: MUTED });
        }
      } else if (stype === "table" && Array.isArray(scene.stage.columns)) {
        const cols = scene.stage.columns.slice(0, 6);
        const rows = (scene.stage.rows || []).slice(0, 12);
        const colW = (vw - 12) / Math.max(1, cols.length);
        let rowY = vy + vh - 16;
        cols.forEach((col, ci) => {
          page.drawText(enc(String(col)).slice(0, 18), { x: vx + 6 + ci * colW, y: rowY, size: 7.5, font: bold, color: INK });
        });
        rowY -= 5;
        page.drawLine({ start: { x: vx + 4, y: rowY }, end: { x: vx + vw - 4, y: rowY }, thickness: 0.5, color: LINE });
        rowY -= 10;
        for (const r of rows) {
          if (rowY < vy + 10) break;
          cols.forEach((_, ci) => {
            const val = enc(r?.[ci] == null ? "" : String(r[ci])).slice(0, 18);
            page.drawText(val, { x: vx + 6 + ci * colW, y: rowY, size: 7, font: regular, color: INK });
          });
          rowY -= 10;
        }
      } else {
        // Title, text slide, video, or HTML placeholder
        const stat = slot.stat ? scene.stage.stat : null;
        const heading = enc(scene.title || (stat ? "" : slot.label));
        const hLines = heading ? wrapText(heading, bold, 14, vw - 24, 3) : [];
        let curY = vy + vh - 28;
        for (const ln of hLines) {
          page.drawText(ln, { x: vx + 12, y: curY, size: 14, font: bold, color: INK });
          curY -= 18;
        }
        if (stat) {
          const big = enc(stat.value);
          if (big) {
            const size = Math.min(60, (vw - 24) / bold.widthOfTextAtSize(big, 1));
            curY -= size * 0.85;
            page.drawText(big, { x: vx + 12, y: curY, size, font: bold, color: INK });
            curY -= 18;
          }
          for (const ln of wrapText(enc(stat.label), regular, 11, vw - 24, 3)) {
            page.drawText(ln, { x: vx + 12, y: curY, size: 11, font: regular, color: INK });
            curY -= 14;
          }
        }
        if (stype === "video" || stype === "html") {
          page.drawText(enc(stype === "video" ? "Video scene" : "Embedded HTML output"), {
            x: vx + 12,
            y: curY - 4,
            size: 9,
            font: regular,
            color: MUTED,
          });
        }
      }

      // Text column: scene badge, title, narrative, optional presenter notes
      const tx = t.x * k;
      const tw = t.w * k;
      let yCursor = H - t.y * k - 10;
      const yMin = H - (t.y + t.h) * k + 6;

      page.drawText(enc(`Scene ${slot.sceneIndex + 1} of ${story.scenes.length}`), {
        x: tx,
        y: yCursor,
        size: 8,
        font: bold,
        color: MUTED,
      });
      yCursor -= 14;

      for (const ln of wrapText(enc(slot.label), bold, 11.5, tw, 3)) {
        if (yCursor < yMin) break;
        page.drawText(ln, { x: tx, y: yCursor, size: 11.5, font: bold, color: INK });
        yCursor -= 14;
      }
      yCursor -= 4;

      if (slot.narrative) {
        for (const ln of wrapText(enc(slot.narrative), regular, 9, tw, 18)) {
          if (yCursor < yMin + (slot.notes ? 44 : 0)) break;
          if (ln) page.drawText(ln, { x: tx, y: yCursor, size: 9, font: regular, color: INK });
          yCursor -= 12;
        }
      }

      if (slot.notes && yCursor > yMin + 28) {
        yCursor -= 6;
        const noteLines = wrapText(enc(slot.notes), regular, 8.2, tw - 10, 10);
        const boxH = Math.min(yCursor - yMin, noteLines.length * 10.5 + 18);
        page.drawRectangle({
          x: tx,
          y: yCursor - boxH,
          width: tw,
          height: boxH,
          color: NOTES_BG,
          borderColor: LINE,
          borderWidth: 0.5,
        });
        page.drawText("Presenter notes", { x: tx + 5, y: yCursor - 11, size: 7.5, font: bold, color: MUTED });
        let ny = yCursor - 22;
        for (const ln of noteLines) {
          if (ny < yCursor - boxH + 4) break;
          if (ln) page.drawText(ln, { x: tx + 5, y: ny, size: 8.2, font: regular, color: INK });
          ny -= 10.5;
        }
      }
    }

    // Footer
    const foot = enc(`Page ${pagePlan.pageNumber} of ${pagePlan.totalPages}`);
    const fw = regular.widthOfTextAtSize(foot, 8);
    page.drawText(foot, { x: W - 14 * k - fw, y: 10 * k, size: 8, font: regular, color: MUTED });
    page.drawText("Made with rumb", { x: 14 * k, y: 10 * k, size: 8, font: regular, color: MUTED });
  }

  doc.setTitle(enc(story.title || "Story handout"));
  doc.setCreator("rumb");
  doc.setProducer("rumb with pdf-lib");
  doc.setCreationDate(new Date());
  const bytes = await doc.save();
  const warnings = lost.size
    ? [{ text: "Some characters could not be printed with standard PDF fonts and show as ?: " + [...lost].join(" ") }]
    : [];
  return { bytes, warnings, pageCount: plan.pages.length };
}

/** Renders and triggers a browser download of the PDF story handout. */
export async function saveStoryHandoutPDF(app, story, options = {}) {
  const res = await renderStoryHandoutPDF(app, story, options);
  const name = (fileName((story.title || "story").toLowerCase()) || "story") + "-handout.pdf";
  saveBlob(new Blob([res.bytes], { type: "application/pdf" }), name);
  return res;
}
