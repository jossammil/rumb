// The PDF writer: compose.js's operations drawn with pdf-lib (a lazy
// chunk, loaded the first time a layout is saved as PDF). Text is set in
// the standard PDF fonts (Helvetica, Times and their bolds), so it stays
// selectable and nothing is embedded; they encode WinAnsi only, so text is
// swapped through print/text.js and what cannot print is reported. Legend
// swatches, the scale bar, the north arrow and frames are vector shapes;
// map frames are pictures, PNG, or JPEG when they hold imagery or rasters.
import { PDFDocument, rgb, StandardFonts } from "pdf-lib";
import { saveBlob } from "../ui/dom.js";
import { compose } from "./compose.js";
import { pageSize, PT_PER_MM } from "./layout.js";
import { contain, fileName, loadImages, missingImages, printEnv, renderFrames } from "./render.js";
import { printable } from "./text.js";

const FONTS = {
  sans: [StandardFonts.Helvetica, StandardFonts.HelveticaBold],
  serif: [StandardFonts.TimesRoman, StandardFonts.TimesRomanBold],
};

// Any CSS colour as pdf-lib's rgb, read back through a canvas ("#rrggbb").
function colorReader() {
  const ctx = document.createElement("canvas").getContext("2d"),
    seen = new Map();
  return (c) => {
    if (!c) return undefined;
    if (!seen.has(c)) {
      ctx.fillStyle = "#000000";
      ctx.fillStyle = c;
      const hex = /^#[0-9a-f]{6}$/i.test(ctx.fillStyle) ? ctx.fillStyle : "#000000";
      seen.set(c, rgb(parseInt(hex.slice(1, 3), 16) / 255, parseInt(hex.slice(3, 5), 16) / 255, parseInt(hex.slice(5, 7), 16) / 255));
    }
    return seen.get(c);
  };
}

const canvasBytes = async (canvas, type, quality) => {
  const blob = await new Promise((resolve) => canvas.toBlob(resolve, type, quality));
  if (!blob) throw new Error("This browser could not encode a map frame; try a lower dpi.");
  return new Uint8Array(await blob.arrayBuffer());
};

/** A picture as PNG bytes, whatever its format (logos may be JPEG, SVG…). */
function imageCanvas(img) {
  const c = document.createElement("canvas");
  c.width = img.naturalWidth || 300;
  c.height = img.naturalHeight || 150;
  c.getContext("2d").drawImage(img, 0, 0, c.width, c.height);
  return c;
}

/** A layout as a PDF at a dpi for its map frames. → { bytes, warnings } */
export async function renderPDF(app, layout, dpi, { onProgress } = {}) {
  const { frames, info, warnings } = await renderFrames(app, layout, dpi, { onProgress });
  onProgress?.("Writing the PDF…");
  const doc = await PDFDocument.create();
  const fonts = {};
  for (const [key, [regular, bold]] of Object.entries(FONTS)) fonts[key] = [await doc.embedFont(regular), await doc.embedFont(bold)];
  const fontOf = (st) => (fonts[st.font] || fonts.sans)[st.bold ? 1 : 0];
  const lost = new Set();
  const encode = (t) => {
    const r = printable(t);
    for (const c of r.lost) lost.add(c);
    return r.text;
  };
  const measure = (text, st) => fontOf(st).widthOfTextAtSize(printable(text).text.replace(/\n/g, " "), st.size) / PT_PER_MM;
  const { ops, warnings: placed } = compose(layout, { ...printEnv(app, layout, info), measure, encode });

  const size = pageSize(layout.page);
  const k = PT_PER_MM,
    H = size.h * k;
  const page = doc.addPage([size.w * k, H]);
  const color = colorReader();

  const embedded = new Map();
  for (const [id, f] of frames)
    embedded.set(id, f.imagery ? await doc.embedJpg(await canvasBytes(f.canvas, "image/jpeg", 0.92)) : await doc.embedPng(await canvasBytes(f.canvas, "image/png")));
  const images = await loadImages(ops);
  const pictures = new Map();
  for (const [src, img] of images) {
    try {
      pictures.set(src, { img, pdf: await doc.embedPng(await canvasBytes(imageCanvas(img), "image/png")) });
    } catch {
      images.delete(src);
    }
  }

  for (const o of ops) {
    if (o.op === "rect")
      page.drawRectangle({
        x: o.x * k,
        y: H - (o.y + o.h) * k,
        width: o.w * k,
        height: o.h * k,
        color: color(o.fill),
        borderColor: color(o.stroke),
        borderWidth: o.stroke ? o.width * k : 0,
      });
    else if (o.op === "line")
      page.drawLine({ start: { x: o.x1 * k, y: H - o.y1 * k }, end: { x: o.x2 * k, y: H - o.y2 * k }, thickness: o.width * k, color: color(o.stroke) });
    else if (o.op === "poly") {
      // drawSvgPath takes SVG's y-down coordinates from its anchor: the page's top-left.
      const d = o.points.map(([x, y], i) => (i ? "L" : "M") + (x * k).toFixed(3) + " " + (y * k).toFixed(3)).join(" ") + " Z";
      page.drawSvgPath(d, { x: 0, y: H, color: color(o.fill), borderColor: color(o.stroke), borderWidth: o.stroke ? o.width * k : 0 });
    } else if (o.op === "circle")
      page.drawCircle({ x: o.x * k, y: H - o.y * k, size: o.r * k, color: color(o.fill), borderColor: color(o.stroke), borderWidth: o.stroke ? o.width * k : 0 });
    else if (o.op === "text") page.drawText(o.text, { x: o.x * k, y: H - o.y * k, size: o.size, font: fontOf(o), color: color(o.color) });
    else if (o.op === "frame") {
      const img = embedded.get(o.id);
      if (img) page.drawImage(img, { x: o.x * k, y: H - (o.y + o.h) * k, width: o.w * k, height: o.h * k });
    } else if (o.op === "image") {
      const p = pictures.get(o.src);
      if (!p) continue;
      const [x, y, w, h] = contain(p.img.naturalWidth || 1, p.img.naturalHeight || 1, o.x, o.y, o.w, o.h);
      page.drawImage(p.pdf, { x: x * k, y: H - (y + h) * k, width: w * k, height: h * k });
    }
  }
  const title = layout.items.find((i) => i.type === "title")?.text;
  doc.setTitle(printable(title || layout.name).text);
  doc.setCreator("rumb");
  doc.setProducer("rumb with pdf-lib");
  doc.setCreationDate(new Date());
  const bytes = await doc.save();
  const unprintable = lost.size
    ? [{ item: null, text: "These characters cannot be printed with the PDF's standard fonts and show as ?: " + [...lost].join(" ") }]
    : [];
  return { bytes, warnings: [...placed, ...warnings, ...missingImages(ops, images), ...unprintable] };
}

/** Saves a layout as a PDF; returns its warnings. */
export async function savePDF(app, layout, dpi, options) {
  const { bytes, warnings } = await renderPDF(app, layout, dpi, options);
  saveBlob(new Blob([bytes], { type: "application/pdf" }), fileName(layout, "pdf"));
  return warnings;
}
