// Pure WebVTT captions parser, formatter and cue lookup for narrated stories
// and video scenes. Zero external imports (stays inside src/story/core/).

export const CAPTIONS_MAX = 40000;

const TIME_RE = /^(?:(\d{1,2}):)?(\d{2}):(\d{2})[.,](\d{3})$/;

/** Parses a WebVTT timestamp ("MM:SS.mmm" or "HH:MM:SS.mmm") into seconds, or NaN. */
export function parseTimestamp(str) {
  const m = TIME_RE.exec(String(str || "").trim());
  if (!m) return NaN;
  const h = m[1] ? Number(m[1]) : 0;
  const min = Number(m[2]);
  const sec = Number(m[3]);
  const ms = Number(m[4]);
  if (min >= 60 || sec >= 60) return NaN;
  return h * 3600 + min * 60 + sec + ms / 1000;
}

/** Formats seconds as a WebVTT timestamp ("MM:SS.mmm" or "HH:MM:SS.mmm"). */
export function formatTimestamp(seconds) {
  const totalMs = Math.max(0, Math.round((Number(seconds) || 0) * 1000));
  const ms = totalMs % 1000;
  const totalSec = Math.floor(totalMs / 1000);
  const sec = totalSec % 60;
  const totalMin = Math.floor(totalSec / 60);
  const min = totalMin % 60;
  const hr = Math.floor(totalMin / 60);
  const pad2 = (n) => String(n).padStart(2, "0");
  const pad3 = (n) => String(n).padStart(3, "0");
  return (hr > 0 ? pad2(hr) + ":" : "") + `${pad2(min)}:${pad2(sec)}.${pad3(ms)}`;
}

/**
 * Parses WebVTT text into sorted cues: `[{ start, end, text }]`.
 * Strips HTML-like cue tags (`<v ...>`, `<b>`, etc.) so captions render safely as plain text.
 */
export function parseVtt(raw) {
  if (typeof raw !== "string" || !raw.trim()) return [];
  const blocks = raw.replace(/\r\n?/g, "\n").split(/\n{2,}/);
  const cues = [];
  for (const block of blocks) {
    const lines = block.split("\n").map((l) => l.trimEnd());
    let i = 0;
    while (i < lines.length && !lines[i].includes("-->")) i++;
    if (i >= lines.length) continue;
    const [left, rightPart] = lines[i].split("-->");
    const right = (rightPart || "").trim().split(/\s+/)[0];
    const start = parseTimestamp(left);
    const end = parseTimestamp(right);
    if (!Number.isFinite(start) || !Number.isFinite(end) || end <= start) continue;
    const text = lines
      .slice(i + 1)
      .join("\n")
      .replace(/<[^>]+>/g, "")
      .trim();
    if (text) cues.push({ start, end, text });
  }
  cues.sort((a, b) => a.start - b.start);
  return cues;
}

/** Formats cues back into a standard WebVTT string. */
export function formatVtt(cues) {
  if (!Array.isArray(cues) || !cues.length) return "";
  const parts = ["WEBVTT"];
  for (const c of cues) {
    if (!Number.isFinite(c?.start) || !Number.isFinite(c?.end) || c.end <= c.start || !c.text?.trim()) continue;
    parts.push(`${formatTimestamp(c.start)} --> ${formatTimestamp(c.end)}\n${c.text.trim()}`);
  }
  return parts.length > 1 ? parts.join("\n\n") + "\n" : "";
}

/** Formats seconds as an SRT timestamp ("HH:MM:SS,mmm"). */
export function formatSrtTimestamp(seconds) {
  const totalMs = Math.max(0, Math.round((Number(seconds) || 0) * 1000));
  const ms = totalMs % 1000;
  const totalSec = Math.floor(totalMs / 1000);
  const sec = totalSec % 60;
  const totalMin = Math.floor(totalSec / 60);
  const min = totalMin % 60;
  const hr = Math.floor(totalMin / 60);
  const pad2 = (n) => String(n).padStart(2, "0");
  const pad3 = (n) => String(n).padStart(3, "0");
  return `${pad2(hr)}:${pad2(min)}:${pad2(sec)},${pad3(ms)}`;
}

/** Formats cues into an SRT string. */
export function formatSrt(cues) {
  if (!Array.isArray(cues) || !cues.length) return "";
  const parts = [];
  let idx = 1;
  for (const c of cues) {
    if (!Number.isFinite(c?.start) || !Number.isFinite(c?.end) || c.end <= c.start || !c.text?.trim()) continue;
    parts.push(`${idx++}\n${formatSrtTimestamp(c.start)} --> ${formatSrtTimestamp(c.end)}\n${c.text.trim()}`);
  }
  return parts.length ? parts.join("\n\n") + "\n" : "";
}

/**
 * Parses either WebVTT or SubRip (SRT) subtitle text into sorted cues.
 * `parseVtt` already handles optional sequence numbers and comma/dot milliseconds.
 */
