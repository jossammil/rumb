// Pure browser-standard encoding, gzip compression and lazy inline asset
// decoding for exported stories (and later recorded video/audio).
// Uses only standard Web APIs (atob/btoa, CompressionStream/DecompressionStream,
// Blob, TextEncoder/TextDecoder); imports nothing outside src/story/core.

const CHUNK = 0x8000;

/** Encodes a Uint8Array or ArrayBuffer to base64 in chunks (safe for large buffers). */
export function bytesToBase64(input) {
  const bytes = input instanceof Uint8Array ? input : new Uint8Array(input);
  let binary = "";
  for (let i = 0; i < bytes.length; i += CHUNK) {
    const slice = bytes.subarray(i, Math.min(i + CHUNK, bytes.length));
    binary += String.fromCharCode.apply(null, slice);
  }
  return btoa(binary);
}

/** Decodes a base64 string (ignoring whitespace) to a Uint8Array. */
export function base64ToBytes(text) {
  const binary = atob(String(text).replace(/\s+/g, ""));
  const out = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) out[i] = binary.charCodeAt(i);
  return out;
}

async function pipeStream(bytes, stream) {
  const writer = stream.writable.getWriter();
  const writing = writer.write(bytes).then(() => writer.close());
  const chunks = [];
  let total = 0;
  const reader = stream.readable.getReader();
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    chunks.push(value);
    total += value.byteLength;
  }
  await writing;
  const out = new Uint8Array(total);
  let offset = 0;
  for (const c of chunks) {
    out.set(c, offset);
    offset += c.byteLength;
  }
  return out;
}

/** Compresses a Uint8Array or UTF-8 string with gzip via CompressionStream. */
export async function gzipBytes(input) {
  const bytes = typeof input === "string" ? new TextEncoder().encode(input) : input instanceof Uint8Array ? input : new Uint8Array(input);
  return pipeStream(bytes, new CompressionStream("gzip"));
}

/** Decompresses a gzip Uint8Array via DecompressionStream. */
export async function gunzipBytes(input) {
  const bytes = input instanceof Uint8Array ? input : new Uint8Array(input);
  return pipeStream(bytes, new DecompressionStream("gzip"));
}

/**
 * Indexes <script class="story-asset" data-id="..."> elements in `doc` and
 * decodes each asset lazily on first request, caching the decoded value.
 * Supports inline encodings ("gzip+base64", "base64", "text") as well as
 * external folder assets via data-src (fetched relative to the document).
 */
export function readInlineAssets(doc) {
  const entries = new Map();
  if (doc?.querySelectorAll) {
    for (const el of doc.querySelectorAll("script.story-asset[data-id]")) {
      const id = el.dataset.id;
      if (id) entries.set(id, { el, encoding: el.dataset.encoding || "base64", mime: el.dataset.mime || "application/octet-stream", src: el.dataset.src || null });
    }
  }
  const bytesCache = new Map();
  const jsonCache = new Map();
  const urlCache = new Map();

  async function getBytes(id) {
    if (bytesCache.has(id)) return bytesCache.get(id);
    const entry = entries.get(id);
    if (!entry) throw new Error("Missing story asset: " + id);
    const promise = (async () => {
      if (entry.src) {
        const res = await fetch(entry.src);
        if (!res.ok) throw new Error("Could not load story asset: " + entry.src);
        const buf = new Uint8Array(await res.arrayBuffer());
        return entry.encoding === "gzip" ? gunzipBytes(buf) : buf;
      }
      const raw = entry.el.textContent || "";
      if (entry.encoding === "gzip+base64") return gunzipBytes(base64ToBytes(raw));
      if (entry.encoding === "base64") return base64ToBytes(raw);
      return new TextEncoder().encode(raw);
    })();
    bytesCache.set(id, promise);
    return promise;
  }

  async function getText(id) {
    const bytes = await getBytes(id);
    return new TextDecoder().decode(bytes);
  }

  async function getJson(id) {
    if (jsonCache.has(id)) return jsonCache.get(id);
    const promise = getText(id).then((t) => JSON.parse(t));
    jsonCache.set(id, promise);
    return promise;
  }

  async function getBlobUrl(id) {
    if (urlCache.has(id)) return urlCache.get(id);
    const entry = entries.get(id);
    if (!entry) throw new Error("Missing story asset: " + id);
    if (entry.src && entry.encoding !== "gzip") {
      urlCache.set(id, entry.src);
      return entry.src;
    }
    const bytes = await getBytes(id);
    const url = URL.createObjectURL(new Blob([bytes], { type: entry.mime }));
    urlCache.set(id, url);
    return url;
  }

  function revokeAll() {
    for (const url of urlCache.values()) {
      if (typeof url === "string" && url.startsWith("blob:")) URL.revokeObjectURL(url);
    }
    urlCache.clear();
  }

  return {
    has: (id) => entries.has(id),
    getBytes,
    getText,
    getJson,
    getBlobUrl,
    revokeAll,
  };
}

/**
 * In-memory asset store with the same API as `readInlineAssets(doc)`, used
 * after decrypting a password-protected `.story.html` payload.
 * - list: [{ id, encoding, mime, text }]
 */
export function createMemoryAssets(list = []) {
  const entries = new Map();
  for (const a of list || []) {
    if (a?.id) entries.set(a.id, { encoding: a.encoding || "base64", mime: a.mime || "application/octet-stream", text: a.text || "" });
  }
  const bytesCache = new Map();
  const jsonCache = new Map();
  const urlCache = new Map();

  async function getBytes(id) {
    if (bytesCache.has(id)) return bytesCache.get(id);
    const entry = entries.get(id);
    if (!entry) throw new Error("Missing story asset: " + id);
    const promise = (async () => {
      if (entry.encoding === "gzip+base64") return gunzipBytes(base64ToBytes(entry.text));
      if (entry.encoding === "base64") return base64ToBytes(entry.text);
      return new TextEncoder().encode(entry.text);
    })();
    bytesCache.set(id, promise);
    return promise;
  }

  async function getText(id) {
    return new TextDecoder().decode(await getBytes(id));
  }

  async function getJson(id) {
    if (jsonCache.has(id)) return jsonCache.get(id);
    const promise = getText(id).then((t) => JSON.parse(t));
    jsonCache.set(id, promise);
    return promise;
  }

  async function getBlobUrl(id) {
    if (urlCache.has(id)) return urlCache.get(id);
    const entry = entries.get(id);
    if (!entry) throw new Error("Missing story asset: " + id);
    const bytes = await getBytes(id);
    const url = URL.createObjectURL(new Blob([bytes], { type: entry.mime }));
    urlCache.set(id, url);
    return url;
  }

  function revokeAll() {
    for (const url of urlCache.values()) {
      if (typeof url === "string" && url.startsWith("blob:")) URL.revokeObjectURL(url);
    }
    urlCache.clear();
  }

  return { has: (id) => entries.has(id), getBytes, getText, getJson, getBlobUrl, revokeAll };
}
