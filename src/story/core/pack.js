// Pure assembly for exported stories: single self-contained .story.html
// (opens directly from file:// with no web server) and a multi-file folder
// (.zip, for very large stories or recorded media). Pure: tests/story.test.js.

/** Above this size, show a note that the single file is large for email/LMS. */
export const STORY_NOTE_BYTES = 150 * 1024 * 1024;
/** Above this size, recommend the Folder (.zip) export instead. */
export const STORY_FOLDER_BYTES = 300 * 1024 * 1024;

const SAFE_ORIGIN = /^https?:\/\/[^\s;,'"]+$/;

const escapeHtml = (text) =>
  String(text ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");

/** Escapes </script and <!-- so arbitrary JSON/JS never breaks out of a <script> tag. */
export function safeScriptText(text) {
  return String(text ?? "")
    .replace(/<\/(script)/gi, "<\\/$1")
    .replace(/<!--/g, "<\\!--");
}

/** Escapes </style so CSS cannot close its <style> tag early. */
const safeStyleText = (text) => String(text ?? "").replace(/<\/(style)/gi, "<\\/$1");

/** Escapes --> so third-party notices cannot close an HTML comment early. */
const safeCommentText = (text) => String(text ?? "").replace(/-->/g, "-- >");

/** A safe filename segment for folder assets. */
const safeFile = (id) =>
  String(id)
    .replace(/[^A-Za-z0-9._-]+/g, "-")
    .replace(/^[-.]+|-+$/g, "")
    .slice(0, 60) || "asset";

/**
 * Builds a strict Content-Security-Policy string for an exported story.
 * Only the story's explicit `tileOrigins` are permitted over the network;
 * everything else is restricted to inline player code/styles and blob:/data:.
 */
export function buildCsp(tileOrigins = [], { folder = false } = {}) {
  const origins = [...new Set((tileOrigins || []).filter((o) => typeof o === "string" && SAFE_ORIGIN.test(o)))].sort();
  const net = origins.length ? " " + origins.join(" ") : "";
  const self = folder ? "'self' " : "";
  return [
    "default-src 'none'",
    `script-src ${folder ? "'self'" : "'unsafe-inline'"} blob:`,
    `style-src ${self}'unsafe-inline'`,
    "worker-src blob: data:",
    "child-src blob: data:",
    `img-src ${self}data: blob:${net}`,
    `media-src ${self}data: blob:`,
    `font-src ${self}data:`,
    `connect-src ${self}data: blob:${net}`,
    "object-src 'none'",
    "base-uri 'none'",
  ].join("; ");
}

/**
 * Assembles a single self-contained `.story.html` string that opens directly
 * from `file://` in any modern browser.
 * - assets: [{ id, encoding, mime, text }]
 * - encrypted: optional AES-GCM envelope from `encryptPayload({ story, assets }, pass)`;
 *   when present, omits plaintext `#story-data` and `.story-asset` tags completely.
 */
export function packSingleFile({ title = "Story", playerJs, playerCss, story, assets = [], encrypted = null, tileOrigins = [], thirdParty = "" }) {
  const csp = buildCsp(tileOrigins, { folder: false });
  const dataBlock = encrypted
    ? `<script id="story-encrypted" type="application/json">${safeScriptText(JSON.stringify(encrypted))}</script>\n`
    : `<script id="story-data" type="application/json">${safeScriptText(JSON.stringify(story))}</script>\n` +
      (assets.length
        ? assets
            .map(
              (a) =>
                `<script class="story-asset" type="application/octet-stream" data-id="${escapeHtml(a.id)}" data-encoding="${escapeHtml(a.encoding || "base64")}" data-mime="${escapeHtml(a.mime || "application/octet-stream")}">${safeScriptText(a.text)}</script>`,
            )
            .join("\n") + "\n"
        : "");
  const pageTitle = encrypted ? "Protected story" : title;
  const notices = thirdParty ? `\n<!--\n${safeCommentText(thirdParty)}\n-->` : "";
  return (
    `<!doctype html>\n` +
    `<html lang="en">\n` +
    `<head>\n` +
    `<meta charset="utf-8">\n` +
    `<meta name="viewport" content="width=device-width, initial-scale=1">\n` +
    `<meta http-equiv="Content-Security-Policy" content="${escapeHtml(csp)}">\n` +
    `<title>${escapeHtml(pageTitle)}</title>\n` +
    `<style>\n${safeStyleText(playerCss)}\n</style>\n` +
    `</head>\n` +
    `<body>\n` +
    dataBlock +
    `<script>\n${safeScriptText(playerJs)}\n</script>${notices}\n` +
    `</body>\n` +
    `</html>\n`
  );
}

/**
 * Assembles a multi-file story folder (to be zipped as `<name>.zip`):
 * `index.html`, `player.js`, `player.css`, `THIRD-PARTY.txt`, `README.txt`,
 * and any binary assets under `media/`.
 * - assets: [{ id, encoding, mime, text, bytes?, ext? }]
 * → { entries: [{ path, text } | { path, bytes }] }
 */
export function packFolder({ title = "Story", playerJs, playerCss, story, assets = [], tileOrigins = [], thirdParty = "", made = "" }) {
  const csp = buildCsp(tileOrigins, { folder: true });
  const mediaEntries = [];
  const assetTags = [];
  const used = new Set();

  for (const a of assets) {
    if (a.bytes) {
      const ext = a.ext || (a.encoding === "gzip+base64" || a.encoding === "gzip" ? ".gz" : a.mime === "image/png" ? ".png" : ".bin");
      let base = safeFile(a.id);
      let name = base + ext;
      let n = 2;
      while (used.has(name)) name = base + "-" + n++ + ext;
      used.add(name);
      const rel = "media/" + name;
      mediaEntries.push({ path: rel, bytes: a.bytes });
      const enc = a.encoding === "gzip+base64" ? "gzip" : a.encoding === "base64" ? "raw" : a.encoding || "raw";
      assetTags.push(
        `<script class="story-asset" type="application/octet-stream" data-id="${escapeHtml(a.id)}" data-encoding="${escapeHtml(enc)}" data-mime="${escapeHtml(a.mime || "application/octet-stream")}" data-src="${escapeHtml(rel)}"></script>`,
      );
    } else {
      assetTags.push(
        `<script class="story-asset" type="application/octet-stream" data-id="${escapeHtml(a.id)}" data-encoding="${escapeHtml(a.encoding || "base64")}" data-mime="${escapeHtml(a.mime || "application/octet-stream")}">${safeScriptText(a.text)}</script>`,
      );
    }
  }

  const indexHtml =
    `<!doctype html>\n` +
    `<html lang="en">\n` +
    `<head>\n` +
    `<meta charset="utf-8">\n` +
    `<meta name="viewport" content="width=device-width, initial-scale=1">\n` +
    `<meta http-equiv="Content-Security-Policy" content="${escapeHtml(csp)}">\n` +
    `<title>${escapeHtml(title)}</title>\n` +
    `<link rel="stylesheet" href="player.css">\n` +
    `</head>\n` +
    `<body>\n` +
    `<script id="story-data" type="application/json">${safeScriptText(JSON.stringify(story))}</script>\n` +
    (assetTags.length ? assetTags.join("\n") + "\n" : "") +
    `<script src="player.js" defer></script>\n` +
    `</body>\n` +
    `</html>\n`;

  const readme = [
    title || "Story",
    "=".repeat(Math.max(3, (title || "Story").length)),
    "",
    "A map story made with rumb" + (made ? " (" + made + ")" : "") + ".",
    "",
    "How to open it",
    "- Upload this folder to any static web host (GitHub Pages, Netlify, S3, SharePoint, university web space) and open index.html.",
    "- On your own computer: run `python3 -m http.server` in this folder and open http://localhost:8000/.",
    "",
    "What is in this folder",
    "- index.html: the story and its scenes.",
    "- player.js, player.css: the standalone story player (licences in THIRD-PARTY.txt).",
    "- media/: compressed map data and images.",
    ...(tileOrigins.length ? ["", "Loaded from other sites when the story opens:", ...tileOrigins.map((o) => "- " + o)] : []),
  ].join("\n") + "\n";

  const entries = [
    { path: "index.html", text: indexHtml },
    { path: "player.js", text: playerJs },
    { path: "player.css", text: playerCss },
    { path: "THIRD-PARTY.txt", text: thirdParty || "" },
    { path: "README.txt", text: readme },
    ...mediaEntries,
  ];
  return { entries };
}