export function parseSubtitles(raw) {
  return parseVtt(String(raw || "").replace(/^\uFEFF/, ""));
}

/** Returns a new sorted cue list with one cue edited at `index`. */
export function updateCue(cues, index, patch) {
  if (!Array.isArray(cues) || index < 0 || index >= cues.length) return cues || [];
  const cur = cues[index];
  const start = Number.isFinite(patch?.start) ? Math.max(0, patch.start) : cur.start;
  const end = Number.isFinite(patch?.end) ? Math.max(start + 0.1, patch.end) : Math.max(start + 0.1, cur.end);
  const text = typeof patch?.text === "string" ? patch.text : cur.text;
  const next = cues.map((c, i) => (i === index ? { start: +start.toFixed(3), end: +end.toFixed(3), text } : c));
  return next.sort((a, b) => a.start - b.start);
}

/** Deletes the cue at `index`. */
export function deleteCue(cues, index) {
  if (!Array.isArray(cues)) return [];
  return cues.filter((_, i) => i !== index);
}

/** Splits the cue at `index` in half by time and words. */
export function splitCue(cues, index) {
  if (!Array.isArray(cues) || index < 0 || index >= cues.length) return cues || [];
  const cur = cues[index];
  if (cur.end - cur.start < 0.4) return cues;
  const mid = +((cur.start + cur.end) / 2).toFixed(3);
  const words = cur.text.trim().split(/\s+/);
  const cut = Math.max(1, Math.ceil(words.length / 2));
  const firstText = words.slice(0, cut).join(" ");
  const secondText = words.slice(cut).join(" ") || firstText;
  const out = [...cues];
  out.splice(index, 1, { start: cur.start, end: mid, text: firstText }, { start: mid, end: cur.end, text: secondText });
  return out;
}

/** Merges the cue at `index` with the next cue. */
export function mergeCueWithNext(cues, index) {
  if (!Array.isArray(cues) || index < 0 || index >= cues.length - 1) return cues || [];
  const a = cues[index];
  const b = cues[index + 1];
  const merged = {
    start: a.start,
    end: Math.max(a.end, b.end),
    text: [a.text.trim(), b.text.trim()].filter(Boolean).join(" "),
  };
  const out = [...cues];
  out.splice(index, 2, merged);
  return out;
}

/** Shifts all cues by `deltaSec` seconds (clamped at 0). */
export function shiftCues(cues, deltaSec) {
  if (!Array.isArray(cues) || !Number.isFinite(deltaSec) || !deltaSec) return cues || [];
  return cues.map((c) => {
    const start = Math.max(0, +(c.start + deltaSec).toFixed(3));
    const end = Math.max(start + 0.1, +(c.end + deltaSec).toFixed(3));
    return { ...c, start, end };
  });
}

/** Returns the caption cue active at `timeSec`, or null. */
export function activeCue(cues, timeSec) {
  if (!Array.isArray(cues) || !cues.length || !Number.isFinite(timeSec)) return null;
  for (const c of cues) {
    if (timeSec >= c.start && timeSec < c.end) return c;
  }
  return null;
}

/** Normalizes raw WebVTT text (trimmed, capped at CAPTIONS_MAX). */
export function normalizeVtt(raw) {
  if (typeof raw !== "string") return "";
  return raw.replace(/\r\n?/g, "\n").slice(0, CAPTIONS_MAX).trim();
}

/**
 * Converts on-device Whisper timestamped chunks (`[{ timestamp: [start, end], text }]`)
 * into sorted, valid WebVTT cue objects (`[{ start, end, text }]`).
 */
export function chunksToCues(chunks, fallbackText = "") {
  const out = [];
  if (Array.isArray(chunks) && chunks.length) {
    for (let i = 0; i < chunks.length; i++) {
      const ch = chunks[i];
      const text = String(ch?.text || "").trim();
      if (!text) continue;
      const ts = Array.isArray(ch?.timestamp) ? ch.timestamp : [null, null];
      const prevEnd = out.length ? out[out.length - 1].end : 0;
      const start = Number.isFinite(ts[0]) ? Math.max(prevEnd, ts[0]) : prevEnd;
      const nextStart = Number.isFinite(chunks[i + 1]?.timestamp?.[0]) ? chunks[i + 1].timestamp[0] : null;
      const estDur = Math.max(1.2, Math.min(10, text.split(/\s+/).length / 2.5));
      let end = Number.isFinite(ts[1]) ? ts[1] : nextStart && nextStart > start ? nextStart : start + estDur;
      if (end <= start) end = start + 0.5;
      out.push({ start: +start.toFixed(3), end: +end.toFixed(3), text });
    }
  } else if (typeof fallbackText === "string" && fallbackText.trim()) {
    const text = fallbackText.trim();
    const estDur = Math.max(2, Math.min(30, text.split(/\s+/).length / 2.5));
    out.push({ start: 0, end: +estDur.toFixed(3), text });
  }
  return out;
}
