// Pure Scratchy / Excalidraw scene-to-SVG converter for story sketch scenes.
// Renders Excalidraw JSON scenes (and extracts individual frames as scenes)
// into self-contained SVG data URLs so they display safely inside <img> tags
// with zero external runtime. Zero external imports (stays inside src/story/core/).

const PAD = 24;

function escXml(str) {
  return String(str ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

/** Safe CSS color check; rejects anything that could break out of an SVG attribute. */
function safeColor(c, fallback = "none") {
  if (typeof c !== "string") return fallback;
  const s = c.trim();
  if (!s || s === "transparent") return "none";
  if (/^#[0-9a-f]{3,8}$/i.test(s) || /^(?:rgb|hsl)a?\([\d.,%\s/+-]+\)$/i.test(s) || /^[a-z]{3,20}$/i.test(s)) return s;
  return fallback;
}

/** Deterministic PRNG for subtle hand-drawn jitter when roughness > 0. */
function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function jitterPath(pts, seed, rough, close = false) {
  if (pts.length < 2) return "";
  const rand = mulberry32(seed);
  const amp = rough > 0 ? Math.min(2.5, rough * 1.1) : 0;
  const j = () => (amp ? (rand() - 0.5) * 2 * amp : 0);
  const parts = [`M ${(pts[0][0] + j()).toFixed(1)} ${(pts[0][1] + j()).toFixed(1)}`];
  for (let i = 1; i < pts.length; i++) {
    parts.push(`L ${(pts[i][0] + j()).toFixed(1)} ${(pts[i][1] + j()).toFixed(1)}`);
  }
  if (close) parts.push("Z");
  return parts.join(" ");
}

function elementBounds(el) {
  const x = Number(el.x) || 0;
  const y = Number(el.y) || 0;
  if (Array.isArray(el.points) && el.points.length) {
    let minX = Infinity,
      minY = Infinity,
      maxX = -Infinity,
      maxY = -Infinity;
    for (const p of el.points) {
      const px = x + (Number(p[0]) || 0);
      const py = y + (Number(p[1]) || 0);
      if (px < minX) minX = px;
      if (py < minY) minY = py;
      if (px > maxX) maxX = px;
      if (py > maxY) maxY = py;
    }
    return { minX, minY, maxX, maxY };
  }
  const w = Number(el.width) || 0;
  const h = Number(el.height) || 0;
  return {
    minX: Math.min(x, x + w),
    minY: Math.min(y, y + h),
    maxX: Math.max(x, x + w),
    maxY: Math.max(y, y + h),
  };
}

function renderElement(el, idx) {
  if (!el || el.isDeleted) return "";
  const x = Number(el.x) || 0;
  const y = Number(el.y) || 0;
  const w = Number(el.width) || 0;
  const h = Number(el.height) || 0;
  const stroke = safeColor(el.strokeColor, "#1e293b");
  const fill = safeColor(el.backgroundColor, "none");
  const sw = Math.max(0.5, Math.min(20, Number(el.strokeWidth) || 2));
  const opacity = Math.max(0, Math.min(1, (Number(el.opacity ?? 100) || 100) / 100));
  const rough = Number(el.roughness ?? 1) || 0;
  const seed = Number(el.seed) || (idx + 1) * 1337;
  const angle = Number(el.angle) || 0;
  const dash = el.strokeStyle === "dashed" ? ' stroke-dasharray="8 6"' : el.strokeStyle === "dotted" ? ' stroke-dasharray="2 4"' : "";
  const cx = x + w / 2;
  const cy = y + h / 2;
  const transform = angle ? ` transform="rotate(${((angle * 180) / Math.PI).toFixed(2)} ${cx.toFixed(1)} ${cy.toFixed(1)})"` : "";
  const opAttr = opacity < 1 ? ` opacity="${opacity.toFixed(2)}"` : "";

  if (el.type === "rectangle") {
    if (rough > 0) {
      const pts = [
        [x, y],
        [x + w, y],
        [x + w, y + h],
        [x, y + h],
      ];
      return `<path d="${jitterPath(pts, seed, rough, true)}" fill="${fill}" stroke="${stroke}" stroke-width="${sw}" stroke-linejoin="round"${dash}${opAttr}${transform}/>`;
    }
    const rx = el.roundness ? Math.min(12, Math.abs(w) * 0.15, Math.abs(h) * 0.15) : 0;
    return `<rect x="${x.toFixed(1)}" y="${y.toFixed(1)}" width="${Math.abs(w).toFixed(1)}" height="${Math.abs(h).toFixed(1)}" rx="${rx.toFixed(1)}" fill="${fill}" stroke="${stroke}" stroke-width="${sw}"${dash}${opAttr}${transform}/>`;
  }

  if (el.type === "ellipse") {
    return `<ellipse cx="${cx.toFixed(1)}" cy="${cy.toFixed(1)}" rx="${(Math.abs(w) / 2).toFixed(1)}" ry="${(Math.abs(h) / 2).toFixed(1)}" fill="${fill}" stroke="${stroke}" stroke-width="${sw}"${dash}${opAttr}${transform}/>`;
  }

  if (el.type === "diamond") {
    const pts = [
      [cx, y],
      [x + w, cy],
      [cx, y + h],
      [x, cy],
    ];
    return `<path d="${jitterPath(pts, seed, rough, true)}" fill="${fill}" stroke="${stroke}" stroke-width="${sw}" stroke-linejoin="round"${dash}${opAttr}${transform}/>`;
  }

  if (el.type === "line" || el.type === "arrow" || el.type === "freedraw") {
    const pts = Array.isArray(el.points) ? el.points.map((p) => [x + (Number(p[0]) || 0), y + (Number(p[1]) || 0)]) : [];
    if (pts.length < 2) return "";
    const d = jitterPath(pts, seed, el.type === "freedraw" ? 0 : rough, false);
    const parts = [`<path d="${d}" fill="none" stroke="${stroke}" stroke-width="${sw}" stroke-linecap="round" stroke-linejoin="round"${dash}${opAttr}${transform}/>`];
    if (el.type === "arrow") {
      const [x1, y1] = pts[pts.length - 2];
      const [x2, y2] = pts[pts.length - 1];
      const ang = Math.atan2(y2 - y1, x2 - x1);
      const head = Math.max(10, sw * 4.5);
      const a1 = ang - Math.PI / 7;
      const a2 = ang + Math.PI / 7;
      const p1 = `${(x2 - head * Math.cos(a1)).toFixed(1)} ${(y2 - head * Math.sin(a1)).toFixed(1)}`;
      const p2 = `${(x2 - head * Math.cos(a2)).toFixed(1)} ${(y2 - head * Math.sin(a2)).toFixed(1)}`;
      parts.push(`<path d="M ${p1} L ${x2.toFixed(1)} ${y2.toFixed(1)} L ${p2}" fill="none" stroke="${stroke}" stroke-width="${sw}" stroke-linecap="round" stroke-linejoin="round"${opAttr}${transform}/>`);
    }
    return parts.join("");
  }

  if (el.type === "text") {
    const text = typeof el.text === "string" ? el.text : "";
    if (!text) return "";
    const fs = Math.max(8, Math.min(144, Number(el.fontSize) || 20));
    const lines = text.split(/\r?\n/);
    const lh = fs * 1.25;
    const anchor = el.textAlign === "center" ? "middle" : el.textAlign === "right" ? "end" : "start";
    const tx = el.textAlign === "center" ? cx : el.textAlign === "right" ? x + w : x;
    const family = el.fontFamily === 3 ? "monospace" : el.fontFamily === 2 ? "system-ui, sans-serif" : "ui-rounded, 'Segoe Print', cursive, sans-serif";
    const tspans = lines
      .map((line, i) => `<tspan x="${tx.toFixed(1)}" dy="${i === 0 ? fs.toFixed(1) : lh.toFixed(1)}">${escXml(line)}</tspan>`)
      .join("");
    return `<text x="${tx.toFixed(1)}" y="${y.toFixed(1)}" fill="${stroke}" font-size="${fs}" font-family="${family}" text-anchor="${anchor}"${opAttr}${transform}>${tspans}</text>`;
  }

  return "";
}

/**
 * Renders an Excalidraw / Scratchy JSON scene object into a self-contained SVG string.
 * When `frameId` is given, only elements belonging to that frame (bounded by the frame box) are drawn.
 */
export function excalidrawToSvg(raw, { frameId = null } = {}) {
  if (!raw || typeof raw !== "object" || !Array.isArray(raw.elements)) return null;
  const active = raw.elements.filter((el) => el && !el.isDeleted);
  const frameEl = frameId ? active.find((el) => el.id === frameId && el.type === "frame") : null;
  const drawables = active.filter((el) => {
    if (el.type === "frame") return false;
    if (frameId) return el.frameId === frameId;
    return true;
  });
  if (!drawables.length && !frameEl) return null;

  let minX = Infinity,
    minY = Infinity,
    maxX = -Infinity,
    maxY = -Infinity;
  if (frameEl) {
    const b = elementBounds(frameEl);
    minX = b.minX;
    minY = b.minY;
    maxX = b.maxX;
    maxY = b.maxY;
  } else {
    for (const el of drawables) {
      const b = elementBounds(el);
      if (b.minX < minX) minX = b.minX;
      if (b.minY < minY) minY = b.minY;
      if (b.maxX > maxX) maxX = b.maxX;
      if (b.maxY > maxY) maxY = b.maxY;
    }
    minX -= PAD;
    minY -= PAD;
    maxX += PAD;
    maxY += PAD;
  }
  const width = Math.max(160, Math.ceil(maxX - minX));
  const height = Math.max(100, Math.ceil(maxY - minY));
  const bg = safeColor(raw.appState?.viewBackgroundColor, "#ffffff");
  const body = drawables.map((el, i) => renderElement(el, i)).filter(Boolean).join("\n  ");
  return (
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${minX.toFixed(1)} ${minY.toFixed(1)} ${width} ${height}" width="${width}" height="${height}">\n` +
    `  <rect x="${minX.toFixed(1)}" y="${minY.toFixed(1)}" width="${width}" height="${height}" fill="${bg}"/>\n` +
    `  ${body}\n</svg>`
  );
}

/** Encodes an SVG markup string as a `data:image/svg+xml;base64,...` data URL. */
export function svgToDataUrl(svgText) {
  if (typeof svgText !== "string" || !svgText.trim()) return null;
  const bytes = new TextEncoder().encode(svgText);
  let bin = "";
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    bin += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return "data:image/svg+xml;base64," + btoa(bin);
}

/**
 * Extracts scenes from an Excalidraw / Scratchy JSON document.
 * If the document contains `frame` elements, returns one `{ title, src }` per frame
 * (sorted left-to-right, top-to-bottom); otherwise returns a single scene for the whole canvas.
 */
export function extractExcalidrawFrames(raw, fallbackTitle = "Sketch") {
  if (!raw || typeof raw !== "object" || !Array.isArray(raw.elements)) return [];
  const frames = raw.elements
    .filter((el) => el && !el.isDeleted && el.type === "frame")
    .sort((a, b) => (Math.abs((a.y || 0) - (b.y || 0)) > 80 ? (a.y || 0) - (b.y || 0) : (a.x || 0) - (b.x || 0)));
  if (frames.length) {
    const out = [];
    for (let i = 0; i < frames.length; i++) {
      const f = frames[i];
      const svg = excalidrawToSvg(raw, { frameId: f.id });
      const src = svg ? svgToDataUrl(svg) : null;
      if (src) out.push({ title: (f.name && String(f.name).trim()) || `${fallbackTitle} ${i + 1}`, src });
    }
    if (out.length) return out;
  }
  const svg = excalidrawToSvg(raw);
  const src = svg ? svgToDataUrl(svg) : null;
  return src ? [{ title: fallbackTitle, src }] : [];
}
